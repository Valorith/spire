package eqemuserver

import (
	"encoding/json"
	"fmt"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/eqemuserverconfig"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/logger"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/pathmgmt"
	"github.com/labstack/echo/v4"
	"github.com/patrickmn/go-cache"
	"gorm.io/gorm"
)

// Exercise the HTTP handler and real connection checks without requiring a
// database service. TestLivePersistedRule also exercises the SQL on MariaDB.
type liveAtlasFixture struct {
	controller *Controller
	world      *net.TCPListener
	cache      *cache.Cache
	rules      []liveAtlasRule
	zones      []liveAtlasZone
	instances  []liveAtlasInstance
	grants     []liveGrant
	admin      bool
	queries    []string
}

func useLocalLiveTestConfig(t *testing.T) {
	t.Helper()
	t.Setenv("APP_ENV", "local")
	for _, k := range []string{"SPIRE_LIVE_CONNECTION_ID", "SPIRE_LIVE_WORLD_PORT", "SPIRE_LIVE_SOCKS5_PORT"} {
		t.Setenv(k, "")
		if err := os.Unsetenv(k); err != nil {
			t.Fatal(err)
		}
	}
}

func newLiveAtlasFixture(t *testing.T) *liveAtlasFixture {
	t.Helper()
	useLocalLiveTestConfig(t)
	f := &liveAtlasFixture{world: liveTestListener(t), cache: cache.New(cache.NoExpiration, 0)}
	db := liveTestPool(t, "qa@tcp(localhost:3306)/game").Session(&gorm.Session{DryRun: true})
	err := db.Callback().Query().After("gorm:query").Register("test:atlas", func(tx *gorm.DB) {
		f.queries = append(f.queries, tx.Statement.Table)
		switch dest := tx.Statement.Dest.(type) {
		case *[]liveAtlasRule:
			if !slices.Equal(tx.Statement.Vars, []any{liveRule}) {
				t.Fatalf("unexpected atlas rule query %s %v", tx.Statement.SQL.String(), tx.Statement.Vars)
			}
			*dest = f.rules
		case *[]liveAtlasZone:
			*dest = f.zones
		case *[]liveAtlasInstance:
			*dest = f.instances
		case *int64:
			if f.admin {
				*dest = 1
			}
			tx.RowsAffected = 1
		case *[]liveGrant:
			*dest = f.grants
		default:
			t.Fatalf("unexpected query %s", tx.Statement.SQL.String())
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	cfg := fmt.Sprintf(`{"server":{"database":{"host":"localhost","port":"3306","db":"game"},"world":{"telnet":{"port":"%d"}}}}`, f.world.Addr().(*net.TCPAddr).Port)
	if err := os.WriteFile(filepath.Join(root, "eqemu_config.json"), []byte(cfg), 0600); err != nil {
		t.Fatal(err)
	}
	log := logger.NewAppLogger()
	paths := pathmgmt.NewPathManagement(log)
	paths.SetServerPath(root)
	f.controller = &Controller{
		db:           database.NewResolver(database.NewConnections(db, db, log), log, nil, f.cache),
		logger:       log,
		serverconfig: eqemuserverconfig.NewConfig(log, paths),
	}
	return f
}

func (f *liveAtlasFixture) setInstances(keys ...liveZone) {
	f.instances = nil
	now := time.Now().Unix()
	for _, key := range keys {
		f.instances = append(f.instances, liveAtlasInstance{
			Key: key, StartTime: uint32(now - 60), Duration: 3600, CheckedAt: now,
		})
	}
}

func (f *liveAtlasFixture) cacheWorld(t *testing.T, started time.Time, reply string) {
	t.Helper()
	d := &f.controller.liveWorld
	d.route, d.expires = liveRoute{world: f.world.Addr().String()}, time.Now().Add(time.Minute)
	d.snapshot = liveWorldSnapshot{started: started}
	if err := json.Unmarshal([]byte(reply), &d.snapshot.WorldZoneList); err != nil {
		t.Fatal(err)
	}
}

func (f *liveAtlasFixture) check(t *testing.T, setup func(echo.Context), want string, queries ...string) {
	t.Helper()
	f.queries = nil
	checkLiveAtlasHTTP(t, f.controller, setup, want)
	if !slices.Equal(f.queries, queries) {
		t.Fatalf("queries %v, want %v", f.queries, queries)
	}
}

func checkLiveAtlasHTTP(t *testing.T, a *Controller, setup func(echo.Context), want string) {
	t.Helper()
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodGet, "http://localhost/api/v1/eqemuserver/live-positions?action=atlas", nil)
	r.RemoteAddr = "127.0.0.1:4052"
	c := echo.New().NewContext(r, w)
	if setup != nil {
		setup(c)
	}
	if err := a.livePositions(c); err != nil || w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != want {
		t.Fatalf("got %d %s (%v), want %s", w.Code, w.Body.String(), err, want)
	}
	if w.Header().Get("Cache-Control") != "no-store, no-transform" || w.Header().Get("X-Spire-Live-Actions") != "" {
		t.Fatalf("unexpected response headers %v", w.Header())
	}
}

const liveAtlasDisabled = `{"status":"disabled"}`

func TestLiveAtlasDisabled(t *testing.T) {
	f := newLiveAtlasFixture(t)
	f.zones = []liveAtlasZone{{4, 0, 1}}
	f.check(t, nil, liveAtlasDisabled, "rule_sets")
	f.rules = []liveAtlasRule{
		{RulesetID: 1, IsDefault: true, RuleName: liveRule, RuleValue: "false"},
		{RulesetID: 2, IsActive: true, RuleName: liveRule, RuleValue: "TRUE"},
	}
	f.check(t, nil, liveAtlasDisabled, "rule_sets")
	f.rules[1].RuleValue = "true" // Enabled, but no zone uses this set.
	f.check(t, nil, liveAtlasDisabled, "rule_sets", "zone")
	f.zones = []liveAtlasZone{{4, 0, 1}, {4, 0, 2}}
	f.check(t, nil, liveAtlasDisabled, "rule_sets", "zone")
	assertNoLiveDial(t, f.world)
}

func TestLiveAtlasWorldDiscovery(t *testing.T) {
	f := newLiveAtlasFixture(t)
	f.rules = []liveAtlasRule{{RulesetID: 1, IsDefault: true, RuleName: liveRule, RuleValue: "true"}}
	f.zones = []liveAtlasZone{{4, 0, 1}, {4, 1, 1}}
	f.setInstances(liveZone{4, 1, 9})
	// A hosted reply for the same World address through a different tunnel
	// cannot satisfy a local request, even while the entry is fresh.
	f.cacheWorld(t, time.Now(), `{"data":[{"zone_id":4,"client_port":7001,"number_players":99}]}`)
	f.controller.liveWorld.route.tunnel = liveTestListener(t).Addr().String()
	serveLiveTestWorld(t, f.world, 7001)
	f.check(t, nil, `{"status":"enabled","zones":[`+
		`{"zone":4,"version":0,"instance":0,"players":1},`+
		`{"zone":4,"version":1,"instance":9,"players":10}]}`, "rule_sets", "zone", "instance_list")
	if len(f.controller.live.feeds) != 0 {
		t.Fatal("atlas started a zone stream")
	}
}

func TestLiveAtlasCountsAndOverrides(t *testing.T) {
	f := newLiveAtlasFixture(t)
	f.rules = []liveAtlasRule{
		{RulesetID: 1, IsDefault: true, RuleName: liveRule, RuleValue: "true"},
		{RulesetID: 2, IsActive: true, RuleName: liveRule, RuleValue: "false"},
		{RulesetID: 3}, // Explicit selection with no override inherits the default.
	}
	f.zones = []liveAtlasZone{{4, 0, 2}, {4, 1, 1}, {4, 2, 0}, {5, 0, 3}, {6, 1, 1}}
	f.setInstances(liveZone{4, 1, 9}, liveZone{4, 2, 11}, liveZone{4, 0, 8}, liveZone{5, 0, 7}, liveZone{4, 1, 6})
	// Instance 7 is reassigned, instance 12 is missing, and zone 6 has no base version.
	const reply = `{"data":[
		{"zone_id":5,"client_port":7005,"number_players":2,"ip":"private","client_address":"private","zone_name":"private"},
		{"zone_id":6,"client_port":7006,"number_players":3},
		{"zone_id":4,"client_port":7000,"number_players":8},
		{"zone_id":4,"client_port":7009,"instance_id":9,"number_players":4},
		{"zone_id":4,"client_port":7011,"instance_id":11,"number_players":5},
		{"zone_id":4,"client_port":7008,"instance_id":8,"number_players":6},
		{"zone_id":4,"client_port":7007,"instance_id":7,"number_players":7},
		{"zone_id":4,"client_port":7012,"instance_id":12,"number_players":9},
		{"zone_id":4,"client_port":7016,"instance_id":6,"number_players":1},
		{"zone_id":99,"client_port":7050,"number_players":10}
	]}`
	f.cacheWorld(t, time.Now(), reply)
	f.check(t, nil, `{"status":"enabled","zones":[`+
		`{"zone":4,"version":1,"instance":6,"players":1},`+
		`{"zone":4,"version":1,"instance":9,"players":4},`+
		`{"zone":5,"version":0,"instance":0,"players":2}]}`, "rule_sets", "zone", "instance_list")
	// The same World snapshot must be filtered again on every request.
	f.rules[0].RuleValue, f.rules[1].RuleValue = "false", "on"
	f.check(t, nil, `{"status":"enabled","zones":[`+
		`{"zone":4,"version":0,"instance":0,"players":8},`+
		`{"zone":4,"version":0,"instance":8,"players":6},`+
		`{"zone":4,"version":2,"instance":11,"players":5}]}`, "rule_sets", "zone", "instance_list")
	f.zones = []liveAtlasZone{{4, 2, 0}}
	f.instances = nil // The database no longer lists instance 11.
	f.check(t, nil, `{"status":"enabled","zones":[]}`, "rule_sets", "zone", "instance_list")
	f.rules[1].RuleValue = "false"
	f.check(t, nil, liveAtlasDisabled, "rule_sets")
	assertNoLiveDial(t, f.world)
}

func TestLiveAtlasRecycledInstance(t *testing.T) {
	f := newLiveAtlasFixture(t)
	f.rules = []liveAtlasRule{
		{RulesetID: 1, IsDefault: true, RuleName: liveRule, RuleValue: "false"},
		{RulesetID: 2, RuleName: liveRule, RuleValue: "true"},
	}
	f.zones = []liveAtlasZone{{4, 0, 1}, {4, 1, 2}}
	f.setInstances(liveZone{4, 0, 7}, liveZone{4, 1, 9})
	// A slow World request captured version zero before ID 7 was reused
	// in the same zone. Version one is the only enabled version.
	started := time.Now().Add(-4 * time.Second)
	f.cacheWorld(t, started, `{"data":[
		{"zone_id":4,"instance_id":7,"client_port":7007,"number_players":27},
		{"zone_id":4,"instance_id":9,"client_port":7009,"number_players":3}
	]}`)
	const stable = `{"status":"enabled","zones":[{"zone":4,"version":1,"instance":9,"players":3}]}`
	f.check(t, nil, stable, "rule_sets", "zone", "instance_list")
	replacement := &f.instances[0]
	replacement.Key.Version = 1
	for _, offset := range []uint32{0, 1, 4} {
		replacement.StartTime = uint32(started.Unix()) + offset
		f.check(t, nil, stable, "rule_sets", "zone", "instance_list")
	}
	// A later discovery may expose the replacement's own population.
	replacement.StartTime = uint32(started.Unix()) + 1
	f.cacheWorld(t, time.Now(), `{"data":[
		{"zone_id":4,"instance_id":7,"client_port":7017,"number_players":2}
	]}`)
	f.check(t, nil, `{"status":"enabled","zones":[{"zone":4,"version":1,"instance":7,"players":2}]}`,
		"rule_sets", "zone", "instance_list")
	replacement.Duration = 1 // Expired, but the row still exists.
	f.check(t, nil, `{"status":"enabled","zones":[]}`, "rule_sets", "zone", "instance_list")
	assertNoLiveDial(t, f.world)
}

func TestLiveAtlasInstanceLifetime(t *testing.T) {
	const at = 1800000000
	now := time.Unix(at, 0)
	started := now.Add(-2 * time.Second)
	for _, tc := range []struct {
		name            string
		start, duration uint32
		permanent       uint8
		checkedAt       int64
		want            bool
	}{
		{"alive", at - 3, 4, 0, at, true},
		{"same second", at - 2, 10, 0, at, false},
		{"reused", at - 1, 10, 0, at, false},
		{"expired", at - 8, 8, 0, at, false},
		{"never expires", at - 8, 0, 1, at, true},
		{"new permanent instance", at, 0, 1, at, false},
		{"invalid permanent flag", at - 8, 20, 2, at, false},
		{"missing start", 0, 0, 1, at, false},
		{"missing database time", at - 8, 20, 0, 0, false},
		{"database behind Spire", at - 5, 20, 0, at - 3, false},
		{"Spire behind database", at - 2, 20, 0, at + 3, false},
		{"expired on database", at - 8, 10, 0, at + 2, false},
		{"widened expiration", at - 8, math.MaxUint32, 0, at, true},
	} {
		i := liveAtlasInstance{StartTime: tc.start, Duration: tc.duration, NeverExpires: tc.permanent, CheckedAt: tc.checkedAt}
		if got := i.current(started, now); got != tc.want {
			t.Errorf("%s: current = %v, want %v", tc.name, got, tc.want)
		}
	}
	i := liveAtlasInstance{StartTime: at - 10, NeverExpires: 1, CheckedAt: at}
	if i.current(time.Time{}, now) || i.current(now.Add(time.Second), now) {
		t.Fatal("accepted an undated or future World reply")
	}
}

func TestLiveAtlasSkipsInvalidRows(t *testing.T) {
	var list WorldZoneList
	if err := json.Unmarshal([]byte(`{"data":[
		{"zone_id":4,"client_port":7001,"instance_id":6,"number_players":0},
		{"zone_id":4,"client_port":7001,"instance_id":7,"number_players":-1},
		{"zone_id":4,"client_port":7001,"instance_id":8,"number_players":65536},
		{"zone_id":4,"client_port":7001,"instance_id":1,"booting_up":true,"number_players":1},
		{"zone_id":4,"client_port":7001,"instance_id":-1,"number_players":1},
		{"zone_id":4,"client_port":7001,"instance_id":65536,"number_players":1},
		{"zone_id":4,"client_port":0,"instance_id":2,"number_players":1},
		{"zone_id":4,"client_port":65536,"instance_id":3,"number_players":1},
		{"zone_id":0,"client_port":7001,"instance_id":4,"number_players":1},
		{"zone_id":-1,"client_port":7001,"instance_id":5,"number_players":1},
		{"zone_id":4,"client_port":7001,"number_players":3},
		{"zone_id":4,"client_port":7002,"number_players":0},
		{"zone_id":5,"client_port":7003,"number_players":2},
		{"zone_id":5,"client_port":7004,"number_players":3},
		{"zone_id":6,"client_port":7005,"number_players":0},
		{"zone_id":6,"client_port":7006,"number_players":3}
	]}`), &list); err != nil {
		t.Fatal(err)
	}
	enabled := map[liveZone]bool{{Zone: 4}: true, {Zone: 5}: true, {Zone: 6}: true}
	// No valid nonzero instance means no instance_list query.
	counts, err := liveAtlasCounts(nil, liveWorldSnapshot{WorldZoneList: list, started: time.Now()}, enabled)
	if err != nil || counts == nil || len(counts) != 0 {
		t.Fatal(counts, err)
	}
}

func TestLiveAtlasAuthorization(t *testing.T) {
	f := newLiveAtlasFixture(t)
	f.rules = []liveAtlasRule{{RulesetID: 1, IsDefault: true, RuleName: liveRule, RuleValue: "yes"}}
	f.zones = []liveAtlasZone{{4, 0, 1}}
	f.check(t, func(c echo.Context) { c.Request().Header.Set("Origin", "https://example.org") }, liveAtlasDisabled)
	f.check(t, func(c echo.Context) { c.Request().URL.RawQuery += "&jwt=invalid" }, liveAtlasDisabled)
	const key = "active-user-db-connection-2"
	f.cache.SetDefault(key, models.UserServerDatabaseConnection{})
	signedIn := func(c echo.Context) {
		c.Set("user", models.User{ID: 2, IsAdmin: true})
		request.SetAuthorizedConnectionID(c, 0)
	}
	f.admin = true
	f.check(t, func(c echo.Context) {
		signedIn(c)
		c.Request().Header.Set("Sec-Fetch-Site", "cross-site")
	}, liveAtlasDisabled)
	f.cacheWorld(t, time.Now(), `{"data":[{"zone_id":4,"client_port":7001,"number_players":2}]}`)
	f.check(t, signedIn, `{"status":"enabled","zones":[{"zone":4,"version":0,"instance":0,"players":2}]}`, "spire_users", "rule_sets", "zone")
	f.admin = false // Revoke the cached administrator's access.
	f.check(t, signedIn, liveAtlasDisabled, "spire_users")

	t.Setenv("APP_ENV", "production")
	t.Setenv("JWT_SECRET_KEY", "test-session-key")
	t.Setenv("SPIRE_LIVE_CONNECTION_ID", "7")
	t.Setenv("SPIRE_LIVE_WORLD_PORT", fmt.Sprint(f.world.Addr().(*net.TCPAddr).Port))
	f.cache.SetDefault(key, models.UserServerDatabaseConnection{
		ID: 99, UserId: 2, ServerDatabaseConnectionId: 7, Active: 1,
		ServerDatabaseConnection: models.ServerDatabaseConnection{ID: 7, DbHost: "localhost", DbPort: "3306", DbName: "game"},
	})
	hosted := func(c echo.Context) {
		signedIn(c)
		request.SetAuthorizedConnectionID(c, 7)
	}
	f.check(t, nil, liveAtlasDisabled)
	f.check(t, signedIn, liveAtlasDisabled) // middleware authorized another connection
	// Even an administrator on a named connection needs both read grants.
	// Reject before opening game pools or touching the warm World cache.
	view := liveGrant{ResourceName: liveReadGrant, CanRead: 1}
	act := liveGrant{ResourceName: liveWriteGrant, CanWrite: 1}
	for _, grants := range [][]liveGrant{
		{act}, {view}, {view, act}, {{ResourceName: liveZoneListGrant, CanRead: 1}},
		{view, {ResourceName: liveZoneListGrant, CanWrite: 1}},
	} {
		f.grants = grants
		f.check(t, hosted, liveAtlasDisabled, "spire_users")
	}
	t.Setenv("SPIRE_LIVE_CONNECTION_ID", "8")
	f.check(t, hosted, liveAtlasDisabled)
	assertNoLiveDial(t, f.world)
}
