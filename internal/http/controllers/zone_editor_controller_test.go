package controllers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/EQEmuTools/spire/internal/auditlog"
	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/encryption"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/permissions"
	"github.com/gertd/go-pluralize"
	"github.com/go-sql-driver/mysql"
	"github.com/labstack/echo/v4"
	gocache "github.com/patrickmn/go-cache"
	"gorm.io/gorm"
)

func editorServer(db *database.Resolver) *echo.Echo {
	e := echo.New()
	z := NewZoneEditorController(db, nil, nil)
	e.GET("/:resource/:id", z.readSceneRecord)
	e.PATCH("/:resource/:id", z.mutate)
	e.DELETE("/:resource/:id", z.mutate)
	e.POST("/:resource", z.mutate)
	return e
}

func sendEditorRequest(e *echo.Echo, method, path string, body []byte) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}

func TestZoneEditorRejectsInvalidRequests(t *testing.T) {
	e := editorServer(nil)
	for _, path := range []string{"/grid_entry/1", "/grid_entry/0?zoneid=5", "/grid_entry/1?zoneid=-1", "/npc_type/1?zoneid=5"} {
		if rec := sendEditorRequest(e, http.MethodGet, path, nil); rec.Code != 400 {
			t.Errorf("accepted invalid grid read %s", path)
		}
	}
	for _, path := range []string{"/object/1", "/zone/1", "/spawnentry/1", "/grid/1", "/npc_type/1"} {
		if rec := sendEditorRequest(e, http.MethodDelete, path, []byte(`{"expected":{"id":1}}`)); rec.Code != 400 {
			t.Errorf("accepted incomplete or unsupported delete %s", path)
		}
	}
	for _, tc := range []struct{ path, body string }{
		{"/other/1", `{"expected":{"name":"test"},"changes":{"name":"test"}}`},
		{"/object/1", `{"changes":{"itemid":22}}`},
		{"/object/1", `{"expected":{"id":1},"changes":{"id":3}}`},
		{"/object/1", `{"expected":{"xpos":1},"changes":{"xpos":1e39}}`},
		{"/object/1", `{"expected":{"charges":2},"changes":{"charges":-1}}`},
		{"/object/1", `{"expected":{"charges":2},"changes":{"charges":null}}`},
		{"/object/1", `{"expected":{"abc":2},"changes":{"abc":5}}`},
		{"/spawn_2/1", `{"expected":{"spawnentries":[]},"changes":{"spawnentries":[]}}`},
		{"/grid_entry/1", `{"expected":{"x":2},"changes":{"x":5}}`},
		{"/grid_entry/1", `{"expected":{"zoneid":5,"number":2},"changes":{"number":5}}`},
		{"/grid_entry/1", `{"expected":{"zoneid":5,"number":2,"x":1},"changes":{"x":5}}`},
		{"/grid_entry/1", `{"expected":{"zoneid":5,"number":2,"x":1},"expected_path":[{"zoneid":5,"gridid":1,"number":2,"x":1}],"changes":{"x":5}}`},
		{"/zone_point/1", `{"expected":{"target_zone_id":36},"changes":{"target_zone_id":0}}`},
	} {
		if rec := sendEditorRequest(e, http.MethodPatch, tc.path, []byte(tc.body)); rec.Code != 400 {
			t.Errorf("accepted %s %s", tc.path, tc.body)
		}
	}
	for _, tc := range []struct{ path, body string }{
		{"/zone_point", `{"zone":"test","target_zone_id":0}`},
		{"/scene_layout", `{"rows":[]}`},
		{"/scene_copy", `{"zone":"test","zone_id":1,"rows":[]}`},
		{"/scene_copy", `{"zone":"test","zone_id":1,"rows":[{"resource":"npc_type","source":{"id":12},"position":{"x":1,"y":1,"z":1,"heading":1}}]}`},
		{"/scene_copy", `{"zone":"test","zone_id":1,"rows":[{"resource":"object","source":{"id":12,"zoneid":2},"position":{"x":1,"y":1,"z":1,"heading":1}}]}`},
		{"/scene_layout", `{"rows":[{"resource":"door","id":22,"changes":{"pos_x":3}}]}`},
		{"/scene_layout", `{"rows":[{"resource":"door","id":22,"expected":{"zone":"qeynos"},"changes":{"zone":"other"}}]}`},
		{"/scene_layout", `{"rows":[{"resource":"object","id":1,"expected":{"xpos":2},"changes":{"xpos":5}},{"resource":"object","id":1,"expected":{"xpos":5},"changes":{"xpos":6}}]}`},
		{"/spawnentry", `{"group_id":1,"expected":[],"entries":[]}`},
		{"/spawnentry", `{"group_id":1,"expected":[],"entries":[{"spawngroup_id":1,"npc_id":1,"chance":1},{"spawngroup_id":1,"npc_id":1,"chance":2}]}`},
		{"/spawnentry", `{"group_id":1,"expected":[],"entries":[{"spawngroup_id":2,"npc_id":1,"chance":100}]}`},
		{"/grid_entry", `{"action":"delete","zoneid":1,"gridid":3,"number":5}`},
		{"/grid_entry", `{"action":"delete","zoneid":1,"gridid":3,"number":5,"expected":[]}`},
		{"/grid_entry", `{"action":"add","zoneid":1,"gridid":0,"expected":[]}`},
	} {
		if rec := sendEditorRequest(e, http.MethodPost, tc.path, []byte(tc.body)); rec.Code != 400 {
			t.Errorf("accepted %s %s", tc.path, tc.body)
		}
	}
}

func TestZoneEditorAuditUsesTheCommittedConnection(t *testing.T) {
	t.Setenv("DISCORD_MONITOR_URL", "")
	db := zoneTestDatabase(t)
	db.Config.DisableForeignKeyConstraintWhenMigrating = true
	if err := db.Migrator().CreateTable(&models.UserEventLog{}); err != nil {
		t.Fatal(err)
	}
	cache := gocache.New(gocache.NoExpiration, 0)
	resolver := database.NewResolver(database.NewConnections(db, nil, nil), nil, nil, cache)
	audit := auditlog.NewUserEvent(resolver, cache)
	ctx := echo.New().NewContext(httptest.NewRequest(http.MethodPost, "/", nil), httptest.NewRecorder())
	ctx.Set("user", models.User{ID: 2})
	conn := models.UserServerDatabaseConnection{UserId: 2, ServerDatabaseConnectionId: 17, ServerDatabaseConnection: models.ServerDatabaseConnection{ID: 17}}
	request.SetAuthorizedConnectionID(ctx, 17)
	cache.Set("active-connection-2", uint(18), gocache.NoExpiration)
	audit.LogBoundEvent(ctx, conn, "ZONE_EDIT", "Updated zone")
	cache.Delete("active-connection-2")
	audit.LogBoundEvent(ctx, conn, "ZONE_DUPLICATE", "Copied zone")
	var rows []models.UserEventLog
	if err := db.Find(&rows).Error; err != nil || len(rows) != 2 {
		t.Fatalf("missing audit rows %v %v", rows, err)
	}
	for _, row := range rows {
		if row.ServerDatabaseConnectionId != 17 || row.UserId != 2 {
			t.Fatalf("misdirected audit row: %+v", row)
		}
	}
}

