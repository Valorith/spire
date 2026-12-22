package eqemuserver

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/eqemuserverconfig"
	"github.com/EQEmuTools/spire/internal/logger"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/pathmgmt"
	mysqldriver "github.com/go-sql-driver/mysql"
	"github.com/labstack/echo/v4"
	"golang.org/x/net/websocket"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
)

// Tests of ordinary map and legacy Play subscriptions never supply a boot.
func (h *liveHub) join(source liveSource, play bool, run liveProducer) (chan []byte, func()) {
	frames, leave, _ := h.joinViewer(source, play, "", run)
	return frames, leave
}

func TestLivePlayDemandFollowsOnlyCurrentManagers(t *testing.T) {
	var hub liveHub
	source := liveSource{liveZone: liveZone{Zone: 54}}
	ready := make(chan func() liveDemand, 1)
	starts := atomic.Int32{}
	run := func(ctx context.Context, _ liveSource, demand func() liveDemand, _ func([]byte, []byte), _ <-chan liveCommand) {
		starts.Add(1)
		ready <- demand
		<-ctx.Done()
	}
	view, leaveMap := hub.join(source, false, run)
	defer leaveMap()
	demand := <-ready
	if d := demand(); !d.snapshot || d.play {
		t.Fatalf("a map subscription requested Play: %+v", d)
	}
	first, leaveFirst := hub.join(source, true, run)
	second, leaveSecond := hub.join(source, true, run)
	defer leaveFirst()
	defer leaveSecond()
	if hub.extendPlay(source, view) || !hub.extendPlay(source, first) {
		t.Fatal("only an existing Play holder can extend")
	}
	if !demand().play {
		t.Fatal("Play never joined the existing map feed")
	}
	leaveFirst()
	if hub.extendPlay(source, first) || !demand().play {
		t.Fatal("one Play viewer disconnected the other")
	}
	// Simulate a blocked HTTP writer / grant check without waiting for a
	// long timeout. The producer must stop renewing on its own.
	hub.mu.Lock()
	hub.feeds[source].viewers[second].playUntil = time.Now().Add(-time.Second)
	hub.mu.Unlock()
	if demand().play || hub.extendPlay(source, second) {
		t.Fatal("an expired Play lease was retained or revived")
	}
	leaveSecond()
	if demand().play || starts.Load() != 1 {
		t.Fatal("a map kept the zone awake or another feed was opened")
	}
}

func TestLivePlayBootGrants(t *testing.T) {
	var hub liveHub
	source := liveSource{liveZone: liveZone{Zone: 4}}
	ready := make(chan func() liveDemand, 1)
	var starts atomic.Int32
	run := func(ctx context.Context, _ liveSource, demand func() liveDemand, _ func([]byte, []byte), _ <-chan liveCommand) {
		starts.Add(1)
		ready <- demand
		<-ctx.Done()
	}
	view, leave := hub.join(source, false, run)
	defer leave()
	demand := <-ready
	join := func(boot string) (chan []byte, func()) {
		t.Helper()
		frames, leave, stale := hub.joinViewer(source, true, boot, run)
		if stale || frames == nil {
			t.Fatal("rejected a compatible Play grant")
		}
		t.Cleanup(leave)
		return frames, leave
	}
	_, leaveLegacy := join("")
	owner, leaveOwner := join(liveControlToken)
	same, _ := join(liveControlToken)
	if frames, leave, stale := hub.joinViewer(source, true, liveNextToken, run); !stale || frames != nil || leave != nil {
		t.Fatal("conflicting viewer joined a bound feed")
	}
	if !hub.extendPlay(source, owner) || hub.extendPlay(source, view) {
		t.Fatal("Play recheck crossed viewers")
	}
	leaveOwner()
	if d := demand(); !d.play || d.playBoot != liveControlToken || hub.extendPlay(source, owner) {
		t.Fatal("a departing viewer displaced another holder")
	}
	hub.mu.Lock()
	hub.feeds[source].viewers[same].playUntil = time.Now().Add(-time.Second)
	hub.mu.Unlock()
	if d := demand(); !d.play || d.playBoot != "" || hub.extendPlay(source, same) {
		t.Fatal("an expired holder retained its binding or disabled legacy Play")
	}
	_, leaveNew := join(liveNextToken)
	leaveLegacy()
	if d := demand(); !d.play || d.playBoot != liveNextToken {
		t.Fatal("expired grant blocked a replacement")
	}
	leaveNew()
	if d := demand(); d.play || d.playBoot != "" || starts.Load() != 1 {
		t.Fatal("retained a grant after leave or started another producer")
	}
}

func TestLivePlayBootInvalidHeader(t *testing.T) {
	a, world, _ := newLiveStartFixture(t)
	for _, values := range [][]string{
		{""}, {"bad"}, {strings.ToUpper(liveControlToken)}, {"00000000-0000-0000-0000-000000000000"},
		{liveControlToken + " "}, {liveControlToken, liveControlToken}, {liveControlToken, liveNextToken},
		{liveControlToken + ", " + liveNextToken},
	} {
		startHTTPRequest(t, a, http.MethodGet, "live-positions?action=stream&zone=4&version=0&instance=0&play=1", "", func(c echo.Context) {
			for _, value := range values {
				c.Request().Header.Add(liveBootHeader, value)
			}
		})(400, `{"status":"invalid"}`)
	}
	assertNoLiveDial(t, world)
}

