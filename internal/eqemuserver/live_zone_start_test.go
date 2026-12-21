package eqemuserver

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/EQEmuTools/spire/internal/auditlog"
	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/eqemuserverconfig"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/logger"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/pathmgmt"
	"github.com/labstack/echo/v4"
	"github.com/patrickmn/go-cache"
	gormlog "gorm.io/gorm/logger"
)

const (
	liveStartBody    = `{"zone":4,"version":0,"instance":0,"confirm":true}`
	liveStartOffline = `{"method":"get_zone_list","spire_zone_start":true,"data":[]}`
	liveStartPending = `{"spire_zone_start":true,"data":[{"zone_id":4,"booting_up":true}]}`
	liveStartRunning = `{"spire_zone_start":true,"data":[{"zone_id":4,"client_port":7001}]}`
)

// Run the registered route while the test owns the fake World socket.
func startHTTPRequest(t *testing.T, a *Controller, method, path, body string, setup func(echo.Context)) func(int, string) {
	t.Helper()
	e := echo.New()
	if setup != nil {
		e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
			return func(c echo.Context) error {
				setup(c)
				return next(c)
			}
		})
	}
	for _, r := range a.Routes() {
		e.Add(r.Method(), "/api/v1/"+r.Route(), r.Handler(), r.Middlewares()...)
	}
	r := httptest.NewRequest(method, "http://localhost/api/v1/eqemuserver/"+path, strings.NewReader(body))
	r.RemoteAddr = "127.0.0.1:54000"
	r.Header.Set("Content-Type", "application/json; charset=utf-8")
	r.Header.Set("Origin", "http://localhost")
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		e.ServeHTTP(w, r)
	}()
	return func(code int, want string) {
		t.Helper()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatal("Live request did not complete")
		}
		if w.Code != code || strings.TrimSpace(w.Body.String()) != want || w.Header().Get("Cache-Control") != "no-store, no-transform" {
			t.Fatalf("%s returned %d %s %v, want %d %s", path, w.Code, w.Body.String(), w.Header(), code, want)
		}
	}
}

func postLiveStart(t *testing.T, a *Controller, setup func(echo.Context)) func(int, string) {
	t.Helper()
	return startHTTPRequest(t, a, http.MethodPost, "live-zone-start", liveStartBody, setup)
}

func TestLiveZoneStartRequest(t *testing.T) {
	for _, body := range []string{
		"", "null", "[]", "{}", liveStartBody + "{}", liveStartBody + "x", liveStartBody + strings.Repeat(" ", 512),
		`{"zone":4,"instance":0,"confirm":true}`,
		`{"zone":4,"version":0,"confirm":true}`,
		`{"zone":4,"version":0,"instance":0}`,
		`{"zone":4,"version":0,"instance":0,"confirm":false}`,
		`{"zone":4,"version":0,"instance":0,"confirm":"true"}`,
		`{"zone":4,"version":0,"instance":0,"confirm":1}`,
		`{"zone":4,"version":1,"instance":0,"confirm":true}`,
		`{"zone":4,"version":0,"instance":9,"confirm":true}`,
		`{"zone":4,"version":null,"instance":0,"confirm":true}`,
		`{"zone":4,"version":0,"instance":null,"confirm":true}`,
		`{"zone":4,"version":0,"instance":-0,"confirm":true}`,
		`{"zone":4,"version":"0","instance":0,"confirm":true}`,
		`{"Zone":4,"version":0,"instance":0,"confirm":true}`,
		`{"zone":4,"version":0,"instance":0,"confirm":true,"server":7}`,
		`{"zone":4,"zone":5,"version":0,"instance":0,"confirm":true}`,
		`{"zone":4,"version":0,"instance":0,"confirm":false,"confirm":true}`,
		`{"zone":4,"version":0,"instance":0,"instance":0}`,
	} {
		startHTTPRequest(t, &Controller{}, http.MethodPost, "live-zone-start", body, nil)(400, `{"status":"invalid"}`)
	}
	for _, zone := range []string{"0", "-1", "65536", "4294967300", "1.0", "1e0", `"4"`, `"4\nother"`, "null", "true", "[]", "{}"} {
		body := strings.Replace(liveStartBody, "4", zone, 1)
		startHTTPRequest(t, &Controller{}, http.MethodPost, "live-zone-start", body, nil)(400, `{"status":"invalid"}`)
	}
	for _, id := range []uint32{1, 65535} {
		body := fmt.Sprintf(` {"confirm":true,"instance":0,"zone":%d,"version":0} `, id)
		if zone, ok := parseLiveStart(strings.NewReader(body)); !ok || zone != (liveZone{Zone: id}) {
			t.Fatal("rejected valid zone", id)
		}
	}
	for _, query := range []string{"?jwt=private", "?jwt=&jwt=private", "?zone=5", "?command=private", "?%6a%77%74=private"} {
		startHTTPRequest(t, &Controller{}, http.MethodPost, "live-zone-start"+query, liveStartBody, nil)(403, `{"status":"disabled"}`)
	}
	for _, contentType := range []string{"", "text/plain", "application/x-www-form-urlencoded", "application/json;invalid"} {
		postLiveStart(t, &Controller{}, func(c echo.Context) {
			c.Request().Header.Set("Content-Type", contentType)
		})(415, `{"status":"invalid"}`)
	}
}