type editorConnections struct {
	spire, content *gorm.DB
	resolver       *database.Resolver
	cache          *gocache.Cache
	user           models.User
	activate       func(uint, string) models.UserServerDatabaseConnection
}

func newEditorConnections(t *testing.T) editorConnections {
	t.Helper()
	t.Setenv("DISCORD_MONITOR_URL", "")
	spire, content := zoneTestDatabase(t), zoneTestDatabase(t)
	cfg, err := mysql.ParseDSN(os.Getenv("SPIRE_ZONE_COPY_TEST_DSN"))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Net != "tcp" {
		t.Skip("the server connection resolver uses TCP")
	}
	host, port, err := net.SplitHostPort(cfg.Addr)
	if err != nil {
		t.Fatal(err)
	}
	spire.Config.DisableForeignKeyConstraintWhenMigrating = true
	if err := spire.Migrator().CreateTable(&models.UserEventLog{}, &models.ServerDatabaseConnection{}, &models.UserServerResourcePermission{}); err != nil {
		t.Fatal(err)
	}
	for _, db := range []*gorm.DB{spire, content} {
		if err := db.Exec("CREATE TABLE zone (id INT PRIMARY KEY, safe_x FLOAT) ENGINE=InnoDB").Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Exec("INSERT INTO zone VALUES (1,10)").Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := spire.Exec("INSERT INTO spire_server_database_connections (id, created_by) VALUES (17,2),(18,2)").Error; err != nil {
		t.Fatal(err)
	}
	cache := gocache.New(gocache.NoExpiration, 0)
	crypt := &encryption.Encrypter{}
	crypt.SetEncryptionKey(strings.Repeat("42", 32))
	resolver := database.NewResolver(database.NewConnections(spire, spire, nil), nil, crypt, cache)
	user := models.User{ID: 2}
	activate := func(id uint, schema string) models.UserServerDatabaseConnection {
		conn := models.UserServerDatabaseConnection{
			ID: id, Active: 1, UserId: user.ID, ServerDatabaseConnectionId: id,
			ServerDatabaseConnection: models.ServerDatabaseConnection{
				ID: id, DbHost: host, DbPort: port, DbName: schema, DbUsername: cfg.User,
				DbPassword: crypt.Encrypt(cfg.Passwd, resolver.GetEncKey(user.ID)),
			},
		}
		cache.Set("active-connection-2", id, gocache.NoExpiration)
		cache.Set("active-user-db-connection-2", conn, gocache.NoExpiration)
		return conn
	}
	return editorConnections{spire, content, resolver, cache, user, activate}
}

func TestZoneEditorHandlerKeepsAuditWithBoundWrite(t *testing.T) {
	f := newEditorConnections(t)
	bound := f.resolver.BoundDatabase(models.Zone{}, f.user, f.activate(17, f.content.Migrator().CurrentDatabase()))
	if bound == nil {
		t.Fatal("could not bind the test connection")
	}
	pool, err := bound.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	// Switch immediately after the real UPDATE, before mutate logs its event.
	other := f.spire.Migrator().CurrentDatabase()
	if err := bound.Callback().Update().After("gorm:update").Register("test:switch", func(*gorm.DB) {
		f.activate(18, other)
	}); err != nil {
		t.Fatal(err)
	}
	service := permissions.NewService(f.resolver, f.cache, nil, pluralize.NewClient())
	z := NewZoneEditorController(f.resolver, service, auditlog.NewUserEvent(f.resolver, f.cache))
	e := echo.New()
	e.PATCH("/:resource/:id", func(c echo.Context) error {
		c.Set("user", f.user)
		request.SetAuthorizedConnectionID(c, 17)
		return z.mutate(c)
	})
	rec := sendEditorRequest(e, http.MethodPatch, "/zone/1", []byte(`{"expected":{"safe_x":10},"changes":{"safe_x":42}}`))
	if rec.Code != 200 || f.resolver.GetUserConnection(f.user).ServerDatabaseConnectionId != 18 {
		t.Fatalf("edit failed or connection did not switch: %d %s", rec.Code, rec.Body)
	}
	for db, want := range map[*gorm.DB]int{f.content: 42, f.spire: 10} {
		var x int
		if err := db.Raw("SELECT safe_x FROM zone WHERE id=1").Scan(&x).Error; err != nil || x != want {
			t.Fatalf("misdirected write: got %d, want %d, %v", x, want, err)
		}
	}
	var logs []models.UserEventLog
	if err := f.spire.Find(&logs).Error; err != nil || len(logs) != 1 || logs[0].ServerDatabaseConnectionId != 17 ||
		logs[0].UserId != f.user.ID || logs[0].EventName != "ZONE_EDIT" || !strings.Contains(logs[0].Data, "safe_x") {
		t.Fatalf("misdirected audit event: %+v, %v", logs, err)
	}
}

func TestZoneEditorRetriesOnlyConfirmedDeadlocks(t *testing.T) {
	db := zoneTestDatabase(t)
	if err := db.Exec("CREATE TABLE zone (id INT PRIMARY KEY, safe_x FLOAT) ENGINE=InnoDB").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("INSERT INTO zone VALUES (1,10)").Error; err != nil {
		t.Fatal(err)
	}
	e := editorServer(database.NewResolver(database.NewConnections(nil, db, nil), nil, nil, nil))
	var attempts int
	var failure uint16
	if err := db.Callback().Update().After("gorm:update").Register("test:reject", func(tx *gorm.DB) {
		attempts++
		tx.AddError(&mysql.MySQLError{Number: failure, Message: "test rollback"})
	}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		number        uint16
		status, calls int
	}{{1213, 409, 3}, {1062, 409, 1}, {2013, 500, 1}} {
		failure, attempts = tc.number, 0
		rec := sendEditorRequest(e, http.MethodPatch, "/zone/1", []byte(`{"expected":{"safe_x":10},"changes":{"safe_x":42}}`))
		if rec.Code != tc.status || attempts != tc.calls {
			t.Fatalf("MySQL error %d: got HTTP %d after %d attempts, wanted HTTP %d after %d", failure, rec.Code, attempts, tc.status, tc.calls)
		}
		var x int
		if err := db.Raw("SELECT safe_x FROM zone WHERE id=1").Scan(&x).Error; err != nil || x != 10 {
			t.Fatalf("unexpected change after rollback: %d, %v", x, err)
		}
	}
}

func TestZoneEditorGridIDsSkipOrphanedWaypoints(t *testing.T) {
	db := zoneTestDatabase(t)
	for _, stmt := range []string{
		"CREATE TABLE grid (id INT, zoneid INT, PRIMARY KEY(id,zoneid)) ENGINE=InnoDB",
		"CREATE TABLE grid_entries (gridid INT, zoneid INT, number INT, PRIMARY KEY(gridid,zoneid,number)) ENGINE=InnoDB",
		"INSERT INTO grid VALUES (1,36),(4,37),(1,38),(2147483647,38),(2147483646,39)",
		"INSERT INTO grid_entries VALUES (2,36,1),(2,36,2),(3,36,1),(4,37,1),(1,38,1),(2,38,1),(2147483647,39,1),(1,39,1)",
	} {
		if err := db.Exec(stmt).Error; err != nil {
			t.Fatal(err)
		}
	}
	for zoneID, want := range map[int]int{36: 4, 37: 5, 38: 3, 39: 2, 40: 1} {
		if err := db.Transaction(func(tx *gorm.DB) error {
			got, err := freeGridID(tx, zoneID)
			if err == nil && got != want {
				t.Errorf("zone %d: got grid %d, want %d", zoneID, got, want)
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestZoneEditorPointLocksAcrossCaseVariants(t *testing.T) {
	db := zoneTestDatabase(t)
	if err := db.Exec("CREATE TABLE zone (id INT PRIMARY KEY, short_name VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin, KEY(short_name)) ENGINE=InnoDB").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("INSERT INTO zone VALUES (7,'test'),(3,'Test'),(9,'test')").Error; err != nil {
		t.Fatal(err)
	}
	// Observe the actual lock statements. A deadlock retry could otherwise
	// hide an inconsistent order in a concurrent HTTP test.
	var locks [][]any
	if err := db.Callback().Row().Before("gorm:row").Register("test:record_zone_locks", func(q *gorm.DB) {
		if strings.Contains(q.Statement.SQL.String(), "FOR UPDATE") {
			locks = append(locks, append([]any(nil), q.Statement.Vars...))
		}
	}); err != nil {
		t.Fatal(err)
	}
	order := func(from, to string) [][]any {
		t.Helper()
		locks = nil
		if err := db.Transaction(func(tx *gorm.DB) error { return lockPointZones(tx, from, to) }); err != nil {
			t.Fatal(err)
		}
		return locks
	}
	forward, reverse := order("test", "Test"), order("Test", "test")
	if len(forward) != 2 || !reflect.DeepEqual(forward, reverse) {
		t.Fatalf("opposing transfers locked different zones: %v and %v", forward, reverse)
	}
}

// Hosted installations can use a separate Spire database. Revisions still
// belong to the selected content database and survive handler changes.
func TestZoneEditorSeparatePathRevisionStore(t *testing.T) {
	content, spire := zoneTestDatabase(t), zoneTestDatabase(t)
	for _, db := range []*gorm.DB{content, spire} {
		pool, err := db.DB()
		if err != nil {
			t.Fatal(err)
		}
		pool.SetMaxOpenConns(1)
	}
	if err := spire.Migrator().CreateTable(&database.SagePathRevision{}); err != nil {
		t.Fatal(err)
	}
	for _, sql := range []string{
		// The content pool is pinned to one session. Omitting the zero
		// connection_id on insert must fail even on permissive servers.
		"SET SESSION sql_mode='STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION'",
		"CREATE TABLE grid (id INT, zoneid INT, PRIMARY KEY(id,zoneid)) ENGINE=InnoDB",
		"CREATE TABLE grid_entries (gridid INT, zoneid INT, number INT, PRIMARY KEY(gridid,zoneid,number)) ENGINE=InnoDB",
		"INSERT INTO grid VALUES (1,36),(1,37)",
		"INSERT INTO grid_entries VALUES (1,36,1),(1,36,2)",
	} {
		if err := content.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	server := func() *echo.Echo {
		return editorServer(database.NewResolver(database.NewConnections(spire, content, nil), nil, nil, nil))
	}
	read := func() pathEdit {
		t.Helper()
		rec := sendEditorRequest(server(), http.MethodGet, "/grid_entry/1?zoneid=36", nil)
		var path struct {
			Revision string
			Points   []models.GridEntry
		}
		if rec.Code != 200 || rec.Header().Get("Cache-Control") != "no-store" ||
			json.Unmarshal(rec.Body.Bytes(), &path) != nil || path.Revision == "" {
			t.Fatalf("invalid path response: %d %s", rec.Code, rec.Body.String())
		}
		return pathEdit{Action: "delete", ZoneID: 36, GridID: 1, Number: 1, Expected: path.Points, Revision: path.Revision}
	}
	before := read()
	if content.Migrator().HasTable(&database.SagePathRevision{}) {
		t.Fatal("a grid read created a table in the content database")
	}
	data, err := json.Marshal(before)
	if err != nil {
		t.Fatal(err)
	}
	remove := func(want int) {
		t.Helper()
		rec := sendEditorRequest(server(), http.MethodPost, "/grid_entry", data)
		if rec.Code != want {
			t.Fatalf("delete got %d, wanted %d: %s", rec.Code, want, rec.Body.String())
		}
		if want == 500 {
			var problem struct{ Code, Error string }
			if json.Unmarshal(rec.Body.Bytes(), &problem) != nil || problem.Code != "path_revision_unavailable" ||
				!strings.Contains(problem.Error, "spire_sage_path_revisions") || strings.Contains(problem.Error, "1644") {
				t.Fatalf("unexpected storage error: %s", rec.Body)
			}
		}
	}
	if err := database.PreparePathRevisions(content); err != nil {
		t.Fatal(err)
	}
	if err := content.Exec("CREATE TRIGGER fail_revision BEFORE INSERT ON spire_sage_path_revisions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='revision unavailable'").Error; err != nil {
		t.Fatal(err)
	}
	remove(500)
	if current := read(); current.Revision != before.Revision || len(current.Expected) != 2 {
		t.Fatal("failed revision write did not abort renumbering")
	}
	if err := content.Exec("DROP TRIGGER fail_revision").Error; err != nil {
		t.Fatal(err)
	}
	remove(200)
	current := read()
	if current.Revision == before.Revision || len(current.Expected) != 1 || current.Expected[0].Number != 1 {
		t.Fatal("new handler did not load the committed path and revision")
	}
	remove(409)
	var stored int64
	if err := spire.Model(&database.SagePathRevision{}).Count(&stored).Error; err != nil || stored != 0 {
		t.Fatalf("content revisions were written to a separate Spire database: %d, %v", stored, err)
	}
	for _, scope := range []struct {
		db         *gorm.DB
		zone, grid int
	}{{spire, 36, 1}, {content, 37, 1}, {content, 36, 2}} {
		var revision string
		err := scope.db.Transaction(func(tx *gorm.DB) error {
			var err error
			revision, err = database.CurrentPathRevision(tx, scope.zone, scope.grid)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		if revision == current.Revision || revision == before.Revision {
			t.Fatalf("path revision escaped its scope: %s", revision)
		}
	}
}

func TestZoneEditorSceneCopy(t *testing.T) {
	db := zoneTestDatabase(t)
	db.Config.DisableForeignKeyConstraintWhenMigrating = true
	if err := db.Migrator().CreateTable(&models.Door{}, &models.GroundSpawn{}, &models.ZonePoint{}, &models.Trap{}, &models.Object{}); err != nil {
		t.Fatal(err)
	}
	for _, sql := range []string{
		"CREATE TABLE zone (id INT PRIMARY KEY, zoneidnumber INT, short_name VARCHAR(32), version INT) ENGINE=InnoDB",
		"INSERT INTO zone VALUES (1,36,'befallen',0)",
		"INSERT INTO doors (id,zone,version,doorid,triggerdoor,name) VALUES (11,'befallen',0,8,7,'LEFT'),(12,'befallen',-1,7,8,'RIGHT')",
		"INSERT INTO ground_spawns (id, zoneid, min_x,max_x,min_y,max_y,item) VALUES (15,36,1,7,-2,6,77)",
		"INSERT INTO zone_points (id,zone,version,number,target_zone_id) VALUES (16,'befallen',0,1,4)",
		"INSERT INTO traps (id,zone,version,chance) VALUES (19,'befallen',0,100)",
		"INSERT INTO object (id,zoneid,version) VALUES (20,36,0)",
	} {
		if err := db.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	e := editorServer(database.NewResolver(database.NewConnections(db, db, nil), nil, nil, nil))
	var rows []echo.Map
	for i, kind := range []string{"door", "door", "ground_spawn", "zone_point", "trap", "object"} {
		row := editorTable(kind)
		if err := db.Take(row, []int{11, 12, 15, 16, 19, 20}[i]).Error; err != nil {
			t.Fatal(err)
		}
		rows = append(rows, echo.Map{"resource": kind, "source": row, "position": echo.Map{"x": 100 + i, "y": 200, "z": 10, "heading": 300}})
	}
	save := func(input []echo.Map, status int) {
		t.Helper()
		data, err := json.Marshal(echo.Map{"zone": "befallen", "zone_id": 36, "version": 0, "rows": input})
		if err != nil {
			t.Fatal(err)
		}
		if rec := sendEditorRequest(e, http.MethodPost, "/scene_copy", data); rec.Code != status {
			t.Fatalf("got %d wanted %d %s", rec.Code, status, rec.Body.String())
		}
	}
	check := func(sql string, want int) {
		t.Helper()
		var got int
		if err := db.Raw(sql).Scan(&got).Error; err != nil || got != want {
			t.Fatalf("%s: %d want %d %v", sql, got, want, err)
		}
	}
	save(rows[:1], 409)
	obj := rows[len(rows)-1]["source"].(*models.Object)
	obj.Itemid = 99
	save(rows, 409)
	check("SELECT COUNT(*) FROM doors", 2)
	check("SELECT COUNT(*) FROM ground_spawns", 1)
	obj.Itemid = 0
	save(rows, 200)
	check("SELECT COUNT(*) FROM doors a INNER JOIN doors b ON a.triggerdoor=b.doorid AND b.triggerdoor=a.doorid WHERE a.version=0 AND b.version=0 AND a.id>12 AND b.id>12", 2)
	check("SELECT COUNT(*) FROM ground_spawns WHERE min_x=99 AND max_x=105 AND min_y=196 AND max_y=204 AND item=77", 1)
	check("SELECT COUNT(*) FROM zone_points WHERE number<>1 AND target_zone_id=4", 1)
	check("SELECT COUNT(*) FROM traps WHERE x=104 AND chance=100", 1)
}

func TestZoneEditorIntegration(t *testing.T) {
	db := zoneTestDatabase(t)
	db.Config.DisableForeignKeyConstraintWhenMigrating = true
	if err := db.Migrator().CreateTable(&models.Spawngroup{}, &models.Spawn2{}, &models.Spawnentry{}, &models.Grid{}, &models.GridEntry{}, &models.ZonePoint{}, &database.SagePathRevision{}); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string) {
		t.Helper()
		if err := db.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	check := func(sql string, n int) {
		t.Helper()
		var got int
		if err := db.Raw(sql).Scan(&got).Error; err != nil || got != n {
			t.Fatalf("%s got %d, want %d, %v", sql, got, n, err)
		}
	}
	exec("ALTER TABLE grid MODIFY id INT NOT NULL, DROP PRIMARY KEY, ADD PRIMARY KEY (id,zoneid)")
	exec("ALTER TABLE grid_entries ADD PRIMARY KEY(gridid,zoneid,number)")
	exec("ALTER TABLE spawnentry ADD PRIMARY KEY(spawngroupID,npcID), ADD custom INT DEFAULT 19")
	exec("CREATE TABLE zone (id INT PRIMARY KEY, zoneidnumber INT, short_name VARCHAR(32)) ENGINE=InnoDB")
	exec("INSERT INTO zone VALUES (1,36,'befallen')")
	exec("ALTER TABLE zone ADD version INT DEFAULT 0, ADD safe_x FLOAT DEFAULT 0, ADD safe_y FLOAT DEFAULT 0, ADD shard_at_player_count INT DEFAULT 5")
	exec("CREATE TABLE doors (id INT PRIMARY KEY, zone VARCHAR(32), version INT, doorid INT, name VARCHAR(32), opentype INT, pos_x FLOAT) ENGINE=InnoDB")
	exec("INSERT INTO doors VALUES (1,'befallen',-1,7,'DOOR1',50,7.5)")
	exec(`CREATE TABLE npc_types (
		id INT PRIMARY KEY, name VARCHAR(64), level INT, size FLOAT NOT NULL DEFAULT 6,
		luclin_hairstyle INT UNSIGNED NOT NULL DEFAULT 1, luclin_haircolor INT UNSIGNED NOT NULL DEFAULT 1,
		luclin_beard INT UNSIGNED NOT NULL DEFAULT 0, luclin_beardcolor INT UNSIGNED NOT NULL DEFAULT 1
	) ENGINE=InnoDB`)
	exec("INSERT INTO npc_types (id, name, level) VALUES (47,'an_orc',11),(51,'a_rat',1)")
	exec("CREATE TABLE object (id INT PRIMARY KEY, zoneid INT, xpos FLOAT, itemid INT, objectname VARCHAR(32), extra INT) ENGINE=InnoDB")
	exec("INSERT INTO object VALUES (3,36,0.25,5,NULL,28)")
	e := editorServer(database.NewResolver(database.NewConnections(db, db, nil), nil, nil, nil))
	send := func(method, path string, body any, status int, result any) {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		rec := sendEditorRequest(e, method, path, data)
		if rec.Code != status {
			t.Fatalf("%s %s: %d, wanted %d: %s", method, path, rec.Code, status, rec.Body.String())
		}
		if result != nil {
			if err := json.Unmarshal(rec.Body.Bytes(), result); err != nil {
				t.Fatal(err)
			}
		}
	}
	patch := func(path string, expected, changes echo.Map, status int, result any) {
		t.Helper()
		send(http.MethodPatch, path, echo.Map{"expected": expected, "changes": changes}, status, result)
	}
	post := func(path string, body any, status int, result any) {
		t.Helper()
		send(http.MethodPost, path, body, status, result)
	}
	// Simulate two editors. The second may save unrelated fields, but not a
	// stale version of a field changed by the first, even on a nullable column.
	positions := []echo.Map{
		{"resource": "object", "id": 3, "expected": echo.Map{"xpos": 1}, "changes": echo.Map{"xpos": 2}},
		{"resource": "door", "id": 1, "expected": echo.Map{"pos_x": 7.5}, "changes": echo.Map{"pos_x": 15}},
	}
	post("/scene_layout", echo.Map{"rows": positions}, 409, nil)
	check("SELECT COUNT(*) FROM doors WHERE pos_x=7.5", 1)
	positions[0]["expected"] = echo.Map{"xpos": 0.25}
	var layoutResult []echo.Map
	post("/scene_layout", echo.Map{"rows": positions}, 200, &layoutResult)
	if len(layoutResult) != 2 || layoutResult[0]["xpos"] != float64(2) || layoutResult[1]["pos_x"] != float64(15) {
		t.Fatalf("bad layout response: %v", layoutResult)
	}
	exec("UPDATE doors SET pos_x=7.5 WHERE id=1")
	exec("UPDATE object SET xpos=0.25 WHERE id=3")
	patch("/zone/1", echo.Map{"version": 0, "safe_y": 0}, echo.Map{"safe_y": 185}, 200, nil)
	patch("/zone/1", echo.Map{"version": 0, "safe_x": 0, "shard_at_player_count": 5}, echo.Map{"safe_x": -19.25, "shard_at_player_count": nil}, 200, nil)
	check("SELECT COUNT(*) FROM zone WHERE safe_x=-19.25 AND safe_y=185 AND shard_at_player_count IS NULL", 1)
	patch("/door/1", echo.Map{"version": -1, "name": "DOOR1", "opentype": 50, "pos_x": 7.5}, echo.Map{"pos_x": 147}, 200, nil)
	patch("/door/1", echo.Map{"version": -1, "name": "DOOR1", "opentype": 50, "pos_x": 7.5}, echo.Map{"pos_x": 75}, 409, nil)
	check("SELECT pos_x FROM doors WHERE id=1", 147)
	var door models.Door
	if err := db.Take(&door, 1).Error; err != nil {
		t.Fatal(err)
	}
	exec("UPDATE doors SET opentype=0 WHERE id=1")
	send(http.MethodDelete, "/door/1", echo.Map{"expected": door}, 409, nil)
	check("SELECT COUNT(*) FROM doors WHERE id=1", 1)
	door.Opentype = 0
	send(http.MethodDelete, "/door/1", echo.Map{"expected": door}, 200, nil)
	send(http.MethodDelete, "/door/1", echo.Map{"expected": door}, 409, nil)
	check("SELECT COUNT(*) FROM doors WHERE id=1", 0)
	patch("/object/3", echo.Map{"zoneid": 36, "itemid": 5}, echo.Map{"itemid": 22}, 200, nil)
	var object models.Object
	patch("/object/3", echo.Map{"xpos": 0.25, "objectname": nil}, echo.Map{"xpos": 0, "objectname": "BOX"}, 200, &object)
	if object.Itemid != 22 || object.Xpos != 0 || object.Objectname.String != "BOX" {
		t.Fatalf("lost update: %+v", object)
	}
	patch("/object/3", echo.Map{"itemid": 5}, echo.Map{"itemid": 37}, 409, nil)
	patch("/object/3", echo.Map{"objectname": nil}, echo.Map{"objectname": "STALE"}, 409, nil)
	patch("/object/3", echo.Map{"itemid": 22}, echo.Map{"itemid": 22}, 200, nil)
	check("SELECT extra FROM object WHERE id=3 AND itemid=22", 28)
	patch("/object/4", echo.Map{"itemid": 5}, echo.Map{"itemid": 6}, 409, nil)
	patch("/npc_type/47", echo.Map{"level": 11}, echo.Map{"level": 12}, 200, nil)
	appearance := echo.Map{"luclin_hairstyle": 1, "luclin_haircolor": 1, "luclin_beard": 0, "luclin_beardcolor": 1}
	patch("/npc_type/47", appearance, echo.Map{
		"luclin_hairstyle": 0, "luclin_haircolor": 4, "luclin_beard": 2, "luclin_beardcolor": 255,
	}, 200, nil)
	patch("/npc_type/47", appearance, echo.Map{"luclin_beard": 3}, 409, nil)
	check(`SELECT COUNT(*) FROM npc_types WHERE id=47 AND level=12 AND luclin_hairstyle=0
		AND luclin_haircolor=4 AND luclin_beard=2 AND luclin_beardcolor=255`, 1)

	// The same number in two private versions is valid. A shared version
	// conflicts with both, including on an update to an existing point.
	point := echo.Map{"zone": "befallen", "version": 0, "number": 1, "target_zone_id": 36}
	post("/zone_point", point, 200, nil)
	post("/zone_point", point, 409, nil)
	point["version"] = 2
	post("/zone_point", point, 200, nil)
	point["version"] = -1
	post("/zone_point", point, 409, nil)
	patch("/zone_point/1", echo.Map{"version": 0}, echo.Map{"version": -1}, 409, nil)
	check("SELECT COUNT(*) FROM zone_points", 2)
	point["number"] = 2
	data, _ := json.Marshal(point)
	codes := make(chan int, 2)
	for i := 0; i < 2; i++ {
		go func() { codes <- sendEditorRequest(e, http.MethodPost, "/zone_point", data).Code }()
	}
	first, second := <-codes, <-codes
	if (first != 200 || second != 409) && (second != 200 || first != 409) {
		t.Fatalf("competing point inserts: %d %d", first, second)
	}
	patch("/zone_point/1", echo.Map{"target_zone_id": 36}, echo.Map{"target_zone_id": 0}, 400, nil)
	check("SELECT target_zone_id FROM zone_points WHERE id=1", 36)
	exec("UPDATE zone_points SET target_zone_id=0 WHERE id=1")
	patch("/zone_point/1", echo.Map{"x": 0}, echo.Map{"x": 5}, 200, nil)
	patch("/zone_point/1", echo.Map{"target_zone_id": 0}, echo.Map{"target_zone_id": 36}, 200, nil)
	// Renumbering and creation compete for the same number. Either serial
	// order is valid, but neither transaction should be a deadlock victim.
	renumber := []byte(`{"expected":{"number":1},"changes":{"number":3}}`)
	replace := []byte(`{"zone":"befallen","version":0,"number":1,"target_zone_id":36}`)
	moved := make(chan int, 1)
	go func() { moved <- sendEditorRequest(e, http.MethodPatch, "/zone_point/1", renumber).Code }()
	posted := sendEditorRequest(e, http.MethodPost, "/zone_point", replace).Code
	if code := <-moved; code != 200 || (posted != 200 && posted != 409) {
		t.Fatalf("competing point update and insert: %d %d", code, posted)
	}
	check("SELECT number FROM zone_points WHERE id=1", 3)
	exec("INSERT INTO zone(id,zoneidnumber,short_name) VALUES (2,37,'other')")
	exec("INSERT INTO zone_points(id,zone,number,version,target_zone_id) VALUES (50,'other',9,0,36)")
	go func() {
		moved <- sendEditorRequest(e, http.MethodPatch, "/zone_point/1", []byte(`{"expected":{"zone":"befallen"},"changes":{"zone":"other"}}`)).Code
	}()
	patch("/zone_point/50", echo.Map{"zone": "other"}, echo.Map{"zone": "befallen"}, 200, nil)
	if code := <-moved; code != 200 {
		t.Fatalf("opposing zone transfer: %d", code)
	}
	patch("/zone_point/1", echo.Map{"zone": "befallen", "number": 3}, echo.Map{"number": 8}, 409, nil)
	check("SELECT COUNT(*) FROM zone_points WHERE zone='other' AND number=3", 1)
	check("SELECT COUNT(*) FROM zone_points WHERE zone='befallen' AND number=9", 1)
	// An explicit move can repair a dangling zone name. The destination
	// and number must still be valid and the locked point must match.
	exec("INSERT INTO zone_points(id,zone,number,version,target_zone_id) VALUES (51,'gone',77,0,36)")
	patch("/zone_point/51", echo.Map{"zone": "gone"}, echo.Map{"zone": "missing"}, 409, nil)
	patch("/zone_point/51", echo.Map{"number": 77}, echo.Map{"number": 78}, 409, nil)
	patch("/zone_point/51", echo.Map{"zone": "gone", "number": 77}, echo.Map{"zone": "befallen", "number": 9}, 409, nil)
	patch("/zone_point/51", echo.Map{"zone": "gone"}, echo.Map{"zone": "befallen"}, 200, nil)
	patch("/zone_point/51", echo.Map{"zone": "gone"}, echo.Map{"zone": "other"}, 409, nil)
	check("SELECT COUNT(*) FROM zone_points WHERE id=51 AND zone='befallen' AND number=77", 1)

	spawn := echo.Map{"zone": "befallen", "x": 17, "y": 8, "z": -2, "respawntime": 1200}
	create := echo.Map{"spawn": spawn, "npc_id": 47, "name": "group-a"}
	// A zone may disappear between opening the editor and placing an NPC.
	exec("DELETE FROM zone WHERE id=1")
	post("/spawn_2", create, 409, nil)
	exec("INSERT INTO zone(id,zoneidnumber,short_name,version) VALUES (3,36,'befallen',2)")
	post("/spawn_2", create, 409, nil)
	check("SELECT COUNT(*) FROM spawngroup", 0)
	check("SELECT COUNT(*) FROM spawn2", 0)
	check("SELECT COUNT(*) FROM spawnentry", 0)
	exec("DELETE FROM zone WHERE id=3")
	exec("INSERT INTO zone(id,zoneidnumber,short_name) VALUES (1,36,'befallen')")
	// A failure in the last statement must undo even the generated IDs' rows.
	exec("CREATE TRIGGER fail_entry BEFORE INSERT ON spawnentry FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='cannot insert entry'")
	post("/spawn_2", create, 500, nil)
	template := echo.Map{"spawn": spawn, "npc_id": 47, "name": "watch", "template_name": "an_orc", "npc_name": "  Orc   Lookout  "}
	post("/spawn_template", template, 409, nil)
	exec("ALTER TABLE npc_types MODIFY id INT NOT NULL AUTO_INCREMENT, ADD custom INT DEFAULT 42")
	exec("UPDATE npc_types SET custom=111 WHERE id=47")
	post("/spawn_template", template, 500, nil)
	check("SELECT COUNT(*) FROM npc_types", 2)
	check("SELECT COUNT(*) FROM spawn2", 0)
	check("SELECT COUNT(*) FROM spawngroup", 0)
	exec("DROP TRIGGER fail_entry")
	t.Run("new NPC and spawn from template", func(t *testing.T) {
		template["npc_size"] = 0
		post("/spawn_template", template, 400, nil)
		template["npc_size"] = 7.5
		post("/spawn_2", template, 400, nil)
		template["npc_name"] = "   "
		post("/spawn_template", template, 400, nil)
		template["npc_name"] = "  Orc   Lookout  "
		template["template_name"] = "a_rat"
		post("/spawn_template", template, 409, nil)
		check("SELECT COUNT(*) FROM npc_types", 2)
		template["template_name"] = "an_orc"
		var placed models.Spawn2
		post("/spawn_template", template, 200, &placed)
		if len(placed.Spawnentries) != 1 || placed.Spawnentries[0].NpcType == nil {
			t.Fatal("missing NPC on newly created spawn")
		}
		entry := placed.Spawnentries[0]
		created := entry.NpcType
		if created.ID <= 51 || created.ID != entry.NpcID || entry.SpawngroupID != placed.SpawngroupID ||
			entry.Chance != 100 || created.Level != 12 || created.Name != "Orc_Lookout" || created.Size != 7.5 {
			t.Fatalf("unexpected template result: %#v", entry)
		}
		check("SELECT COUNT(*) FROM npc_types WHERE name='Orc_Lookout' AND custom=111", 1)
		check("SELECT COUNT(*) FROM npc_types WHERE id=47 AND name='an_orc' AND size=6", 1)
		exec(fmt.Sprintf("DELETE FROM spawnentry WHERE spawngroupID=%d", placed.SpawngroupID))
		exec(fmt.Sprintf("DELETE FROM spawn2 WHERE id=%d", placed.ID))
		exec(fmt.Sprintf("DELETE FROM spawngroup WHERE id=%d", placed.SpawngroupID))
		exec(fmt.Sprintf("DELETE FROM npc_types WHERE id=%d", created.ID))
	})
	var created models.Spawn2
	post("/spawn_2", create, 200, &created)
	if created.ID <= 0 || created.SpawngroupID <= 0 {
		t.Fatal("missing generated IDs")
	}
	t.Run("restore deleted placement without replacing a reused ID", func(t *testing.T) {
		var receipt struct{ Restore string }
		send(http.MethodDelete, "/spawn_2/"+strconv.Itoa(created.ID), echo.Map{"expected": created}, 200, &receipt)
		check("SELECT COUNT(*) FROM spawn2", 0)
		restore := echo.Map{"token": receipt.Restore}
		exec(fmt.Sprintf("INSERT INTO spawn2(id, x) VALUES (%d,99)", created.ID))
		post("/spawn_restore", restore, 409, nil)
		check("SELECT x FROM spawn2", 99)
		exec(fmt.Sprintf("DELETE FROM spawn2 WHERE id=%d", created.ID))
		var restored models.Spawn2
		post("/spawn_restore", restore, 200, &restored)
		if restored.ID != created.ID || restored.SpawngroupID != created.SpawngroupID ||
			restored.X != created.X || len(restored.Spawnentries) != 1 || restored.Spawnentries[0].NpcType == nil {
			t.Fatalf("incorrect restored spawn: %+v", restored)
		}
		post("/spawn_restore", restore, 409, nil)
	})
	var entries []models.Spawnentry
	if err := db.Find(&entries).Error; err != nil || len(entries) != 1 || entries[0].NpcID != 47 {
		t.Fatalf("creation: %+v %v", entries, err)
	}
	changed := entries[0]
	changed.Chance = 40
	added := entries[0]
	added.NpcID, added.Chance = 51, 60
	batch := spawnEntryEdit{GroupID: created.SpawngroupID, Expected: entries, Entries: []models.Spawnentry{changed, added}}
	exec("CREATE TRIGGER fail_entry BEFORE INSERT ON spawnentry FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='cannot insert entry'")
	post("/spawnentry", batch, 500, nil)
	check("SELECT chance FROM spawnentry WHERE npcID=47", 100)
	exec("DROP TRIGGER fail_entry")
	post("/spawnentry", batch, 200, nil)
	post("/spawnentry", batch, 409, nil)
	check("SELECT chance FROM spawnentry WHERE npcID=47 AND custom=19", 40)
	check("SELECT chance FROM spawnentry WHERE npcID=51", 60)
	t.Run("duplicate or link spawn group", func(t *testing.T) {
		snapshot := created
		snapshot.Spawnentries = batch.Entries
		copyRequest := echo.Map{"mode": "link", "source": snapshot, "position": echo.Map{"x": 23, "y": 10, "z": -2, "heading": 96}}
		var linked, independent models.Spawn2
		post("/spawn_copy", copyRequest, 200, &linked)
		if linked.SpawngroupID != created.SpawngroupID || linked.X != 23 || linked.ID == created.ID || linked.Heading != 96 {
			t.Fatal("invalid linked spawn")
		}
		copyRequest["mode"], copyRequest["name"] = "copy", "group-b"
		second := linked
		second.Spawnentries = batch.Entries
		group := echo.Map{"zone": "befallen", "zone_id": 36, "rows": []echo.Map{
			{"resource": "spawn_2", "source": snapshot, "position": copyRequest["position"], "name": "new-group"},
			{"resource": "spawn_2", "source": second, "position": copyRequest["position"], "name": "new-sibling"},
		}}
		var copies []models.Spawn2
		post("/scene_copy", group, 200, &copies)
		if len(copies) != 2 || copies[0].SpawngroupID != copies[1].SpawngroupID || copies[0].SpawngroupID == created.SpawngroupID ||
			len(copies[0].Spawnentries) != 2 || copies[1].Spawnentries[0].SpawngroupID != copies[1].SpawngroupID {
			t.Fatalf("copied spawns no longer grouped: %+v", copies)
		}
		exec(fmt.Sprintf("DELETE FROM spawn2 WHERE spawngroupID=%d", copies[0].SpawngroupID))
		exec(fmt.Sprintf("DELETE FROM spawnentry WHERE spawngroupID=%d", copies[0].SpawngroupID))
		exec(fmt.Sprintf("DELETE FROM spawngroup WHERE id=%d", copies[0].SpawngroupID))
		exec("CREATE TRIGGER block_copy BEFORE INSERT ON spawn2 FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='failed'")
		post("/spawn_copy", copyRequest, 500, nil)
		check("SELECT COUNT(*) FROM spawngroup", 1)
		check("SELECT COUNT(*) FROM spawnentry", 2)
		exec("DROP TRIGGER block_copy")
		post("/spawn_copy", copyRequest, 200, &independent)
		if independent.SpawngroupID == linked.SpawngroupID || independent.Respawntime != 1200 || len(independent.Spawnentries) != 2 ||
			independent.Spawnentries[0].Chance != 40 || independent.Spawnentries[1].Chance != 60 {
			t.Fatal("invalid independent spawn")
		}
		snapshot.Spawnentries = entries
		copyRequest["source"] = snapshot
		post("/spawn_copy", copyRequest, 409, nil)
		exec(fmt.Sprintf("DELETE FROM spawn2 WHERE id IN (%d, %d)", linked.ID, independent.ID))
		exec(fmt.Sprintf("DELETE FROM spawnentry WHERE spawngroupID=%d", independent.SpawngroupID))
		exec(fmt.Sprintf("DELETE FROM spawngroup WHERE id=%d", independent.SpawngroupID))
	})
	batch.Expected = batch.Entries
	batch.Entries = []models.Spawnentry{added}
	post("/spawnentry", batch, 200, nil)
	check("SELECT COUNT(*) FROM spawnentry", 1)

	// Independent groups can select the same NPCs in reverse order.
	exec("INSERT INTO spawngroup(id,name) VALUES (70,'left'),(80,'right')")
	addMembers := func(group int, a, b int) []byte {
		body, err := json.Marshal(spawnEntryEdit{GroupID: group, Expected: []models.Spawnentry{}, Entries: []models.Spawnentry{
			{SpawngroupID: group, NpcID: a, Chance: 40}, {SpawngroupID: group, NpcID: b, Chance: 60},
		}})
		if err != nil {
			t.Fatal(err)
		}
		return body
	}
	left, right := addMembers(70, 47, 51), addMembers(80, 51, 47)
	go func() { codes <- sendEditorRequest(e, http.MethodPost, "/spawnentry", left).Code }()
	go func() { codes <- sendEditorRequest(e, http.MethodPost, "/spawnentry", right).Code }()
	if l, r := <-codes, <-codes; l != 200 || r != 200 {
		t.Fatalf("opposing NPC selections: %d %d", l, r)
	}
	check("SELECT chance FROM spawnentry WHERE spawngroupID=70 AND npcID=47", 40)
	check("SELECT chance FROM spawnentry WHERE spawngroupID=80 AND npcID=47", 60)
	// Even disjoint selections can contend on the same empty index range.
	exec("INSERT INTO spawngroup(id,name) VALUES (90,'low'),(100,'high')")
	exec("INSERT INTO npc_types (id, name, level) VALUES (61,'a_wolf',10),(65,'a_bat',8)")
	low, high := addMembers(90, 47, 51), addMembers(100, 61, 65)
	go func() { codes <- sendEditorRequest(e, http.MethodPost, "/spawnentry", low).Code }()
	go func() { codes <- sendEditorRequest(e, http.MethodPost, "/spawnentry", high).Code }()
	if l, r := <-codes, <-codes; l != 200 || r != 200 {
		t.Fatalf("disjoint NPC selections: %d %d", l, r)
	}
	check("SELECT COUNT(*) FROM spawnentry WHERE spawngroupID IN (90,100)", 4)

	exec("INSERT INTO grid(id,zoneid,type,type2) VALUES (1,36,0,0),(2147483647,37,0,1)")
	route := "/spawn_2/" + strconv.Itoa(created.ID)
	patch(route, echo.Map{"pathgrid": 0}, echo.Map{"pathgrid": 2147483647}, 409, nil)
	patch(route, echo.Map{"pathgrid": 0}, echo.Map{"pathgrid": 1}, 200, nil)
	patch(route, echo.Map{"pathgrid": 1}, echo.Map{"pathgrid": 0}, 200, nil)
	add := pathEdit{Action: "add", SpawnID: created.ID, ZoneID: 36, Expected: []models.GridEntry{}, Point: &models.GridEntry{X: 17, Y: 8, Z: -2, Heading: -1}}
	exec("CREATE TRIGGER fail_link BEFORE UPDATE ON spawn2 FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='cannot link grid'")
	post("/grid_entry", add, 500, nil)
	check("SELECT COUNT(*) FROM grid", 2)
	check("SELECT COUNT(*) FROM grid_entries", 0)
	exec("DROP TRIGGER fail_link")
	exec("INSERT INTO grid(id,zoneid,type,type2) VALUES (2147483647,36,0,1)")
	// Local installations can share one SQL pool for metadata and content.
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	pool.SetMaxOpenConns(1)
	type gridSnapshot struct {
		Grid     models.Grid
		Points   []models.GridEntry
		Revision string
	}
	var path gridSnapshot
	readPath := func(id int) gridSnapshot {
		t.Helper()
		var current gridSnapshot
		send(http.MethodGet, "/grid_entry/"+strconv.Itoa(id)+"?zoneid=36", nil, 200, &current)
		if current.Grid.Zoneid != 36 || current.Grid.ID != id || current.Revision == "" {
			t.Fatalf("missing grid scope or revision: %+v", current)
		}
		return current
	}
	var missingGrid echo.Map
	send(http.MethodGet, "/grid_entry/1?zoneid=37", nil, 404, &missingGrid)
	if missingGrid["code"] != "grid_not_found" {
		t.Fatalf("missing grid response: %+v", missingGrid)
	}
	post("/grid_entry", add, 200, &path)
	if path.Grid.ID != 2 || len(path.Points) != 1 || path.Points[0].Number != 1 {
		t.Fatalf("unexpected new grid %+v", path)
	}
	check("SELECT pathgrid FROM spawn2", 2)
	post("/grid_entry", add, 409, nil)
	add.GridID = 2
	for i := 2; i <= 4; i++ {
		add.Expected = path.Points
		add.Revision = path.Revision
		add.Point.X = float32(i)
		post("/grid_entry", add, 200, &path)
		if path.Revision == add.Revision || path.Revision != readPath(2).Revision {
			t.Fatal("an append must return a fresh stored revision")
		}
	}
	post("/grid_entry", add, 409, nil)
	exec("INSERT INTO grid_entries(gridid,zoneid,number,x) VALUES (2,37,2,77)")
	// Make #2 and #3 indistinguishable to an X-only field guard.
	exec("UPDATE grid_entries SET x=3,y=99 WHERE zoneid=36 AND number=2")
	path.Points[1].X, path.Points[1].Y = 3, 99
	snapshot := append([]models.GridEntry(nil), path.Points...)
	remove := pathEdit{Action: "delete", ZoneID: 36, GridID: 2, Number: 2, Expected: snapshot, Revision: path.Revision}
	exec("CREATE TRIGGER fail_shift BEFORE UPDATE ON grid_entries FOR EACH ROW IF OLD.number=4 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='cannot shift'; END IF")
	post("/grid_entry", remove, 500, nil)
	check("SELECT COUNT(*) FROM grid_entries WHERE zoneid=36 AND number=x", 2)
	check("SELECT y FROM grid_entries WHERE zoneid=36 AND number=2", 99)
	if readPath(2).Revision != remove.Revision {
		t.Fatal("failed renumbering changed the path revision")
	}
	exec("DROP TRIGGER fail_shift")
	post("/grid_entry", remove, 200, &path)
	if len(path.Points) != 3 || path.Points[1].X != 3 || path.Points[2].Number != 3 {
		t.Fatalf("wrong renumber %+v", path.Points)
	}
	check("SELECT x FROM grid_entries WHERE zoneid=37 AND number=2", 77)
	editX := func(points []models.GridEntry, revision string, status int) {
		t.Helper()
		send(http.MethodPatch, "/grid_entry/2", echo.Map{
			"expected":      echo.Map{"zoneid": 36, "number": 2, "x": 3},
			"expected_path": points, "revision": revision, "changes": echo.Map{"x": 9},
		}, status, nil)
	}
	editX(snapshot, remove.Revision, 409)
	check("SELECT x FROM grid_entries WHERE zoneid=36 AND number=2", 3)
	// A subsequent append can restore the old length and number sequence.
	add.Expected, add.Point.X, add.Revision = path.Points, 25, path.Revision
	post("/grid_entry", add, 200, &path)
	editX(snapshot, remove.Revision, 409)
	editX(snapshot, path.Revision, 409)
	exec("UPDATE grid_entries SET pause=31 WHERE zoneid=36 AND number=2")
	editX(path.Points, path.Revision, 200)
	if readPath(2).Revision != path.Revision {
		t.Fatal("a field edit invalidated a structural revision")
	}
	check("SELECT pause FROM grid_entries WHERE zoneid=36 AND number=2", 31)
	// A two-point path can regain the exact same second waypoint after
	// deleting the first one. The new first row still has the old X.
	exec("INSERT INTO grid(id,zoneid,type,type2) VALUES (8,36,0,1)")
	exec("INSERT INTO grid_entries(gridid,zoneid,number,x,y) VALUES (8,36,1,5,10),(8,36,2,5,20)")
	patch(route, echo.Map{"pathgrid": 2}, echo.Map{"pathgrid": 8}, 200, nil)
	before := readPath(8)
	post("/grid_entry", pathEdit{Action: "delete", ZoneID: 36, GridID: 8, Number: 1, Expected: before.Points, Revision: before.Revision}, 200, &path)
	post("/grid_entry", pathEdit{Action: "add", ZoneID: 36, GridID: 8, SpawnID: created.ID, Expected: path.Points, Point: &before.Points[1], Revision: path.Revision}, 200, &path)
	if len(path.Points) != 2 || path.Points[1] != before.Points[1] || path.Points[0].Y != 20 || path.Revision == before.Revision {
		t.Fatalf("unexpected reconstructed path: %+v", path.Points)
	}
	move := func(snapshot gridSnapshot, status int) {
		t.Helper()
		send(http.MethodPatch, "/grid_entry/8", echo.Map{
			"expected": echo.Map{"zoneid": 36, "number": 1, "x": 5}, "expected_path": snapshot.Points,
			"revision": snapshot.Revision, "changes": echo.Map{"x": 9},
		}, status, nil)
	}
	move(before, 409)
	check("SELECT COUNT(*) FROM grid_entries WHERE gridid=8 AND zoneid=36 AND x=5 AND y=20", 2)
	// Repeat with two identical points, so no column or row count can
	// distinguish the new path from the previous one.
	same := readPath(8)
	stale := pathEdit{Action: "delete", ZoneID: 36, GridID: 8, Number: 1, Expected: same.Points, Revision: same.Revision}
	post("/grid_entry", stale, 200, &path)
	post("/grid_entry", pathEdit{Action: "add", ZoneID: 36, GridID: 8, SpawnID: created.ID, Expected: path.Points, Point: &same.Points[1], Revision: path.Revision}, 200, &path)
	if path.Points[0] != same.Points[0] || path.Points[1] != same.Points[1] {
		t.Fatal("test requires an identical path after delete and append")
	}
	post("/grid_entry", stale, 409, nil)
	move(same, 409)
	move(readPath(8), 200)
	check("SELECT x FROM grid_entries WHERE gridid=8 AND zoneid=36 AND number=1", 9)
	original := readPath(8)
	draw := pathEdit{Action: "draw", SpawnID: created.ID, ZoneID: 36, GridID: 8, Expected: original.Points, Revision: original.Revision}
	firstPoint, last := original.Points[0], original.Points[1]
	firstPoint.Pause = 12
	draw.Drawing = []drawWaypoint{
		{Source: &firstPoint.Number, Point: &firstPoint},
		{Point: &models.GridEntry{X: 33, Y: 6, Heading: -1}},
		{Source: &last.Number, Point: &last},
	}
	post("/grid_entry", draw, 200, &path)
	if len(path.Points) != 3 || path.Points[0].Pause != 12 || path.Points[1].X != 33 || path.Points[2].Y != last.Y || path.Points[2].Number != 3 {
		t.Fatalf("draw did not preserve the route: %+v", path)
	}
	post("/grid_entry", draw, 409, nil)
	draw.Expected = path.Points
	draw.Revision = path.Revision
	draw.Drawing = []drawWaypoint{{Source: &path.Points[2].Number, Point: &last}, {Source: &firstPoint.Number, Point: &firstPoint}}
	post("/grid_entry", draw, 400, nil)
	draw.Drawing = draw.Drawing[:1]
	post("/grid_entry", draw, 200, &path)
	if len(path.Points) != 1 || path.Points[0].Number != 1 || path.Points[0].Y != last.Y {
		t.Fatalf("expected one retained waypoint: %+v", path)
	}
	patch("/grid/2", echo.Map{"zoneid": 36, "type_2": 1}, echo.Map{"type_2": 0}, 200, nil)
	check("SELECT x FROM grid_entries WHERE gridid=2 AND zoneid=36 AND number=2", 9)
	check("SELECT type2 FROM grid WHERE zoneid=36 AND id=2", 0)
	exec("ALTER TABLE object ENGINE=MyISAM")
	patch("/object/3", echo.Map{"itemid": 22}, echo.Map{"itemid": 31}, 409, nil)
	check("SELECT itemid FROM object WHERE id=3", 22)
}