func TestLivePlayBootStream(t *testing.T) {
	for _, tc := range []struct {
		name, boot, existing string
		play                 bool
	}{
		{"bound", liveControlToken, "", true},
		{"legacy", "", "", true},
		{"no play flag", liveControlToken, "", false},
		{"read only", liveControlToken, "", false},
		{"wrong origin", liveControlToken, "", false},
		{"instance", liveControlToken, "", false},
		{"matching", liveControlToken, liveControlToken, true},
		{"conflict", liveNextToken, liveControlToken, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			db.noWrite = tc.name == "read only"
			target := liveZone{Zone: 4}
			if tc.name == "instance" {
				target.Version, target.Instance = 1, 8
			}
			route := liveRoute{world: world.Addr().String()}
			zone := liveTestListener(t)
			port := zone.Addr().(*net.TCPAddr).Port
			source, _ := route.zoneSource(target, port)
			ready := make(chan func() liveDemand, 1)
			_, leave, _ := a.live.joinViewer(source, tc.existing != "", tc.existing,
				func(ctx context.Context, _ liveSource, demand func() liveDemand, _ func([]byte, []byte), _ <-chan liveCommand) {
					ready <- demand
					<-ctx.Done()
				})
			defer leave()
			demand := <-ready
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			path := fmt.Sprintf("live-positions?action=stream&zone=4&version=%d&instance=%d", target.Version, target.Instance)
			if tc.name != "no play flag" {
				path += "&play=1"
			}
			var got liveDemand
			stream := startHTTPRequest(t, a, http.MethodGet, path, "", func(c echo.Context) {
				liveStartAdmin(c)
				c.SetRequest(c.Request().WithContext(ctx))
				if tc.name == "wrong origin" {
					c.Request().Header.Set("Origin", "http://localhost:9999")
				}
				if tc.boot != "" {
					c.Request().Header.Set("X-Spire-Live-Boot", tc.boot)
				}
				// Inspect the grant at the first HTTP flush, then disconnect.
				c.Response().Before(func() {
					got = demand()
					if c.Response().Header().Get(liveBootHeader) != "" || c.Request().Header.Get(liveBootHeader) != "" {
						t.Error("retained the private boot header")
					}
					cancel()
				})
			})
			liveStartDiscovery(t, world, fmt.Sprintf(`{"data":[{"zone_id":4,"instance_id":%d,"client_port":%d}]}`, target.Instance, port))
			if tc.name == "conflict" {
				stream(409, `{"status":"stale"}`)
				if !got.play || got.playBoot != tc.existing {
					t.Fatal("stale join changed the current holder")
				}
			} else {
				stream(200, "")
				if got.play != tc.play || (tc.play && got.playBoot != tc.boot) || (!tc.play && got.playBoot != "") {
					t.Fatal("unexpected stream renewal")
				}
			}
			if d := demand(); d.play != (tc.existing != "") || d.playBoot != tc.existing {
				t.Fatal("disconnect leaked a renewal or displaced another holder")
			}
			assertNoLiveDial(t, zone)
			assertNoLiveDial(t, world)
		})
	}
}

func TestLiveRuleOn(t *testing.T) {
	for _, value := range []string{
		"", "false", "no", "off", "not enabled", "TRUE", "True", "On", "YES", " ENABLED ",
		"0", "-0", " 1", "1 ", "+1", "1.0", "1e1", "0x1", "2147483648", "-2147483649",
	} {
		if liveRuleOn(value) {
			t.Errorf("accepted %q", value)
		}
	}
	for _, value := range []string{
		"true", " true ", "yes", "y", "on", "enable", "enabled",
		"1", "01", "-1", "2", "2147483647", "-2147483648",
	} {
		if !liveRuleOn(value) {
			t.Errorf("rejected %q", value)
		}
	}
}

func TestLiveGate(t *testing.T) {
	if observe, manage, _ := liveRules(context.Background(), nil, nil, liveZone{}); observe || manage {
		t.Fatal("missing DB enabled tracking")
	}
	// All actions, including a direct stream request, must stop before
	// discovery on an unsupported install. No console or launcher is wired.
	t.Setenv("APP_ENV", "production")
	for _, action := range []string{"check", "instances", "stream"} {
		w := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "/?zone=2&version=0&instance=0&action="+action, nil)
		c := echo.New().NewContext(req, w)
		var a Controller
		if err := a.livePositions(c); err != nil || w.Body.String() != "{\"status\":\"disabled\"}\n" {
			t.Fatalf("action %s: %v %s", action, err, w.Body.String())
		}
	}
}

