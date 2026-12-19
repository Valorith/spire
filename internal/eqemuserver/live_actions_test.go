package eqemuserver

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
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
	"gorm.io/gorm"
)

func TestLiveSummonDestinations(t *testing.T) {
	cmd := liveActionRequest{ID: 2, Name: "Scout", Token: 3, Action: "summon"}
	if cmd.valid() {
		t.Fatal("player summon without a confirmed destination")
	}
	x, y, z := -12.0, 0.0, 3.75
	cmd.Position = map[string]*float64{"x": &x, "y": &y, "z": &z}
	if !cmd.valid() {
		t.Fatal("player summon rejected")
	}
	cmd.Kind = 4
	if cmd.valid() {
		t.Fatal("corpse summon must take its destination only from the online owner")
	}
	cmd.Position = nil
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
		r.Header.Set("Origin", tc.origin)
		if liveWriteOrigin(e.NewContext(r, httptest.NewRecorder())) != tc.ok {
			t.Error(tc)
		}
	}
	for _, body := range []string{
		`{"action":"kill","id":1,"kind":0,"name":"a","token":0}`,
		`{"action":"remove","id":1,"kind":4,"name":"a","token":2}`,
		`{"action":"kick","id":1,"kind":1,"name":"a","token":2}`,
		`{"action":"move","id":1,"kind":1,"name":"a","token":2,"position":{"x":1,"y":2,"z":null}}`,
		`{"action":"move","id":1,"kind":1,"name":"a","token":2,"position":{"x":0,"y":2,"z":100001}}`,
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
		websocket.Message.Send(conn, `{"data":{"status":"Ok"}}`)
		for websocket.JSON.Receive(conn, &req) == nil {
			switch req.Method {
			case "get_live_positions":
				websocket.Message.Send(conn, `{"data":{"status":"ok","full":true,"seq":1,"rows":"[]","removed":[]}}`)
			case "live_action":
				if req.Params.ID != 3 || req.Params.Instance != 7 || req.Params.Action != "heal" {
					t.Errorf("wrong action: %+v", req.Params)
				}
				switch calls.Add(1) {
				case 1:
					websocket.Message.Send(conn, `{"type":"method","error":"action rejected"}`)
				case 2:
					websocket.Message.Send(conn, `{"data":{"status":"ok"}}`)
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
	source := liveSource{liveZone{4, 0, 7}, server.Listener.Addr().String()}
	frames, leave := hub.join(source, streamLiveZone)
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
	other, leaveOther := hub.join(source, streamLiveZone)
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

// Called inside TestLivePersistedRule's isolated MariaDB fixture.
func checkLiveAudit(t *testing.T, db *gorm.DB) {
	t.Helper()
	log := logger.NewAppLogger()
	r := database.NewResolver(database.NewConnections(db, db, log), log, nil, nil)
	a := Controller{db: r, userevent: auditlog.NewUserEvent(r, nil)}
	src := liveSource{liveZone{4, 1, 9}, "local"}
	var calls atomic.Int32
	_, leave := a.live.join(src, func(ctx context.Context, _ liveSource, _ func() bool, _ func([]byte, bool), commands <-chan liveCommand) {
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
	defer leave()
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
	if err := db.Raw("SELECT data FROM spire_user_event_log WHERE event_name='SAGE_LIVE_ACTION'").Row().Scan(&data); err != nil || !strings.Contains(data, `"status":"ok"`) || strings.Contains(data, "private reason") {
		t.Fatal(err, data)
	}
	c := echo.New().NewContext(httptest.NewRequest(http.MethodPost, "/", nil), httptest.NewRecorder())
	request.BindConnection(c, connection)
	id, err := a.userevent.LogEditorEvent(c, "OTHER_EDITOR", "unchanged")
	if err != nil || id == 0 {
		t.Fatal("ordinary editor event was not recorded", err)
	}
	request.BindConnection(c, models.UserServerDatabaseConnection{ServerDatabaseConnectionId: 8})
	if err := a.userevent.FinishEditorAction(c, id, "wrong connection"); err == nil {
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
			if !strings.HasPrefix(msg, path+" ") || !strings.Contains(msg, `\"status\":\"ok\"`) || strings.Contains(msg, "private reason") {
				t.Fatalf("incorrect webhook %s", msg)
			}
		case <-time.After(3 * time.Second):
			t.Fatalf("missing %s notification", path)
		}
	}
}