func TestLiveZoneStartOrigin(t *testing.T) {
	for _, change := range []func(*http.Request){
		func(r *http.Request) { r.Header.Set("Origin", "http://localhost:9999") },
		func(r *http.Request) { r.Header.Set("Origin", "https://localhost") },
		func(r *http.Request) { r.Header.Set("Origin", "null") },
		func(r *http.Request) { r.Header.Add("Origin", "http://localhost") },
		func(r *http.Request) { r.Header.Set("Origin", "http://localhost@other.invalid") },
		func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "same-site") },
		func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") },
		func(r *http.Request) { r.Header.Add("Sec-Fetch-Site", "cross-site") },
	} {
		for _, signedIn := range []bool{false, true} {
			postLiveStart(t, &Controller{}, func(c echo.Context) {
				if signedIn {
					c.Set("user", models.User{ID: 2})
				}
				change(c.Request())
			})(403, `{"status":"disabled"}`)
		}
	}
	postLiveStart(t, &Controller{}, func(c echo.Context) {
		c.Request().RemoteAddr = "192.0.2.1:5000"
	})(403, `{"status":"disabled"}`)
	postLiveStart(t, &Controller{}, func(c echo.Context) {
		c.Request().Header.Set("X-Forwarded-For", "127.0.0.1")
	})(403, `{"status":"disabled"}`)
	r := httptest.NewRequest(http.MethodPost, "http://game.example:8443/", nil)
	r.Header.Set("Origin", "https://game.example:8443")
	r.Header.Set("X-Forwarded-Proto", "https")
	c := echo.New().NewContext(r, httptest.NewRecorder())
	c.Set("user", models.User{ID: 2})
	if !liveStartOrigin(c) {
		t.Fatal("same-origin HTTPS proxy rejected")
	}
}

func TestLiveZoneStartReply(t *testing.T) {
	for _, status := range []string{"starting", "running", "disabled", "locked", "invalid", "no_capacity", "unavailable"} {
		for _, tracked := range []bool{false, true} {
			if got := liveStartReply(`{"status":"`+status+`","zone":4}`, 4, tracked); got != (liveZoneReply{Status: status}) {
				t.Errorf("unexpected reply for %q (tracked=%v)", status, tracked)
			}
		}
	}
	for _, line := range []string{
		"", "private detail", "null", `{"status":"starting"}`, `{"zone":4}`,
		`{"zone":"4","status":"running"}`, `{"zone":5,"status":"running"}`,
		`{"zone":4,"status":"ok"}`, `{"zone":4,"status":"private detail"}`,
		`{"zone":4,"Status":"starting"}`, `{"zone":4,"status":"starting","debug":"private detail"}`,
		`{"zone":4,"status":"disabled","status":"running"}`, `{"zone":4,"status":"running"}{}`,
		"{\"zone\":4,\n\"status\":\"running\"}", strings.Repeat(" ", 256) + `{"zone":4,"status":"running"}`,
	} {
		for _, tracked := range []bool{false, true} {
			if got := liveStartReply(line, 4, tracked); got != (liveZoneReply{Status: "unknown"}) {
				t.Errorf("accepted invalid acknowledgement %q (tracked=%v)", line, tracked)
			}
		}
	}
}

func TestLiveZoneStartTrackedReply(t *testing.T) {
	const ack = `{"zone":4,"status":"starting","token":"` + liveControlToken + `"}`
	if got := liveStartReply(ack, 4, true); got != (liveZoneReply{Status: "starting", Token: liveControlToken}) {
		t.Fatal("tracked start lost its boot token")
	}
	unknown := liveZoneReply{Status: "unknown"}
	if liveStartReply(ack, 4, false) != unknown {
		t.Fatal("untracked start accepted an unsolicited boot token")
	}
	for _, bad := range []string{
		strings.Replace(ack, `"zone":4`, `"zone":5`, 1),
		strings.Replace(ack, `"token"`, `"Token"`, 1),
		strings.Replace(ack, `"token"`, `"token":null,"token"`, 1),
		strings.Replace(ack, "starting", "running", 1),
		strings.Replace(ack, "starting", "locked", 1),
		strings.Replace(ack, `"`+liveControlToken+`"`, "null", 1),
		strings.Replace(ack, liveControlToken, "", 1),
		strings.Replace(ack, liveControlToken, strings.ToUpper(liveControlToken), 1),
		strings.Replace(ack, liveControlToken, strings.ReplaceAll(liveControlToken, "-", ""), 1),
		strings.Replace(ack, liveControlToken, "00000000-0000-0000-0000-000000000000", 1),
		strings.Replace(ack, "}", `,"private":"secret"}`, 1),
		ack + "{}",
	} {
		if got := liveStartReply(bad, 4, true); got != unknown {
			t.Error("accepted malformed or unrelated tracked acknowledgement")
		}
	}
}