func TestLiveLocalContent(t *testing.T) {
	root := t.TempDir()
	log := logger.NewAppLogger()
	paths := pathmgmt.NewPathManagement(log)
	paths.SetServerPath(root)
	a := Controller{serverconfig: eqemuserverconfig.NewConfig(log, paths)}
	config := `{"server":{"database":{"host":"gamehost","port":"3306","db":"game"},"content_database":{"host":"contenthost","port":"3307","db":"content"}}}`
	if err := os.WriteFile(filepath.Join(root, "eqemu_config.json"), []byte(config), 0600); err != nil {
		t.Fatal(err)
	}
	var conn models.UserServerDatabaseConnection
	if a.localLiveWorld(conn) != "" {
		t.Fatal("default game pool cannot read the separate zone database")
	}
	conn.ServerDatabaseConnectionId = 42
	conn.ServerDatabaseConnection = models.ServerDatabaseConnection{
		ID: 42, DbHost: "gamehost", DbPort: "3306", DbName: "game",
		ContentDbHost: "contenthost", ContentDbPort: "3307", ContentDbName: "content", ContentDbUsername: "spire",
	}
	if a.localLiveWorld(conn) != "127.0.0.1:9000" {
		t.Fatal("matching named connection rejected")
	}
	conn.ServerDatabaseConnection.ContentDbName = "other"
	if a.localLiveWorld(conn) != "" {
		t.Fatal("different content database accepted")
	}
}

type liveDeadlineWriter struct {
	*httptest.ResponseRecorder
	armed, unbounded bool
}

func (w *liveDeadlineWriter) SetWriteDeadline(at time.Time) error {
	w.armed = !at.IsZero()
	return nil
}

func (w *liveDeadlineWriter) Flush() {
	w.unbounded = w.unbounded || !w.armed
	w.ResponseRecorder.Flush()
}

