package eqemuserver

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/EQEmuTools/spire/internal/auditlog"
	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/logger"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
	"golang.org/x/net/websocket"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
	gormlog "gorm.io/gorm/logger"
)

func TestLiveSummonDestinations(t *testing.T) {
	cmd := liveActionRequest{ID: 2, Name: "Scout", Token: 3, Action: "summon"}
	if cmd.valid() {
		t.Fatal("player summon without Play feet")
	}
	x, y, z := -12.0, 0.0, -23.5
	cmd.Position = map[string]*float64{"x": &x, "y": &y, "z": &z}
	if cmd.valid() {
		t.Fatal("legacy camera summon accepted")
	}
	cmd.PlayFeet = cmd.Position
	if cmd.valid() {
		t.Fatal("mixed destinations accepted")
	}
	cmd.Action = "move"
	if cmd.valid() {
		t.Fatal("teleport must not accept Play feet")
	}
	cmd.Action, cmd.Position = "summon", nil
	if !cmd.valid() {
		t.Fatal("player summon rejected")
	}
	cmd.PlayFeet["z"] = nil
	if cmd.valid() {
		t.Fatal("missing Play coordinate")
	}
	z = 100001
	cmd.PlayFeet["z"] = &z
	if cmd.valid() {
		t.Fatal("out of bounds Play coordinate")
	}
	z = 0
	cmd.Kind = 4
	if cmd.valid() {
		t.Fatal("corpse summon must take its destination only from the online owner")
	}
	cmd.PlayFeet = nil
	if !cmd.valid() {
		t.Fatal("corpse summon rejected")
	}
}

func TestLiveWriteBoundary(t *testing.T) {
	e := echo.New()
	for _, tc := range []struct {
		peer, host, origin string
		ok                 bool
	}{
		{"127.0.0.1:4450", "localhost:3000", "http://localhost:3000", true},
		{"[::1]:4450", "[::1]:9000", "", true},
		{"10.0.0.1:4450", "localhost:3000", "", false},
		{"127.0.0.1:4450", "example.org:3000", "", false},
		{"127.0.0.1:4450", "localhost", "https://example.org", false},
	} {
		r := httptest.NewRequest(http.MethodPost, "/", nil)
		r.RemoteAddr, r.Host = tc.peer, tc.host
		if tc.origin != "" {
			r.Header.Set("Origin", tc.origin)
		}
		if liveRequestOrigin(e.NewContext(r, httptest.NewRecorder())) != tc.ok {
			t.Error(tc)
		}
	}
	for _, body := range []string{
		`{"action":"kill","id":1,"kind":0,"name":"a","token":0}`,
		`{"action":"remove","id":1,"kind":4,"name":"a","token":2}`,
		`{"action":"kick","id":1,"kind":1,"name":"a","token":2}`,
		`{"action":"move","id":1,"kind":1,"name":"a","token":2,"position":{"x":1,"y":2,"z":null}}`,
		`{"action":"move","id":1,"kind":1,"name":"a","token":2,"position":{"x":0,"y":2,"z":100001}}`,
		`{"action":"summon","id":1,"kind":0,"name":"a","token":2,"position":{"x":0,"y":2,"z":3}}`,
		`{"action":"summon","id":1,"kind":0,"name":"a","token":2,"play_feet":{"x":0,"y":2,"z":3,"w":0}}`,
		`{"action":"summon","id":1,"kind":4,"name":"a","token":2,"play_feet":{"x":0,"y":2,"z":3}}`,
		`{"action":"ban","id":1,"kind":0,"name":"a","token":2,"reason":"  "}`,
		`{"action":"ban","id":1,"kind":0,"name":"a","token":2,"account_id":5,"reason":"test"}`,
		`{"action":"heal","id":1,"kind":2,"name":"a","token":2}{}`,
	} {
		r := httptest.NewRequest(http.MethodPost, "http://localhost/", strings.NewReader(body))
		r.RemoteAddr = "127.0.0.1:4450"
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		if err := (&Controller{}).liveAction(e.NewContext(r, w)); err != nil || w.Code != http.StatusBadRequest {
			t.Errorf("invalid request %s returned %d (%v)", body, w.Code, err)
		}
	}
}

func TestLiveCommandCancelledBeforeDispatch(t *testing.T) {
	feed := &liveFeed{commands: make(chan liveCommand, 1), done: make(chan struct{})}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if got := feed.act(ctx, liveActionRequest{}); got != "queue_busy" || len(feed.commands) != 0 {
		t.Fatalf("before dispatch got %q", got)
	}
}