// Keep the actual resolver, pool binding, rules, grants and audit code on
// the request path. Only the SQL driver and World peer are fakes.
type liveStartDB struct {
	t                        *testing.T
	rules, admins            int
	noZone, noRead, noWrite  bool
	revokeAdmin, revokeWrite int
	failBegin, failFinish    bool
	cancelAfterBegin         context.CancelFunc
	eventName                string
	audit                    chan string
}

type liveStartRows struct {
	columns []string
	rows    [][]driver.Value
}

func (r *liveStartRows) Columns() []string { return r.columns }
func (r *liveStartRows) Close() error      { return nil }
func (r *liveStartRows) Next(values []driver.Value) error {
	if len(r.rows) == 0 {
		return io.EOF
	}
	copy(values, r.rows[0])
	r.rows = r.rows[1:]
	return nil
}

func (db *liveStartDB) Connect(context.Context) (driver.Conn, error) { return db, nil }
func (*liveStartDB) Driver() driver.Driver                           { return nil }
func (*liveStartDB) Close() error                                    { return nil }
func (*liveStartDB) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("unexpected prepare")
}
func (*liveStartDB) Begin() (driver.Tx, error) { return nil, errors.New("unexpected transaction") }

func (db *liveStartDB) QueryContext(_ context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	switch {
	case strings.Contains(query, "FROM `zone`"):
		rows := &liveStartRows{columns: []string{"ruleset"}}
		if !db.noZone {
			rows.rows = [][]driver.Value{{int64(1)}}
		}
		return rows, nil
	case strings.Contains(query, "rule_values"):
		db.rules++
		if len(args) != 3 || args[0].Value != liveRule || args[1].Value != liveActionRule {
			db.t.Error("missing Live rules", query, args)
		}
		return &liveStartRows{[]string{"rule_name", "rule_value"}, [][]driver.Value{
			{liveRule, fmt.Sprint(!db.noRead)},
			{liveActionRule, fmt.Sprint(!db.noWrite && db.revokeWrite != db.rules)},
		}}, nil
	case strings.Contains(query, "spire_users") && strings.Contains(query, "is_admin"):
		db.admins++
		count := int64(1)
		if db.admins == db.revokeAdmin {
			count = 0
		}
		return &liveStartRows{[]string{"count(*)"}, [][]driver.Value{{count}}}, nil
	case strings.Contains(query, "FROM `instance_list`"):
		return &liveStartRows{[]string{"id"}, [][]driver.Value{{int64(8)}}}, nil
	default:
		db.t.Error("unexpected query", query)
		return nil, errors.New("unexpected query")
	}
}

func (db *liveStartDB) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	if _, ok := ctx.Deadline(); !ok || ctx.Err() != nil || !strings.Contains(query, "spire_user_event_log") {
		db.t.Error("unbounded, cancelled or unexpected audit write", query, ctx.Err())
	}
	switch {
	case strings.HasPrefix(query, "INSERT"):
		if args[2].Value != db.eventName {
			db.t.Error("wrong event", args)
		}
		if db.failBegin {
			return nil, errors.New("private SQL error")
		}
		db.audit <- fmt.Sprintf("%v/%v %s", args[0].Value, args[1].Value, args[3].Value)
		if db.cancelAfterBegin != nil {
			db.cancelAfterBegin()
		}
	case strings.HasPrefix(query, "UPDATE"):
		if len(args) != 4 || args[1].Value != int64(41) {
			db.t.Error("missing attempt ID", args)
		}
		db.audit <- fmt.Sprintf("%v/%v %s", args[2].Value, args[3].Value, args[0].Value)
		if db.failFinish {
			return nil, errors.New("private SQL error")
		}
	default:
		db.t.Error("unexpected mutation", query)
	}
	return liveAuditInsert{}, nil
}

func (db *liveStartDB) checkAudit(t *testing.T, owner, status string) {
	t.Helper()
	db.checkZoneAudit(t, owner, status, false)
}

func (db *liveStartDB) checkZoneAudit(t *testing.T, owner, status string, previousStopped bool) {
	t.Helper()
	select {
	case got := <-db.audit:
		want := owner + ` {"zone":4,"version":0,"instance":0,"status":"` + status + `"}`
		if previousStopped {
			want = strings.TrimSuffix(want, "}") + `,"previous_stopped":true}`
		}
		if got != want {
			t.Fatalf("audit %q, want %q", got, want)
		}
	default:
		t.Fatalf("missing %s audit", status)
	}
}