func TestLiveHTTPResponse(t *testing.T) {
	// An Echo error handler must not convert a known rejection to a 422.
	e := echo.New()
	var a Controller
	e.GET("/", a.livePositions)
	e.HTTPErrorHandler = func(_ error, c echo.Context) { c.Response().WriteHeader(http.StatusUnprocessableEntity) }
	for _, path := range []string{"/", "/?zone=5&version=0&instance=0&action=invalid"} {
		w := httptest.NewRecorder()
		e.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "Invalid live") {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	w := &liveDeadlineWriter{ResponseRecorder: httptest.NewRecorder()}
	res := echo.NewResponse(w, e)
	for _, data := range [][]byte{nil, []byte("frame\n")} {
		w.Flushed = false
		if err := flushLive(res, data); err != nil || !w.Flushed || w.armed || w.unbounded {
			t.Fatalf("flush err=%v flushed=%v deadline active=%v unbounded=%v", err, w.Flushed, w.armed, w.unbounded)
		}
	}
}

// Temporary tables shadow any tables with the same name, only on this connection.
func TestLiveRenewalAtCapacity(t *testing.T) {
	var hub liveHub
	var limits liveLimits
	source := liveSource{liveZone: liveZone{Zone: 4}}
	run := func(ctx context.Context, _ liveSource, _ func() liveDemand, _ func([]byte, []byte), _ <-chan liveCommand) {
		<-ctx.Done()
	}
	join := func(user uint, at time.Time) (leave, release func()) {
		t.Helper()
		release = admitLiveAt(t, &limits, at, user, "stream", true)
		t.Cleanup(release)
		_, leave = hub.join(source, false, run)
		if leave == nil {
			t.Fatal("viewer rejected at the zone limit")
		}
		t.Cleanup(leave)
		return leave, release
	}
	start := time.Unix(1, 0)
	leave, release := join(1, start)
	for i := 1; i < liveZoneViewers; i++ {
		join(uint(1+i/liveBudgets[liveStreams].account.concurrent), start)
	}
	renewal := start.Add(2 * time.Minute)
	assertFull := func() {
		t.Helper()
		admitLiveAt(t, &limits, renewal, 1, "stream", false)
		if _, extra := hub.join(source, false, run); extra != nil {
			extra()
			t.Fatal("unexpected spare zone slot")
		}
	}
	assertFull()
	w := httptest.NewRecorder()
	res := echo.NewResponse(w, echo.New())
	// Echo runs After during Write, before the flush and deferred cleanup.
	res.After(func() { join(1, renewal) })
	if err := renewLive(res, leave, release); err != nil || !w.Flushed || w.Body.String() != "{\"status\":\"renew\"}\n" {
		t.Fatal(err, w.Body.String())
	}
	leave()
	release()
	assertFull()
}

func TestLivePersistedRule(t *testing.T) {
	dsn := os.Getenv("SPIRE_LIVE_TEST_DSN")
	if dsn == "" {
		t.Skip("set SPIRE_LIVE_TEST_DSN to a scratch MariaDB database")
	}
	db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	pool.SetMaxOpenConns(1)
	checkLiveAudit(t, db)
	exec := func(sql string) {
		t.Helper()
		if err := db.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	exec("CREATE TEMPORARY TABLE zone (zoneidnumber INT, version INT, ruleset INT)")
	exec("CREATE TEMPORARY TABLE rule_sets (ruleset_id INT, name VARCHAR(32))")
	exec("CREATE TEMPORARY TABLE rule_values (ruleset_id INT, rule_name VARCHAR(64), rule_value VARCHAR(8))")
	exec("CREATE TEMPORARY TABLE variables (varname VARCHAR(32), value VARCHAR(32))")
	exec(`CREATE TEMPORARY TABLE instance_list (
		id INT PRIMARY KEY, zone INT, version INT, start_time INT UNSIGNED,
		duration INT UNSIGNED DEFAULT 3600, never_expires TINYINT DEFAULT 0)`)
	exec(`INSERT INTO instance_list (id, zone, version, start_time) VALUES
		(7,5,1,UNIX_TIMESTAMP()-60),(8,4,0,UNIX_TIMESTAMP()-60),
		(9,4,1,UNIX_TIMESTAMP()-60),(11,4,2,UNIX_TIMESTAMP()-60)`)
	exec("INSERT INTO zone VALUES (4,0,2),(4,1,1),(4,2,0)")
	exec("INSERT INTO rule_sets VALUES (1,'default'),(2,'custom')")
	exec("INSERT INTO variables VALUES ('RuleSet','custom')")

	useLocalLiveTestConfig(t)
	world, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer world.Close()
	root := t.TempDir()
	port := strconv.Itoa(world.Addr().(*net.TCPAddr).Port)
	dbTarget, err := mysqldriver.ParseDSN(dsn)
	if err != nil {
		t.Fatal(err)
	}
	host, dbPort, err := net.SplitHostPort(dbTarget.Addr)
	if err != nil {
		t.Fatal("SPIRE_LIVE_TEST_DSN must use a TCP database address")
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	var cfg eqemuserverconfig.EQEmuConfigJson
	cfg.Server.Database = &eqemuserverconfig.DatabaseConfig{Host: host, Port: dbPort, Db: dbTarget.DBName}
	cfg.Server.World.Telnet.Port = port
	config, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "eqemu_config.json"), config, 0600); err != nil {
		t.Fatal(err)
	}
	log := logger.NewAppLogger()
	paths := pathmgmt.NewPathManagement(log)
	paths.SetServerPath(root)
	a := Controller{db: database.NewResolver(database.NewConnections(nil, db, log), log, nil, nil),
		logger: log, serverconfig: eqemuserverconfig.NewConfig(log, paths)}
	check := func(version, action, want string) {
		t.Helper()
		w := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "/?zone=4&version="+version+"&instance=0&action="+action, nil)
		req.RemoteAddr, req.Host = "127.0.0.1:4052", "localhost"
		if err := a.livePositions(echo.New().NewContext(req, w)); err != nil || w.Body.String() != "{\"status\":\""+want+"\"}\n" {
			t.Fatalf("%s version %s: %v %s", action, version, err, w.Body.String())
		}
	}
	check("0", "check", "disabled")
	checkLiveAtlasHTTP(t, &a, nil, liveAtlasDisabled)
	exec("INSERT INTO rule_values VALUES (1,'Zone:EnableSpireLivePositions','true')")
	check("0", "check", "enabled")
	exec("INSERT INTO rule_values VALUES (2,'Zone:EnableSpireLivePositions','false')")
	check("1", "check", "enabled")
	check("2", "check", "disabled")
	exec("INSERT INTO rule_values VALUES (1,'Zone:EnableSpireLiveActions','true'),(2,'Zone:EnableSpireLiveActions','false')")
	if observe, manage, _ := liveRules(context.Background(), db, db, liveZone{Zone: 4, Version: 1}); !observe || !manage {
		t.Fatal("expected both default rules")
	}
	t.Run("hosted read-only still permits viewing", func(t *testing.T) {
		t.Setenv("APP_ENV", "production")
		t.Setenv("IS_HOSTED_READ_ONLY_MODE", "1")
		t.Setenv("SPIRE_LIVE_CONNECTION_ID", "7")
		if observe, manage, _ := liveRules(context.Background(), db, db, liveZone{Zone: 4, Version: 1}); !observe || manage {
			t.Fatal("hosted read-only must keep Live view-only even with a pin and both rules")
		}
	})
	if observe, manage, _ := liveRules(context.Background(), db, db, liveZone{Zone: 4}); observe || manage {
		t.Fatal("zone overrides did not disable both rules")
	}
	// The zone reads these saved overrides case-sensitively. Neither
	// discovery nor GM actions can fall through to the enabled defaults.
	exec("UPDATE rule_values SET rule_value='TRUE' WHERE ruleset_id=2")
	for _, action := range []string{"check", "instances", "stream"} {
		check("0", action, "disabled")
	}
	listener := world.(*net.TCPListener)
	listener.SetDeadline(time.Now().Add(30 * time.Millisecond))
	if conn, err := listener.Accept(); err == nil {
		conn.Close()
		t.Fatal("preflight or disabled stream contacted World")
	}

	// Follow the enabled path through the real console client, zone WebSocket
	// and streaming HTTP response. Only World and zone are simulated.
	target := liveZone{4, 1, 9}
	zonePort := serveLiveTestZone(t, target)
	e := echo.New()
	e.GET("/", a.livePositions)
	web := httptest.NewServer(e)
	defer web.Close()
	client := web.Client()
	client.Timeout = 5 * time.Second
	// World doesn't report versions. Include the base zone, two other
	// versions, a reassigned instance (7) and an expired one (12).
	// A slow run can span multiple World cache lifetimes.
	serveLiveTestWorld(t, listener, zonePort)
	checkLiveAtlasHTTP(t, &a, nil, `{"status":"enabled","zones":[{"zone":4,"version":1,"instance":9,"players":10}]}`)
	instances := func(version int, want ...uint32) {
		t.Helper()
		res, err := client.Get(fmt.Sprintf("%s/?zone=4&version=%d&instance=0&action=instances", web.URL, version))
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var list struct {
			Status    string   `json:"status"`
			Instances []uint32 `json:"instances"`
		}
		if err := json.NewDecoder(res.Body).Decode(&list); err != nil || list.Status != "ok" || !slices.Equal(list.Instances, want) {
			t.Fatalf("version %d: expected %v, got %+v (%v)", version, want, list, err)
		}
	}
	instances(1, 9)
	exec("UPDATE rule_values SET rule_value='true' WHERE ruleset_id=2 AND rule_name='Zone:EnableSpireLivePositions'")
	if observe, manage, _ := liveRules(context.Background(), db, db, liveZone{Zone: 4}); !observe || manage {
		t.Fatal("observation must not enable GM actions")
	}
	w := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "http://localhost/?zone=4&version=0&instance=0", strings.NewReader(`{"action":"heal","id":1,"name":"Scout","token":2,"kind":0}`))
	req.RemoteAddr = "127.0.0.1:1234"
	req.Header.Set("Content-Type", "application/json")
	if err := a.liveAction(e.NewContext(req, w)); err != nil || w.Body.String() != "{\"status\":\"disabled\"}\n" {
		t.Fatal("disabled action reached World", w.Body.String(), err)
	}
	instances(0, 0, 8)
	instances(2, 11)
	checkLiveAtlasHTTP(t, &a, nil, `{"status":"enabled","zones":[`+
		`{"zone":4,"version":0,"instance":0,"players":1},`+
		`{"zone":4,"version":0,"instance":8,"players":9},`+
		`{"zone":4,"version":1,"instance":9,"players":10},`+
		`{"zone":4,"version":2,"instance":11,"players":12}]}`)
	for _, id := range []int{0, 11, 12} {
		res, err := client.Get(fmt.Sprintf("%s/?zone=4&version=1&instance=%d&action=stream", web.URL, id))
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != 409 {
			t.Fatalf("wrong instance %d: expected conflict, got %s", id, res.Status)
		}
	}
	res, err := client.Get(web.URL + "/?zone=4&version=1&instance=9&action=stream")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "application/x-ndjson" ||
		res.Header.Get("X-Spire-Live-Actions") != "true" || res.Header.Get("Access-Control-Expose-Headers") != "X-Spire-Live-Actions" {
		t.Fatal(res.Status, res.Header)
	}
	decoder := json.NewDecoder(res.Body)
	for _, want := range []string{"ok", "disabled"} {
		var frame liveFrame
		if err := decoder.Decode(&frame); err != nil || frame.Status != want {
			t.Fatalf("expected %s, got %+v (%v)", want, frame, err)
		}
	}
	if err := decoder.Decode(&liveFrame{}); err != io.EOF {
		t.Fatalf("stream did not close after disable: %v", err)
	}

	// Keep the original reply even on a slow test run. The new version of
	// ID 8 cannot inherit its old population, ID 9 expired and ID 11 is
	// permanent. Recheck real SQL fields and the response together.
	a.liveWorld.mu.Lock()
	a.liveWorld.expires = time.Now().Add(time.Minute)
	a.liveWorld.mu.Unlock()
	exec("UPDATE instance_list SET version = 1, start_time = UNIX_TIMESTAMP() WHERE id = 8")
	exec("UPDATE instance_list SET duration = 1 WHERE id = 9")
	exec("UPDATE instance_list SET duration = 0, never_expires = 1 WHERE id = 11")
	checkLiveAtlasHTTP(t, &a, nil, `{"status":"enabled","zones":[`+
		`{"zone":4,"version":0,"instance":0,"players":1},`+
		`{"zone":4,"version":2,"instance":11,"players":12}]}`)
}

