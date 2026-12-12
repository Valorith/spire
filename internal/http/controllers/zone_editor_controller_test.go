package controllers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/EQEmuTools/spire/internal/auditlog"
	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
	gocache "github.com/patrickmn/go-cache"
)

func editorServer(db *database.Resolver) *echo.Echo {
	e := echo.New()
	z := NewZoneEditorController(db, nil, nil)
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
	} {
		if rec := sendEditorRequest(e, http.MethodPatch, tc.path, []byte(tc.body)); rec.Code != 400 {
			t.Errorf("accepted %s %s", tc.path, tc.body)
		}
	}
	for _, tc := range []struct{ path, body string }{
		{"/zone_point", `{"zone":"test","target_zone_id":0}`},
		{"/spawnentry", `{"group_id":1,"expected":[],"entries":[]}`},
		{"/spawnentry", `{"group_id":1,"expected":[],"entries":[{"spawngroup_id":1,"npc_id":1,"chance":1},{"spawngroup_id":1,"npc_id":1,"chance":2}]}`},
		{"/spawnentry", `{"group_id":1,"expected":[],"entries":[{"spawngroup_id":2,"npc_id":1,"chance":100}]}`},
		{"/grid_entry", `{"action":"delete","zoneid":1,"gridid":3,"number":5}`},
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

func TestZoneEditorIntegration(t *testing.T) {
	db := zoneTestDatabase(t)
	db.Config.DisableForeignKeyConstraintWhenMigrating = true
	if err := db.Migrator().CreateTable(&models.Spawngroup{}, &models.Spawn2{}, &models.Spawnentry{}, &models.Grid{}, &models.GridEntry{}, &models.ZonePoint{}); err != nil {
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
	exec("CREATE TABLE npc_types (id INT PRIMARY KEY, name VARCHAR(64), level INT) ENGINE=InnoDB")
	exec("INSERT INTO npc_types VALUES (47,'an_orc',11),(51,'a_rat',1)")
	exec("CREATE TABLE object (id INT PRIMARY KEY, zoneid INT, xpos FLOAT, itemid INT, objectname VARCHAR(32), extra INT) ENGINE=InnoDB")
	exec("INSERT INTO object VALUES (3,36,0.25,5,NULL,28)")
	e := editorServer(database.NewResolver(database.NewConnections(nil, db, nil), nil, nil, nil))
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
	check("SELECT level FROM npc_types WHERE id=47", 12)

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

	// A failure in the last statement must undo even the generated IDs' rows.
	spawn := echo.Map{"zone": "befallen", "x": 17, "y": 8, "z": -2, "respawntime": 1200}
	create := echo.Map{"spawn": spawn, "npc_id": 47, "name": "group-a"}
	exec("CREATE TRIGGER fail_entry BEFORE INSERT ON spawnentry FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='cannot insert entry'")
	post("/spawn_2", create, 500, nil)
	check("SELECT COUNT(*) FROM spawn2", 0)
	check("SELECT COUNT(*) FROM spawngroup", 0)
	exec("DROP TRIGGER fail_entry")
	var created models.Spawn2
	post("/spawn_2", create, 200, &created)
	if created.ID <= 0 || created.SpawngroupID <= 0 {
		t.Fatal("missing generated IDs")
	}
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
	batch.Expected = batch.Entries
	batch.Entries = []models.Spawnentry{added}
	post("/spawnentry", batch, 200, nil)
	check("SELECT COUNT(*) FROM spawnentry", 1)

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
	var path struct {
		Grid   models.Grid
		Points []models.GridEntry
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
		add.Point.X = float32(i)
		post("/grid_entry", add, 200, &path)
	}
	post("/grid_entry", add, 409, nil)
	exec("INSERT INTO grid_entries(gridid,zoneid,number,x) VALUES (2,37,2,77)")
	remove := pathEdit{Action: "delete", ZoneID: 36, GridID: 2, Number: 2, Expected: path.Points}
	exec("CREATE TRIGGER fail_shift BEFORE UPDATE ON grid_entries FOR EACH ROW IF OLD.number=4 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='cannot shift'; END IF")
	post("/grid_entry", remove, 500, nil)
	check("SELECT COUNT(*) FROM grid_entries WHERE zoneid=36 AND number=x", 3)
	exec("DROP TRIGGER fail_shift")
	post("/grid_entry", remove, 200, &path)
	if len(path.Points) != 3 || path.Points[1].X != 3 || path.Points[2].Number != 3 {
		t.Fatalf("wrong renumber %+v", path.Points)
	}
	check("SELECT x FROM grid_entries WHERE zoneid=37 AND number=2", 77)
	patch("/grid_entry/2", echo.Map{"zoneid": 36, "number": 2, "x": 3}, echo.Map{"x": 9}, 200, nil)
	patch("/grid/2", echo.Map{"zoneid": 36, "type_2": 1}, echo.Map{"type_2": 0}, 200, nil)
	check("SELECT x FROM grid_entries WHERE zoneid=36 AND number=2", 9)
	check("SELECT type2 FROM grid WHERE zoneid=36 AND id=2", 0)
	exec("ALTER TABLE object ENGINE=MyISAM")
	patch("/object/3", echo.Map{"itemid": 22}, echo.Map{"itemid": 31}, 409, nil)
	check("SELECT itemid FROM object WHERE id=3", 22)
}