func newLiveStartFixture(t *testing.T) (*Controller, *net.TCPListener, *liveStartDB) {
	t.Helper()
	useLocalLiveTestConfig(t)
	world := liveTestListener(t)
	root := t.TempDir()
	cfg := fmt.Sprintf(`{"server":{"database":{"host":"localhost","port":"3306","db":"game"},"world":{"telnet":{"port":"%d"}}}}`, world.Addr().(*net.TCPAddr).Port)
	if err := os.WriteFile(filepath.Join(root, "eqemu_config.json"), []byte(cfg), 0600); err != nil {
		t.Fatal(err)
	}
	log := logger.NewAppLogger()
	paths := pathmgmt.NewPathManagement(log)
	paths.SetServerPath(root)
	a := &Controller{logger: log, serverconfig: eqemuserverconfig.NewConfig(log, paths)}
	data := &liveStartDB{t: t, eventName: "SAGE_LIVE_ZONE_START", audit: make(chan string, 8)}
	pool := sql.OpenDB(data)
	t.Cleanup(func() { pool.Close() })
	// The MySQL dialector still describes the configured pool. Swap the
	// driver before GORM executes any statements, including Row().Scan.
	db := liveTestPool(t, "qa@tcp(localhost:3306)/game")
	db.ConnPool, db.Statement.ConnPool = pool, pool
	db.SkipDefaultTransaction = true
	db.Logger = gormlog.Default.LogMode(gormlog.Silent)
	store := cache.New(cache.NoExpiration, 0)
	a.cache = store
	store.SetDefault("active-user-db-connection-2", models.UserServerDatabaseConnection{})
	a.db = database.NewResolver(database.NewConnections(db, db, log), log, nil, store)
	a.userevent = auditlog.NewUserEvent(a.db, store)
	return a, world, data
}

func liveStartAdmin(c echo.Context) {
	c.Set("user", models.User{ID: 2, IsAdmin: true})
	request.SetAuthorizedConnectionID(c, 0)
}

func liveStartHandshake(t *testing.T, conn net.Conn, snapshot string) *bufio.Reader {
	t.Helper()
	fmt.Fprint(conn, "assuming admin\n\r> ")
	reader := bufio.NewReader(conn)
	for _, cmd := range []string{"echo off", "acceptmessages off", "api get_zone_list"} {
		line, err := reader.ReadString('\n')
		if err != nil || !strings.HasSuffix(line, cmd+"\n") {
			t.Fatalf("expected %q, got %q (%v)", cmd, line, err)
		}
		if cmd == "api get_zone_list" {
			fmt.Fprint(conn, snapshot+"\n\r")
		}
		fmt.Fprint(conn, "> ")
	}
	return reader
}

func expectLiveStartClosed(t *testing.T, reader *bufio.Reader) {
	t.Helper()
	if line, err := reader.ReadString('\n'); line != "" || err != io.EOF {
		t.Fatalf("expected closed console with no further commands, got %q (%v)", line, err)
	}
}

func liveStartDiscovery(t *testing.T, world *net.TCPListener, snapshot string) {
	t.Helper()
	c := acceptLiveTest(t, world)
	defer c.Close()
	expectLiveStartClosed(t, liveStartHandshake(t, c, snapshot))
}

func TestLiveZoneStartDisabled(t *testing.T) {
	for _, reason := range []string{"zone missing", "positions off", "actions off", "admin revoked", "connection changed", "unconfigured", "anonymous hosted"} {
		t.Run(reason, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			var setup func(echo.Context)
			switch reason {
			case "zone missing":
				db.noZone = true
			case "positions off":
				db.noRead = true
			case "actions off":
				db.noWrite = true
			case "admin revoked":
				db.revokeAdmin, setup = 1, liveStartAdmin
			case "connection changed":
				setup = func(c echo.Context) {
					liveStartAdmin(c)
					request.SetAuthorizedConnectionID(c, 7)
				}
			case "unconfigured":
				a.serverconfig = nil
			case "anonymous hosted":
				t.Setenv("APP_ENV", "production")
				t.Setenv("JWT_SECRET_KEY", "test-key")
				t.Setenv("SPIRE_LIVE_CONNECTION_ID", "7")
				t.Setenv("SPIRE_LIVE_WORLD_PORT", fmt.Sprint(world.Addr().(*net.TCPAddr).Port))
			}
			postLiveStart(t, a, setup)(200, `{"status":"disabled"}`)
			if len(db.audit) != 0 {
				t.Fatal("disabled start reached audit")
			}
			assertNoLiveDial(t, world)
		})
	}
}