func serveLiveTestWorld(t *testing.T, listener *net.TCPListener, zonePort int) {
	t.Helper()
	if err := listener.SetDeadline(time.Time{}); err != nil {
		t.Fatal(err)
	}
	reply := func(conn net.Conn) {
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(3 * time.Second))
		fmt.Fprint(conn, "assuming admin\n\r> ")
		lines := bufio.NewReader(conn)
		for _, cmd := range []string{"echo off", "acceptmessages off", "api get_zone_list"} {
			line, err := lines.ReadString('\n')
			if err != nil || !strings.HasSuffix(line, cmd+"\n") {
				t.Errorf("expected %s, got %q (%v)", cmd, line, err)
				return
			}
			if cmd == "api get_zone_list" {
				var rows []string
				for _, id := range []int{0, 7, 8, 9, 11, 12} {
					rows = append(rows, fmt.Sprintf(`{"zone_id":4,"instance_id":%d,"client_port":%d,"number_players":%d}`, id, zonePort, id+1))
				}
				fmt.Fprint(conn, `{"data":[`+strings.Join(rows, ",")+`]}`+"\n\r")
			}
			fmt.Fprint(conn, "> ")
		}
	}
	done := make(chan struct{})
	t.Cleanup(func() {
		listener.Close()
		<-done
	})
	go func() {
		defer close(done)
		for {
			conn, err := listener.Accept()
			if err != nil {
				if !errors.Is(err, net.ErrClosed) {
					t.Error(err)
				}
				return
			}
			reply(conn)
		}
	}()
}