func TestLiveCommandReplyAfterQueueDeadline(t *testing.T) {
	feed := &liveFeed{commands: make(chan liveCommand)}
	result := make(chan string, 1)
	go func() { result <- feed.act(context.Background(), liveActionRequest{}) }()
	select {
	case cmd := <-feed.commands:
		// The producer accepted the command. Make its reply cross the
		// actual queue deadline without depending on scheduler timing.
		select {
		case <-cmd.ctx.Done():
			if !errors.Is(cmd.ctx.Err(), context.DeadlineExceeded) {
				t.Fatal(cmd.ctx.Err())
			}
			cmd.reply <- "ok"
		case <-time.After(2 * time.Second):
			t.Fatal("queue did not reserve time for the zone reply")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("command not accepted")
	}
	select {
	case got := <-result:
		if got != "ok" {
			t.Fatalf("accepted command returned %q", got)
		}
	case <-time.After(time.Second):
		t.Fatal("missing result")
	}
}

func TestLiveCommandUsesActiveSocketOnce(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
		defer conn.Close()
		var req struct {
			Method string
			Params liveActionRequest
		}
		var login any
		if websocket.JSON.Receive(conn, &login) != nil {
			return
		}
		websocket.Message.Send(conn, `{"method":"login","data":{"status":"Ok"}}`)
		for websocket.JSON.Receive(conn, &req) == nil {
			switch req.Method {
			case "get_live_positions":
				websocket.Message.Send(conn, `{"method":"get_live_positions","data":{"status":"ok","full":true,"seq":1,"rows":"[]","removed":[]}}`)
			case "live_action":
				if req.Params.ID != 3 || req.Params.Instance != 7 || req.Params.Action != "heal" {
					t.Errorf("wrong action: %+v", req.Params)
				}
				switch calls.Add(1) {
				case 1:
					websocket.Message.Send(conn, `{"type":"method","error":"action rejected"}`)
				case 2:
					websocket.Message.Send(conn, `{"method":"live_action","data":{"status":"ok"}}`)
				default:
					return // Lost reply must never be retried.
				}
			default:
				t.Errorf("unexpected call %s", req.Method)
				return
			}
		}
	}))
	defer server.Close()
	var hub liveHub
	source := liveSource{liveZone: liveZone{4, 0, 7}, address: server.Listener.Addr().String()}
	frames, leave := hub.join(source, false, streamLiveZone)
	defer leave()
	select {
	case <-frames:
	case <-time.After(3 * time.Second):
		t.Fatal("no snapshot")
	}
	hub.mu.Lock()
	feed := hub.feeds[source]
	hub.mu.Unlock()
	cmd := liveActionRequest{liveZone: source.liveZone, ID: 3, Token: 1, Name: "Scout", Action: "heal"}
	// Cancellation can also race the channel handoff. Report that the
	// command was never sent and leave the socket usable.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	reply := make(chan string, 1)
	select {
	case feed.commands <- liveCommand{ctx: ctx, request: cmd, reply: reply}:
	case <-time.After(3 * time.Second):
		t.Fatal("command was not handed off")
	}
	select {
	case got := <-reply:
		if got != "queue_busy" || calls.Load() != 0 {
			t.Fatalf("cancelled command returned %q, zone calls %d", got, calls.Load())
		}
	case <-time.After(time.Second):
		t.Fatal("no result for an unsent command")
	}
	other, leaveOther := hub.join(source, false, streamLiveZone)
	defer leaveOther()
	if got := feed.act(context.Background(), cmd); got != "failed" {
		t.Fatalf("method error returned %q", got)
	}
	for _, viewer := range []<-chan []byte{frames, other} {
		select {
		case _, ok := <-viewer:
			if !ok {
				t.Fatal("method error disconnected a viewer")
			}
		case <-time.After(3 * time.Second):
			t.Fatal("no frame after method error")
		}
	}
	for _, want := range []string{"ok", "unknown", "stale"} {
		if got := feed.act(context.Background(), cmd); got != want {
			t.Fatalf("got %s, want %s", got, want)
		}
	}
	if calls.Load() != 3 {
		t.Fatal("commands replayed", calls.Load())
	}
}

// Only the SQL driver is simulated. Inspect the context GORM actually
// passes to each write without requiring a database or a wall-clock delay.
type liveAuditPool struct {
	gorm.ConnPool
	write func(context.Context, string, ...any) (sql.Result, error)
}