func TestLiveZoneStartHostedAccess(t *testing.T) {
	view := liveGrant{ResourceName: liveReadGrant, CanRead: 1}
	act := liveGrant{ResourceName: liveWriteGrant, CanWrite: 1}
	for _, tc := range []struct {
		name   string
		grants []liveGrant
	}{
		{"no membership", nil},
		{"read only", []liveGrant{view}},
		{"write only", []liveGrant{act}},
		{"wrong connection", []liveGrant{view, act}},
		{"no session secret", []liveGrant{view, act}},
		{"hosted read-only owner", []liveGrant{{Owner: 2}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newLiveAtlasFixture(t)
			tunnel := liveTestListener(t)
			t.Setenv("APP_ENV", "production")
			t.Setenv("JWT_SECRET_KEY", "test-key")
			t.Setenv("IS_HOSTED_READ_ONLY_MODE", "0")
			t.Setenv("SPIRE_LIVE_CONNECTION_ID", "7")
			t.Setenv("SPIRE_LIVE_WORLD_PORT", fmt.Sprint(f.world.Addr().(*net.TCPAddr).Port))
			t.Setenv("SPIRE_LIVE_SOCKS5_PORT", fmt.Sprint(tunnel.Addr().(*net.TCPAddr).Port))
			f.cache.SetDefault("active-user-db-connection-2", models.UserServerDatabaseConnection{
				ID: 99, UserId: 2, Active: 1, ServerDatabaseConnectionId: 7,
				ServerDatabaseConnection: models.ServerDatabaseConnection{ID: 7, DbHost: "localhost", DbPort: "3306", DbName: "game"},
			})
			f.grants = tc.grants
			checks := 1
			switch tc.name {
			case "wrong connection":
				t.Setenv("SPIRE_LIVE_CONNECTION_ID", "9")
				checks = 0
			case "no session secret":
				t.Setenv("JWT_SECRET_KEY", "")
				checks = 0
			case "hosted read-only owner":
				t.Setenv("IS_HOSTED_READ_ONLY_MODE", "1")
				checks = 0
			}
			setup := func(c echo.Context) {
				c.Set("user", models.User{ID: 2, IsAdmin: true})
				request.SetAuthorizedConnectionID(c, 7)
			}
			for _, route := range []struct{ path, body string }{
				{"live-zone-start", liveStartBody},
				{"live-zone-control", liveControlBody("status")},
				{"live-zone-control", liveControlBody("stop")},
			} {
				f.queries = nil
				startHTTPRequest(t, f.controller, http.MethodPost, route.path, route.body, setup)(200, `{"status":"disabled"}`)
				if len(f.queries) != checks || (checks == 1 && f.queries[0] != "spire_users") {
					t.Fatalf("unexpected grant queries %v", f.queries)
				}
			}
			assertNoLiveDial(t, tunnel)
			assertNoLiveDial(t, f.world)
		})
	}
}

func TestLiveZoneStartTunnel(t *testing.T) {
	for _, mode := range []string{"started", "proxy refused", "no admin", "connection lost"} {
		t.Run(mode, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			tunnel := liveTestListener(t)
			t.Setenv("APP_ENV", "production")
			t.Setenv("JWT_SECRET_KEY", "test-key")
			t.Setenv("DISCORD_MONITOR_URL", "")
			t.Setenv("SPIRE_LIVE_CONNECTION_ID", "7")
			t.Setenv("SPIRE_LIVE_WORLD_PORT", fmt.Sprint(world.Addr().(*net.TCPAddr).Port))
			t.Setenv("SPIRE_LIVE_SOCKS5_PORT", fmt.Sprint(tunnel.Addr().(*net.TCPAddr).Port))
			route, configured := hostedLiveRoute(2, 7)
			if !configured || route.tunnel != tunnel.Addr().String() || route.world != world.Addr().String() {
				t.Fatal("wrong hosted route")
			}
			w := httptest.NewRecorder()
			c := echo.New().NewContext(httptest.NewRequest(http.MethodPost, "/", nil), w)
			c.Set("user", models.User{ID: 2})
			request.BindConnection(c, models.UserServerDatabaseConnection{ServerDatabaseConnectionId: 7})
			zone := liveZone{Zone: 4}
			console := a.liveStartConsole(c.Request().Context(), route)
			ready := make(chan error, 1)
			go func() {
				list, err := readZoneList(console)
				if err == nil && list.startStatus(zone) != "" {
					err = errors.New("missing capability")
				}
				ready <- err
			}()
			conn := acceptLiveTunnel(t, tunnel, world)
			if mode == "proxy refused" {
				conn.Write([]byte{5, 5, 0, 1, 127, 0, 0, 1, 0, 0})
			} else {
				conn.Write([]byte{5, 0, 0, 1, 127, 0, 0, 1, 0, 0})
			}
			if mode == "proxy refused" || mode == "no admin" {
				if mode == "no admin" {
					fmt.Fprint(conn, "username: ")
					conn.(*net.TCPConn).CloseWrite()
					data, _ := io.ReadAll(conn)
					if strings.Contains(string(data), "spire") || strings.Contains(string(data), "api get_zone_list") {
						t.Fatal("used unauthenticated World console")
					}
				}
				if err := <-ready; err == nil || len(db.audit) != 0 {
					t.Fatal("failed tunnel or login accepted")
				}
			} else {
				reader := liveStartHandshake(t, conn, liveStartOffline)
				if err := <-ready; err != nil {
					t.Fatal(err)
				}
				if mode == "connection lost" {
					console.Close() // Command must not dial another World.
				}
				done := make(chan error, 1)
				go func() { done <- a.dispatchLiveStart(c, console, zone, false) }()
				want := "unknown"
				if mode == "started" {
					if line, err := reader.ReadString('\n'); err != nil || line != "spirezonestart 4\n" {
						t.Fatalf("unexpected tunneled command %q (%v)", line, err)
					}
					fmt.Fprint(conn, `{"zone":4,"status":"starting"}`+"\n\r> ")
					want = "starting"
				}
				if err := <-done; err != nil || strings.TrimSpace(w.Body.String()) != `{"status":"`+want+`"}` {
					t.Fatal(err, w.Body.String())
				}
				db.checkAudit(t, "2/7", "requested")
				db.checkAudit(t, "2/7", want)
			}
			console.Close()
			assertNoLiveDial(t, world)
			assertNoLiveDial(t, tunnel)
		})
	}
}