func TestLiveWorldAfterCacheExpiry(t *testing.T) {
	world := liveTestListener(t)
	serveLiveTestWorld(t, world, 7001)
	a := Controller{logger: logger.NewAppLogger()}
	for range 2 {
		list, err := a.discoverLive(context.Background(), liveRoute{world: world.Addr().String()})
		if err != nil || len(list.Data) != 6 || list.Data[0].ClientPort != 7001 {
			t.Fatal("World lookup failed", list, err)
		}
		a.liveWorld.mu.Lock()
		a.liveWorld.expires = time.Time{}
		a.liveWorld.mu.Unlock()
	}
}

func TestLiveLoopback(t *testing.T) {
	for _, host := range []string{"localhost", "", "0.0.0.0", "127.0.0.1"} {
		if got := liveAddress(host, ""); got != "127.0.0.1:9000" {
			t.Errorf("unexpected default %q for %q", got, host)
		}
	}
	if got := liveAddress("127.0.0.2", "9010"); got != "127.0.0.2:9010" {
		t.Fatal(got)
	}
	for _, host := range []string{"127.0.0.1.example.com", "10.0.0.1", "example.com", "::1"} {
		if liveAddress(host, "9000") != "" {
			t.Errorf("unexpected address allowed %q", host)
		}
	}
}

func TestLiveDiscovery(t *testing.T) {
	var list WorldZoneList
	if err := json.Unmarshal([]byte(`{"data":[
	  {"zone_id":4,"instance_id":0,"client_port":7010,"is_static_zone":true},
	  {"zone_id":4,"instance_id":12,"client_port":7011,"booting_up":true},
	  {"zone_id":5,"instance_id":13,"client_port":7012},
	  {"zone_id":4,"instance_id":65536,"client_port":7013},
	  {"zone_id":4,"instance_id":14,"client_port":70000}
	]}`), &list); err != nil {
		t.Fatal(err)
	}
	// Base-only discovery should never need the instance database.
	got, err := liveInstances(nil, list, liveZone{Zone: 4}, false)
	if err != nil || len(got) != 1 || got[0] != 7010 {
		t.Fatal(got, err)
	}
	got, err = liveInstances(nil, list, liveZone{Zone: 4, Version: 1}, false)
	if err != nil || len(got) != 0 {
		t.Fatal(got, err)
	}
	// A direct stream for the static base stays version zero even when
	// another instance is online. It doesn't need an instance_list query.
	list.Data[1].BootingUp = false
	got, err = liveInstances(nil, list, liveZone{Zone: 4}, true)
	if err != nil || len(got) != 1 || got[0] != 7010 {
		t.Fatal(got, err)
	}
	got, err = liveInstances(nil, list, liveZone{Zone: 4, Version: 1}, true)
	if err != nil || len(got) != 0 {
		t.Fatal(got, err)
	}
}

func TestLiveSharesSnapshotAndDropsSlowViewer(t *testing.T) {
	var h liveHub
	var starts atomic.Int32
	requests := make(chan bool)
	published := make(chan struct{}, 1)
	stopped := make(chan struct{}, 2)
	run := func(ctx context.Context, _ liveSource, waiting func() liveDemand, publish func([]byte, []byte), _ <-chan liveCommand) {
		starts.Add(1)
		defer func() { stopped <- struct{}{} }()
		for {
			select {
			case <-ctx.Done():
				return
			case ready := <-requests:
				var fresh []byte
				if ready && waiting().snapshot {
					fresh = []byte("reset")
				}
				publish([]byte("delta"), fresh)
				published <- struct{}{}
			}
		}
	}
	source := liveSource{liveZone: liveZone{1, 2, 3}, address: "127.0.0.1:7777"}
	first, leave := h.join(source, false, run)
	defer leave()
	send := func(ready bool) {
		t.Helper()
		timeout := time.After(time.Second)
		select {
		case requests <- ready:
		case <-timeout:
			t.Fatal("upstream did not accept frame")
		}
		// Receiving on first can precede the slow viewer's enqueue. Wait
		// for the entire publish before inspecting either queue.
		select {
		case <-published:
		case <-timeout:
			t.Fatal("upstream did not finish publishing")
		}
	}
	check := func(ch <-chan []byte, want string) {
		t.Helper()
		select {
		case data := <-ch:
			if string(data) != want {
				t.Fatalf("got %q want %q", data, want)
			}
		case <-time.After(time.Second):
			t.Fatal("timed out")
		}
	}
	send(true)
	check(first, "reset")
	next, leaveNext := h.join(source, false, run)
	defer leaveNext()
	send(false) // in flight before the join
	check(first, "delta")
	select {
	case <-next:
		t.Fatal("delta before snapshot")
	default:
	}
	send(true)
	check(first, "delta")
	check(next, "reset")
	for range liveViewerQueue {
		send(false)
		check(first, "delta")
	}
	if len(next) != liveViewerQueue {
		t.Fatal("slow viewer queue did not fill")
	}
	send(false)
	check(first, "delta")
	select {
	case data, open := <-next:
		if open {
			t.Fatalf("slow viewer retained a frame after overflow: %q", data)
		}
	default:
		t.Fatal("slow viewer was not disconnected")
	}
	if starts.Load() != 1 {
		t.Fatal("duplicate upstream")
	}
	leave()
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("orphaned upstream")
	}
}