func (p liveAuditPool) ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error) {
	return p.write(ctx, query, args...)
}

type liveAuditInsert struct{}

func (liveAuditInsert) LastInsertId() (int64, error) { return 41, nil }
func (liveAuditInsert) RowsAffected() (int64, error) { return 1, nil }

func newLiveAuditController(t *testing.T, pool liveAuditPool) *Controller {
	t.Helper()
	db, err := gorm.Open(mysql.New(mysql.Config{Conn: pool, SkipInitializeWithVersion: true}),
		&gorm.Config{DisableAutomaticPing: true, SkipDefaultTransaction: true, Logger: gormlog.Default.LogMode(gormlog.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	r := database.NewResolver(database.NewConnections(db, nil, nil), nil, nil, nil)
	return &Controller{db: r, userevent: auditlog.NewUserEvent(r, nil)}
}

func TestLiveActionInFlight(t *testing.T) {
	const success = `{"method":"live_action","data":{"status":"ok"}}`
	for _, tc := range []struct {
		name           string
		renew, cancel  bool
		response, want string
	}{
		{"renew", true, false, success, "ok"},
		{"cancel POST", false, true, success, "ok"},
		{"lost reply", false, false, "", "unknown"},
		{"empty reply", false, false, `{"method":"live_action","data":{}}`, "unknown"},
		{"missing method", false, false, `{"data":{"status":"ok"}}`, "unknown"},
		{"wrong method", false, false, `{"method":"get_live_positions","data":{"status":"ok"}}`, "unknown"},
		{"silent zone", true, false, "", "unknown"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var updates []string
			a := newLiveAuditController(t, liveAuditPool{write: func(_ context.Context, query string, args ...any) (sql.Result, error) {
				if strings.HasPrefix(query, "UPDATE") {
					data, _ := args[0].(string)
					updates = append(updates, data)
				}
				return liveAuditInsert{}, nil
			}})
			received := make(chan struct{})
			release := make(chan struct{})
			reply := sync.OnceFunc(func() { close(release) })
			closed := make(chan struct{})
			var calls atomic.Int32
			zone := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
				defer close(closed)
				defer conn.Close()
				var req struct{ Method string }
				for websocket.JSON.Receive(conn, &req) == nil {
					switch req.Method {
					case "login":
						websocket.Message.Send(conn, `{"method":"login","data":{"status":"Ok"}}`)
					case "get_live_positions":
						websocket.Message.Send(conn, `{"method":"get_live_positions","data":{"status":"ok","full":true,"seq":1,"rows":"[]","removed":[]}}`)
					case "live_action":
						if calls.Add(1) != 1 {
							t.Error("command replayed")
							return
						}
						close(received)
						<-release
						if tc.response != "" {
							if err := websocket.Message.Send(conn, tc.response); err != nil {
								t.Error(err)
								return
							}
						}
						if tc.renew {
							// No more polling after the last viewer leaves, even if
							// the zone stays silent until the command deadline.
							conn.SetReadDeadline(time.Now().Add(5 * time.Second))
							if frame, err := conn.NewFrameReader(); err != nil || frame.PayloadType() != websocket.CloseFrame {
								t.Errorf("expected a close frame after the action: %v", err)
							}
							return
						}
						if tc.response == "" {
							return
						}
					}
				}
			}))
			defer zone.Close()
			defer reply()
			src := liveSource{liveZone: liveZone{4, 1, 9}, address: zone.Listener.Addr().String()}
			frames, leave := a.live.join(src, false, streamLiveZone)
			defer leave()
			select {
			case _, ok := <-frames:
				if !ok {
					t.Fatal("stream closed before baseline")
				}
			case <-time.After(3 * time.Second):
				t.Fatal("no baseline")
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			w := httptest.NewRecorder()
			e := echo.New()
			c := e.NewContext(httptest.NewRequest(http.MethodPost, "/", nil).WithContext(ctx), w)
			request.BindConnection(c, models.UserServerDatabaseConnection{})
			done := make(chan error, 1)
			go func() {
				done <- a.dispatchLiveAction(c, src, liveActionRequest{liveZone: src.liveZone, ID: 5, Token: 9, Name: "Scout", Action: "heal"})
			}()
			select {
			case <-received:
			case err := <-done:
				t.Fatalf("completed before dispatch: %v", err)
			case <-time.After(3 * time.Second):
				t.Fatal("zone did not receive command")
			}
			if tc.renew {
				if err := renewLive(echo.NewResponse(httptest.NewRecorder(), e), leave, func() {}); err != nil {
					t.Fatal(err)
				}
				if _, ok := a.live.source(src.liveRoute, src.liveZone); ok {
					t.Fatal("viewerless feed still accepting commands")
				}
			}
			if tc.cancel {
				cancel()
			}
			reply()
			select {
			case err := <-done:
				if err != nil || strings.TrimSpace(w.Body.String()) != `{"status":"`+tc.want+`"}` {
					t.Errorf("response %s, want %s (%v)", w.Body.String(), tc.want, err)
				}
				if len(updates) != 1 || !strings.Contains(updates[0], `"status":"`+tc.want+`"`) {
					t.Errorf("audit %q, want %s", updates, tc.want)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("no bounded result")
			}
			leave()
			select {
			case <-closed:
			case <-time.After(time.Second):
				t.Fatal("socket did not close after command")
			}
		})
	}
}

func TestLiveActionAuditDeadlines(t *testing.T) {
	var cancel context.CancelFunc
	var inserts, updates int
	pool := liveAuditPool{write: func(ctx context.Context, query string, _ ...any) (sql.Result, error) {
		if deadline, ok := ctx.Deadline(); !ok || time.Until(deadline) > 2*time.Second {
			t.Fatal("missing or excessive audit deadline")
		}
		if strings.HasPrefix(query, "INSERT") {
			inserts++
			if inserts == 1 {
				cancel()
				if !errors.Is(ctx.Err(), context.Canceled) {
					t.Fatal("attempt ignored client cancellation")
				}
				return nil, ctx.Err()
			}
			return liveAuditInsert{}, nil
		}
		if !strings.HasPrefix(query, "UPDATE") {
			t.Fatal("unexpected audit query", query)
		}
		updates++
		cancel()
		if ctx.Err() != nil {
			t.Fatal("client cancellation interrupted the outcome write")
		}
		return nil, context.DeadlineExceeded
	}}
	a := newLiveAuditController(t, pool)
	src := liveSource{liveZone: liveZone{4, 1, 9}, address: "local"}
	calls := attachLiveAuditFeed(t, a, src)
	var logs bytes.Buffer
	e := echo.New()
	e.Logger.SetOutput(&logs)
	post := func(w *httptest.ResponseRecorder) error {
		var ctx context.Context
		ctx, cancel = context.WithCancel(context.Background())
		defer cancel()
		c := e.NewContext(httptest.NewRequest(http.MethodPost, "/", nil).WithContext(ctx), w)
		request.BindConnection(c, models.UserServerDatabaseConnection{ServerDatabaseConnectionId: 7})
		return a.dispatchLiveAction(c, src, liveActionRequest{liveZone: src.liveZone, ID: 5, Token: 9, Name: "Scout", Action: "ban", Reason: "private reason"})
	}
	var rejected *echo.HTTPError
	if err := post(httptest.NewRecorder()); !errors.As(err, &rejected) || rejected.Code != http.StatusServiceUnavailable || calls.Load() != 0 {
		t.Fatal("command passed a cancelled audit attempt", err, calls.Load())
	}
	w := httptest.NewRecorder()
	if err := post(w); err != nil || w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != `{"status":"ok"}` {
		t.Fatal("outcome write failure changed the action response", err, w.Code, w.Body.String())
	}
	if calls.Load() != 1 || inserts != 2 || updates != 1 {
		t.Fatal("unexpected command, insert or update count", calls.Load(), inserts, updates)
	}
	logged := strings.ReplaceAll(logs.String(), `\"`, `"`)
	if !strings.Contains(logged, `live action 41 (status="ok")`) || strings.Contains(logged, "private reason") {
		t.Fatal("missing or unsanitized fallback audit result", logged)
	}
}

func attachLiveAuditFeed(t *testing.T, a *Controller, src liveSource) *atomic.Int32 {
	t.Helper()
	var calls atomic.Int32
	_, leave := a.live.join(src, false, func(ctx context.Context, _ liveSource, _ func() liveDemand, _ func([]byte, []byte), commands <-chan liveCommand) {
		for {
			select {
			case <-ctx.Done():
				return
			case cmd := <-commands:
				calls.Add(1)
				cmd.reply <- "ok"
			}
		}
	})
	t.Cleanup(leave)
	return &calls
}

// Called inside TestLivePersistedRule's isolated MariaDB fixture.
func checkLiveAudit(t *testing.T, db *gorm.DB) {
	t.Helper()
	log := logger.NewAppLogger()
	r := database.NewResolver(database.NewConnections(db, db, log), log, nil, nil)
	a := Controller{db: r, userevent: auditlog.NewUserEvent(r, nil)}
	src := liveSource{liveZone: liveZone{4, 1, 9}, address: "local"}
	calls := attachLiveAuditFeed(t, &a, src)
	action := liveActionRequest{liveZone: src.liveZone, ID: 5, Kind: 0, Token: 9, Name: "Scout", Action: "ban", Reason: "private reason"}
	var connection models.UserServerDatabaseConnection
	post := func() error {
		c := echo.New().NewContext(httptest.NewRequest(http.MethodPost, "/", nil), httptest.NewRecorder())
		request.BindConnection(c, connection)
		return a.dispatchLiveAction(c, src, action)
	}
	if err := db.Exec("CREATE TEMPORARY TABLE spire_user_event_log (id INT)").Error; err != nil {
		t.Fatal(err)
	}
	if post() == nil || calls.Load() != 0 {
		t.Fatal("dispatched without an audit record")
	}
	if err := db.Exec("DROP TEMPORARY TABLE spire_user_event_log").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`CREATE TEMPORARY TABLE spire_user_event_log (id INT PRIMARY KEY AUTO_INCREMENT, user_id INT, server_database_connection_id INT, event_name VARCHAR(64), data TEXT, created_at DATETIME, support_case_id INT, support_delivery_key VARCHAR(96), support_delivery_state VARCHAR(16))`).Error; err != nil {
		t.Fatal(err)
	}
	if err := post(); err != nil || calls.Load() != 1 {
		t.Fatal(err, calls.Load())
	}
	var data string
	if err := db.Raw("SELECT data FROM spire_user_event_log WHERE event_name='SAGE_LIVE_ACTION'").Row().Scan(&data); err != nil ||
		!strings.Contains(data, `"status":"ok"`) || !strings.Contains(data, `"name":"Scout"`) || strings.Contains(data, "private reason") {
		t.Fatal(err, data)
	}
	c := echo.New().NewContext(httptest.NewRequest(http.MethodPost, "/", nil), httptest.NewRecorder())
	request.BindConnection(c, connection)
	id, err := a.userevent.LogEditorEvent(c, "OTHER_EDITOR", "unchanged")
	if err != nil || id == 0 {
		t.Fatal("ordinary editor event was not recorded", err)
	}
	request.BindConnection(c, models.UserServerDatabaseConnection{ServerDatabaseConnectionId: 8})
	if err := a.userevent.FinishEditorAction(c, id, "wrong connection", ""); err == nil {
		t.Fatal("overwrote an event from a different connection")
	}

	// A slow connection webhook must not delay dispatch or its HTTP reply.
	// Both optional notifications receive the sanitized final outcome.
	messages := make(chan string, 2)
	release := make(chan struct{})
	hooks := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		messages <- r.URL.Path + " " + string(body)
		<-release
	}))
	defer hooks.Close()
	t.Setenv("DISCORD_MONITOR_URL", hooks.URL+"/monitor")
	connection.ServerDatabaseConnectionId = 9
	connection.ServerDatabaseConnection = models.ServerDatabaseConnection{
		ID: 9, Name: "Test", DiscordWebhookUrl: hooks.URL + "/connection",
	}
	result := make(chan error, 1)
	go func() { result <- post() }()
	select {
	case err := <-result:
		close(release)
		if err != nil || calls.Load() != 2 {
			t.Fatal(err, calls.Load())
		}
	case <-time.After(3 * time.Second):
		close(release)
		<-result
		t.Fatal("action waited on a webhook")
	}
	for _, path := range []string{"/connection", "/monitor"} {
		select {
		case msg := <-messages:
			if !strings.HasPrefix(msg, path+" ") || !strings.Contains(msg, `\"status\":\"ok\"`) ||
				!strings.Contains(msg, `\"action\":\"ban\"`) || !strings.Contains(msg, `\"event_id\":`) {
				t.Fatalf("incorrect webhook %s", msg)
			}
			for _, private := range []string{"private reason", "Scout", "token", "zone", "instance", "position", "play_feet"} {
				if strings.Contains(msg, private) {
					t.Fatalf("webhook exposed %s", private)
				}
			}
		case <-time.After(3 * time.Second):
			t.Fatalf("missing %s notification", path)
		}
	}
}