const liveStartInstances = "live-positions?action=instances&zone=4&version=0&instance=0"

func TestLiveZoneStartOffer(t *testing.T) {
	a, world, db := newLiveStartFixture(t)
	get := func(path string) func(int, string) {
		return startHTTPRequest(t, a, http.MethodGet, path, "", nil)
	}
	get("live-positions?action=check&zone=4&version=0&instance=0")(200, `{"status":"enabled"}`)
	assertNoLiveDial(t, world)
	getInstances := get(liveStartInstances)
	// A previous occupant, another instance and an unrelated starting zone
	// do not reserve this zone's base worker.
	liveStartDiscovery(t, world, `{"spire_zone_start":true,"data":[
		{"zone_id":0,"previous_zone_id":4},{"zone_id":4,"instance_id":8,"client_port":7002},
		{"zone_id":7,"booting_up":true}]}`)
	getInstances(200, `{"actions":true,"can_start":true,"instances":[8],"status":"ok"}`)
	for _, query := range []string{"zone=4&version=1&instance=0", "zone=4&version=0&instance=8"} {
		get("live-positions?action=instances&"+query)(200, `{"actions":true,"instances":[8],"status":"ok"}`)
	}
	get("live-positions?action=instances&zone=65536&version=0&instance=0")(200, `{"actions":true,"instances":[],"status":"ok"}`)
	db.noWrite = true
	get(liveStartInstances)(200, `{"actions":false,"instances":[8],"status":"ok"}`)
	db.noRead = true
	get(liveStartInstances)(200, `{"status":"disabled"}`)
	if len(a.live.feeds) != 0 || len(db.audit) != 0 {
		t.Fatal("discovery created a stream or mutation")
	}
	assertNoLiveDial(t, world)
}

func TestLiveZoneStartAlreadyReservedOrUnsupported(t *testing.T) {
	for _, tc := range []struct{ name, snapshot, instances, status string }{
		{"old World", `{"data":[]}`, "[]", "disabled"},
		{"disabled", `{"spire_zone_start":false,"data":[]}`, "[]", "disabled"},
		{"string", `{"spire_zone_start":"true","data":[]}`, "[]", "disabled"},
		{"wrong case", `{"SPIRE_ZONE_START":true,"data":[]}`, "[]", "disabled"},
		{"error", `{"spire_zone_start":true,"data":[],"error":"private"}`, "[]", "disabled"},
		{"nested", `{"data":[{"spire_zone_start":true}]}`, "[]", "disabled"},
		{"missing list", `{"spire_zone_start":true}`, "[]", "unavailable"},
		{"other method", `{"method":"other","spire_zone_start":true,"data":[]}`, "[]", "unavailable"},
		{"running", liveStartRunning, "[0]", "running"},
		{"pending", liveStartPending, "[]", "starting"},
		{"pending with port", `{"spire_zone_start":true,"data":[{"zone_id":4,"booting_up":true,"client_port":7001}]}`, "[]", "starting"},
		{"bad port", `{"spire_zone_start":true,"data":[{"zone_id":4,"client_port":65536}]}`, "[]", "unavailable"},
		{"bad instance", `{"spire_zone_start":true,"data":[{"zone_id":4,"instance_id":-1}]}`, "[]", "unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			get := startHTTPRequest(t, a, http.MethodGet, liveStartInstances, "", nil)
			liveStartDiscovery(t, world, tc.snapshot)
			extra := ""
			if tc.status == "starting" {
				extra = `,"starting":true`
			}
			get(200, `{"actions":true,"instances":`+tc.instances+extra+`,"status":"ok"}`)
			postLiveStart(t, a, nil)(200, `{"status":"`+tc.status+`"}`)
			if len(db.audit) != 0 {
				t.Fatal("unneeded write")
			}
			assertNoLiveDial(t, world)
		})
	}
}