func TestLiveRejoinWhileDroppedFeedCloses(t *testing.T) {
	var h liveHub
	source := liveSource{liveZone: liveZone{4, 0, 0}, address: "127.0.0.1:7111"}
	closing := make(chan struct{})
	release := make(chan struct{}, 1)
	retired := make(chan struct{})
	defer close(release)
	_, leave := h.join(source, false, func(ctx context.Context, _ liveSource, _ func() liveDemand, publish func([]byte, []byte), _ <-chan liveCommand) {
		// Overflow the queue, then hold the producer in socket teardown.
		for i := 0; i <= liveViewerQueue; i++ {
			publish([]byte("old"), []byte("old"))
		}
		<-ctx.Done()
		close(closing)
		<-release
		publish(nil, nil)
		close(retired)
	})
	defer leave()
	select {
	case <-closing:
	case <-time.After(time.Second):
		t.Fatal("slow viewer did not shut down producer")
	}
	frames, leaveNext := h.join(source, false, func(ctx context.Context, _ liveSource, _ func() liveDemand, publish func([]byte, []byte), _ <-chan liveCommand) {
		publish([]byte("fresh"), []byte("fresh"))
		<-ctx.Done()
	})
	defer leaveNext()
	select {
	case data := <-frames:
		if string(data) != "fresh" {
			t.Fatalf("attached to old feed: %s", data)
		}
	case <-time.After(time.Second):
		t.Fatal("replacement feed did not start")
	}
	release <- struct{}{}
	select {
	case <-retired:
	case <-time.After(time.Second):
		t.Fatal("old producer did not finish")
	}
	if got, ok := h.source(source.liveRoute, source.liveZone); !ok || got != source {
		t.Fatal("old producer removed its replacement")
	}
}

func TestLiveRejoinWhileFailedZoneCloses(t *testing.T) {
	closing := make(chan struct{})
	release := make(chan struct{})
	var connections atomic.Int32
	server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
		defer conn.Close()
		first := connections.Add(1) == 1
		var req struct{ Method string }
		if websocket.JSON.Receive(conn, &req) != nil || req.Method != "login" {
			return
		}
		websocket.Message.Send(conn, `{"method":"login","data":{"status":"Ok"}}`)
		for websocket.JSON.Receive(conn, &req) == nil && req.Method == "get_live_positions" {
			if first {
				websocket.Message.Send(conn, `{"error":"zone unavailable"}`)
				if frame, err := conn.NewFrameReader(); err == nil && frame.PayloadType() == websocket.CloseFrame {
					close(closing)
					<-release
				}
				return
			}
			websocket.Message.Send(conn, `{"method":"get_live_positions","data":{"status":"ok","full":true,"seq":1,"rows":"[]","removed":[]}}`)
		}
	}))
	defer server.Close()
	defer close(release)
	var hub liveHub
	src := liveSource{liveZone: liveZone{Zone: 4}, address: server.Listener.Addr().String()}
	old, leave := hub.join(src, false, streamLiveZone)
	defer leave()
	select {
	case <-closing:
	case <-time.After(3 * time.Second):
		t.Fatal("failed upstream did not start a graceful close")
	}
	select {
	case _, open := <-old:
		if open {
			t.Error("received a frame from the failed zone")
		}
	default:
		t.Error("failed feed still attached during socket close")
	}
	frames, leaveNext := hub.join(src, false, streamLiveZone)
	defer leaveNext()
	leave() // Cleanup from the old viewer must not affect the replacement.
	select {
	case data, open := <-frames:
		var frame liveFrame
		if !open || json.Unmarshal(data, &frame) != nil || !frame.Full || frame.Seq != 1 {
			t.Fatalf("replacement did not receive a baseline: %s (connections %d)", data, connections.Load())
		}
	case <-time.After(3 * time.Second):
		t.Fatal("replacement feed did not start")
	}
}