func TestLiveZoneStartRechecksBeforeMutation(t *testing.T) {
	for _, tc := range []struct {
		name, snapshot string
		code           int
		status         string
	}{
		{"World changed", `{"data":[]}`, 200, "disabled"},
		{"duplicate support flag", `{"data":[],"spire_zone_start":false,"spire_zone_start":true}`, 503, "unavailable"},
		{"conflicting lists", `{"spire_zone_start":true,"data":[{"zone_id":4,"booting_up":true}],"data":[]}`, 503, "unavailable"},
		{"malformed World reply", `private diagnostic`, 503, "unavailable"},
		{"reserved", liveStartPending, 200, "starting"},
		{"tracked reservation", `{"spire_zone_start":true,"spire_zone_control":true,"data":[{"zone_id":4,"booting_up":true}]}`, 200, "starting"},
		{"someone entered", liveStartRunning, 200, "running"},
		{"grant revoked", liveStartOffline, 200, "disabled"},
		{"rule revoked", liveStartOffline, 200, "disabled"},
		{"audit unavailable", liveStartOffline, 503, "unavailable"},
		{"audit not configured", liveStartOffline, 503, "unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			db.failBegin = tc.name == "audit unavailable"
			if tc.name == "audit not configured" {
				a.userevent = nil
			}
			if tc.name == "grant revoked" {
				db.revokeAdmin = 2
			}
			if tc.name == "rule revoked" {
				db.revokeWrite = 2
			}
			post := postLiveStart(t, a, liveStartAdmin)
			liveStartDiscovery(t, world, liveStartOffline)
			liveStartDiscovery(t, world, tc.snapshot)
			post(tc.code, `{"status":"`+tc.status+`"}`)
			if len(db.audit) != 0 {
				t.Fatal("unexpected command audit")
			}
			assertNoLiveDial(t, world)
		})
	}
}

func TestLiveZoneStartDiscoveryFailure(t *testing.T) {
	a, world, db := newLiveStartFixture(t)
	post := postLiveStart(t, a, nil)
	liveStartDiscovery(t, world, "private World error")
	post(503, `{"status":"unavailable"}`)
	if len(db.audit) != 0 {
		t.Fatal("unavailable World reached audit")
	}
	assertNoLiveDial(t, world)
}

func TestLiveZoneStartCanceledBeforeSend(t *testing.T) {
	a, world, db := newLiveStartFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	db.cancelAfterBegin = cancel
	post := postLiveStart(t, a, func(c echo.Context) {
		c.SetRequest(c.Request().WithContext(ctx))
	})
	liveStartDiscovery(t, world, liveStartOffline)
	liveStartDiscovery(t, world, liveStartOffline)
	post(200, `{"status":"unavailable"}`)
	db.checkAudit(t, "0/0", "requested")
	db.checkAudit(t, "0/0", "unavailable")
	assertNoLiveDial(t, world)
}

func TestLiveZoneStartInvalidatesInFlightDiscovery(t *testing.T) {
	a := Controller{logger: logger.NewAppLogger()}
	world := liveTestListener(t)
	route := liveRoute{world: world.Addr().String()}
	discover := func() <-chan liveWorldSnapshot {
		done := make(chan liveWorldSnapshot, 1)
		go func() {
			list, err := a.discoverLive(context.Background(), route)
			if err != nil {
				t.Error(err)
			}
			done <- list
		}()
		return done
	}
	old := discover()
	late := acceptLiveTest(t, world)
	a.liveWorld.invalidate(route)
	fresh := discover()
	liveStartDiscovery(t, world, liveStartRunning)
	zone := liveZone{Zone: 4}
	if (<-fresh).startStatus(zone) != "running" {
		t.Fatal("post-start lookup joined the older request")
	}
	expectLiveStartClosed(t, liveStartHandshake(t, late, liveControlIdle))
	stale := <-old
	if stale.spireZoneStart || stale.spireZoneControl || (<-discover()).startStatus(zone) != "running" {
		t.Fatal("late offline response re-enabled Start or replaced the new snapshot")
	}
	assertNoLiveDial(t, world)
}

func TestLiveZoneStartTrackedDispatch(t *testing.T) {
	const (
		tracked    = "spirezonestart 4 tracked"
		legacy     = "spirezonestart 4"
		starting   = `{"zone":4,"status":"starting"}`
		dispatched = `{"zone":4,"status":"starting","token":"` + liveControlToken + `"}`
	)
	for _, tc := range []struct{ name, cached, fresh, command, ack, status, token string }{
		{"new dispatch", liveStartOffline, liveControlIdle, tracked, dispatched, "starting", liveControlToken},
		{"already reserved", liveControlIdle, liveControlIdle, tracked, starting, "starting", ""},
		{"lost reply", liveControlIdle, liveControlIdle, tracked, "", "unknown", ""},
		{"malformed token", liveControlIdle, liveControlIdle, tracked, strings.Replace(dispatched, liveControlToken, "bad", 1), "unknown", ""},
		{"capability lost", liveControlIdle, liveStartOffline, legacy, starting, "starting", ""},
		{"unrequested token", liveControlIdle, liveStartOffline, legacy, dispatched, "unknown", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			post := postLiveStart(t, a, liveStartAdmin)
			liveStartDiscovery(t, world, tc.cached)
			conn := acceptLiveTest(t, world)
			reader := liveStartHandshake(t, conn, tc.fresh)
			replyLiveControlWorld(t, conn, reader, tc.command, tc.ack)
			if tc.ack != "" {
				expectLiveStartClosed(t, reader)
			}
			want := `{"status":"` + tc.status + `"`
			if tc.token != "" {
				want += `,"token":"` + tc.token + `"`
			}
			post(200, want+"}")
			db.checkAudit(t, "2/0", "requested")
			db.checkAudit(t, "2/0", tc.status)
			if len(db.audit) != 0 {
				t.Fatal("duplicate start audit")
			}
			assertNoLiveDial(t, world)
		})
	}
}

func TestLiveZoneStartPrivateReply(t *testing.T) {
	a, world, db := newLiveStartFixture(t)
	t.Setenv("TELNET_DEBUG", "3")
	file, err := os.CreateTemp(t.TempDir(), "console")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	// AppLogger captures its writer at construction. Restore stderr before
	// running any requests, including the shared World discovery.
	func() {
		stderr := os.Stderr
		os.Stderr = file
		defer func() { os.Stderr = stderr }()
		a.logger = logger.NewAppLogger()
	}()
	a.logger.SetDebugLevel(3)
	db.failFinish = true
	var fallback bytes.Buffer
	post := postLiveStart(t, a, func(c echo.Context) {
		liveStartAdmin(c)
		c.Logger().SetOutput(&fallback)
	})
	liveStartDiscovery(t, world, liveControlIdle)
	conn := acceptLiveTest(t, world)
	reader := liveStartHandshake(t, conn, liveControlIdle)
	replyLiveControlWorld(t, conn, reader, "spirezonestart 4 tracked", `{"zone":4,"status":"starting","token":"`+liveControlToken+`"}`)
	expectLiveStartClosed(t, reader)
	post(200, `{"status":"starting","token":"`+liveControlToken+`"}`)
	a.logger.DebugVvv().Msg("debug still enabled")
	logs, err := os.ReadFile(file.Name())
	if err != nil || !bytes.Contains(logs, []byte("get_zone_list")) || !bytes.Contains(logs, []byte("debug still enabled")) ||
		!strings.Contains(fallback.String(), "start 41") {
		t.Fatal("missing debug output or audit fallback", err)
	}
	if bytes.Contains(logs, []byte(liveControlToken)) || strings.Contains(fallback.String(), liveControlToken) {
		t.Fatal("boot token exposed in logs")
	}
}

func TestLiveZoneStartDispatch(t *testing.T) {
	for _, tc := range []struct{ name, line, want string }{
		{"started", `{"zone":4,"status":"starting"}`, "starting"},
		{"browser left", `{"zone":4,"status":"running"}`, "running"},
		{"full", `{"zone":4,"status":"no_capacity"}`, "no_capacity"},
		{"lost reply", "", "unknown"},
		{"silent World", "", "unknown"},
		{"wrong target", `{"zone":40,"status":"starting"}`, "unknown"},
		{"private reply", `{"zone":4,"status":"starting","private":"secret"}`, "unknown"},
		{"audit finish failed", `{"zone":4,"status":"locked"}`, "locked"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			db.failFinish = tc.name == "audit finish failed"
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			get := startHTTPRequest(t, a, http.MethodGet, liveStartInstances, "", liveStartAdmin)
			liveStartDiscovery(t, world, liveStartOffline)
			get(200, `{"actions":true,"can_start":true,"instances":[],"status":"ok"}`)
			var logs bytes.Buffer
			post := postLiveStart(t, a, func(c echo.Context) {
				liveStartAdmin(c)
				c.SetRequest(c.Request().WithContext(ctx))
				c.Logger().SetOutput(&logs)
			})
			conn := acceptLiveTest(t, world)
			reader := liveStartHandshake(t, conn, liveStartOffline)
			if line, err := reader.ReadString('\n'); err != nil || line != "spirezonestart 4\n" {
				t.Fatalf("command %q (%v)", line, err)
			}
			db.checkAudit(t, "2/0", "requested")
			if tc.name == "browser left" {
				cancel()
			}
			// A duplicate click must not queue up behind the first request.
			postLiveStart(t, a, liveStartAdmin)(429, `{"status":"unavailable"}`)
			if tc.line != "" {
				fmt.Fprint(conn, tc.line+"\n\r> ")
				expectLiveStartClosed(t, reader)
			} else if tc.name == "silent World" {
				expectLiveStartClosed(t, reader)
			} else {
				conn.Close()
			}
			post(200, `{"status":"`+tc.want+`"}`)
			db.checkAudit(t, "2/0", tc.want)
			if strings.Contains(logs.String(), "private") || strings.Contains(logs.String(), "secret") ||
				(db.failFinish && (!strings.Contains(logs.String(), "start 41") || !strings.Contains(logs.String(), tc.want))) {
				t.Fatal("missing or unsanitized audit fallback", logs.String())
			}
			postLiveStart(t, a, liveStartAdmin)(429, `{"status":"unavailable"}`)
			if len(db.audit) != 0 || time.Now().Before(a.liveWorld.expires) {
				t.Fatal("extra audit or retained offline snapshot")
			}
			assertNoLiveDial(t, world)
		})
	}
}