func serveLiveTestZone(t *testing.T, target liveZone) int {
	t.Helper()
	var calls atomic.Int32
	server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
		defer conn.Close()
		var login struct{ Method string }
		if websocket.JSON.Receive(conn, &login) != nil || login.Method != "login" {
			t.Error("missing login")
			return
		}
		websocket.Message.Send(conn, `{"method":"login","data":{"status":"Ok"}}`)
		for _, reply := range []string{
			`{"method":"get_live_positions","data":{"status":"ok","full":true,"seq":1,"rows":"[[7,1,10,20,30,45,\"Rat\",55,66,36,2,0,4,2.5,9,10,3]]","removed":[]}}`,
			`{"method":"get_live_positions","data":{"status":"disabled"}}`,
		} {
			var req struct {
				Method string
				Params struct{ Zone, Instance, Version, Since uint32 }
			}
			if websocket.JSON.Receive(conn, &req) != nil {
				t.Error("missing request")
				return
			}
			if req.Method != "get_live_positions" || req.Params.Zone != target.Zone || req.Params.Version != target.Version || req.Params.Instance != target.Instance || req.Params.Since != uint32(calls.Load()) {
				t.Errorf("unexpected request: %+v", req)
			}
			calls.Add(1)
			websocket.Message.Send(conn, reply)
		}
		var extra string
		if websocket.Message.Receive(conn, &extra) == nil {
			t.Error("requested positions after disable")
		}
	}))
	t.Cleanup(server.Close)
	return server.Listener.Addr().(*net.TCPAddr).Port
}

func TestLiveDisconnectWaitsForZoneClose(t *testing.T) {
	t.Run("acknowledged", func(t *testing.T) { checkLiveDisconnect(t, true) })
	t.Run("silent", func(t *testing.T) { checkLiveDisconnect(t, false) })
}

func checkLiveDisconnect(t *testing.T, acknowledge bool) {
	received := make(chan error, 1)
	done := make(chan struct{})
	release := make(chan struct{})
	var cancelled, stopped time.Time
	server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
		defer conn.Close()
		var req string
		if websocket.Message.Receive(conn, &req) != nil {
			t.Error("missing login")
			return
		}
		websocket.Message.Send(conn, `{"method":"login","data":{"status":"Ok"}}`)
		if websocket.Message.Receive(conn, &req) != nil {
			t.Error("missing snapshot request")
			return
		}
		websocket.Message.Send(conn, `{"method":"get_live_positions","data":{"status":"ok","full":true,"seq":1,"rows":"[]","removed":[]}}`)
		conn.SetDeadline(time.Now().Add(time.Second))
		frame, err := conn.NewFrameReader()
		if err != nil || frame.PayloadType() != websocket.CloseFrame {
			t.Errorf("expected a close frame: %v", err)
			return
		}
		io.Copy(io.Discard, frame)
		probe := func() error {
			// A successful WriteClose can just mean the kernel buffered it.
			// Require a pong before replying to prove Spire is still reading.
			conn.PayloadType = websocket.PingFrame
			if _, err := conn.Write([]byte("closing")); err != nil {
				return err
			}
			pong, err := conn.NewFrameReader()
			if err != nil {
				return err
			}
			payload, err := io.ReadAll(pong)
			if err != nil {
				return err
			}
			if pong.PayloadType() != websocket.PongFrame || string(payload) != "closing" {
				t.Errorf("unexpected close probe reply %q", payload)
			}
			return conn.WriteClose(1000)
		}
		if acknowledge {
			received <- probe()
		} else {
			received <- nil
		}
		<-release
	}))
	defer server.Close()
	defer close(release)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		defer close(done)
		streamLiveZone(ctx, liveSource{address: server.Listener.Addr().String()}, func() liveDemand { return liveDemand{snapshot: true} },
			func([]byte, []byte) { cancelled = time.Now(); cancel() }, nil)
		stopped = time.Now()
	}()
	var probeErr error
	select {
	case probeErr = <-received:
	case <-time.After(3 * time.Second):
		t.Fatal("zone did not receive close")
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for socket cleanup")
	}
	// A descheduled peer can lose the socket mid-probe once the grace
	// expires. Judge early shutdown by the client's own elapsed time.
	if elapsed := stopped.Sub(cancelled); elapsed < liveCloseGrace && (!acknowledge || probeErr != nil) {
		t.Fatalf("closed before acknowledgement after %v (probe error: %v)", elapsed, probeErr)
	}
}

func TestLiveWebsocketStopsOnRuleChange(t *testing.T) {
	target := liveZone{4, 2, 9}
	var h liveHub
	frames, leave := h.join(liveSource{liveZone: target, address: liveAddress("", strconv.Itoa(serveLiveTestZone(t, target)))}, false, streamLiveZone)
	defer leave()
	for _, want := range []string{"ok", "disabled", ""} {
		select {
		case frame, open := <-frames:
			if !open && want == "" {
				continue
			}
			var parsed liveFrame
			if json.Unmarshal(frame, &parsed) != nil || parsed.Status != want {
				t.Fatalf("unexpected frame: %s", frame)
			}
			if want == "ok" && string(parsed.Changes) != `[[7,1,10,20,30,45,"Rat",55,66,36,2,0,4,2.5,9,10,3]]` {
				t.Fatalf("rows: %s", frame)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("no frame")
		}
	}
}
