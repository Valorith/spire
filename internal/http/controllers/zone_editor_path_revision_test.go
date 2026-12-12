package controllers

import (
	"encoding/json"
	"net/http"
	"reflect"
	"testing"

	"github.com/EQEmuTools/spire/internal/auditlog"
	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/http/crudcontrollers"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/permissions"
	"github.com/gertd/go-pluralize"
	"github.com/labstack/echo/v4"
	gocache "github.com/patrickmn/go-cache"
	"gorm.io/gorm"
)

type waypointSnapshot struct {
	Revision string
	Points   []models.GridEntry
}

func seedEditorPath(t *testing.T, content, spire *gorm.DB) {
	t.Helper()
	if err := spire.Migrator().CreateTable(&database.SagePathRevision{}); err != nil {
		t.Fatal(err)
	}
	for _, sql := range []string{
		"CREATE TABLE grid (id INT, zoneid INT, PRIMARY KEY(id,zoneid)) ENGINE=InnoDB",
		"CREATE TABLE grid_entries (gridid INT, zoneid INT, number INT, x FLOAT, y FLOAT, z FLOAT, heading FLOAT, pause INT, centerpoint TINYINT, PRIMARY KEY(gridid,zoneid,number)) ENGINE=InnoDB",
		"INSERT INTO grid VALUES (1,36),(1,37),(2,36)",
		"INSERT INTO grid_entries VALUES (1,36,1,5,10,0,-1,3,0),(1,37,1,5,10,0,-1,3,0),(2,36,1,5,10,0,-1,3,0)",
	} {
		if err := content.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
}

func pathRequest(t *testing.T, e *echo.Echo, method, path string, body any, want int) []byte {
	t.Helper()
	input, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	rec := sendEditorRequest(e, method, path, input)
	if rec.Code != want {
		t.Fatalf("%s %s: got %d, want %d: %s", method, path, rec.Code, want, rec.Body)
	}
	return rec.Body.Bytes()
}

func getSnapshot(t *testing.T, e *echo.Echo, path string) waypointSnapshot {
	t.Helper()
	var current waypointSnapshot
	body := pathRequest(t, e, http.MethodGet, path, nil, 200)
	if err := json.Unmarshal(body, &current); err != nil || current.Revision == "" || current.Points == nil {
		t.Fatalf("invalid path snapshot: %s, %v", body, err)
	}
	return current
}

func (s waypointSnapshot) move() echo.Map {
	return echo.Map{"expected": echo.Map{"zoneid": 36, "number": 1, "x": 5}, "expected_path": s.Points, "revision": s.Revision, "changes": echo.Map{"x": 9}}
}

func TestZoneEditorPathAliases(t *testing.T) {
	f := newEditorConnections(t)
	seedEditorPath(t, f.content, f.spire)
	for _, sql := range []string{
		"ALTER TABLE zone ADD zoneidnumber INT DEFAULT 36, ADD short_name VARCHAR(32) DEFAULT 'befallen'",
		"CREATE TABLE spawn2 (id INT PRIMARY KEY, zone VARCHAR(32), pathgrid INT) ENGINE=InnoDB",
		"INSERT INTO spawn2 VALUES (1,'befallen',1)",
	} {
		if err := f.content.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	service := permissions.NewService(f.resolver, f.cache, nil, pluralize.NewClient())
	z := NewZoneEditorController(f.resolver, service, auditlog.NewUserEvent(f.resolver, f.cache))
	schema := f.content.Migrator().CurrentDatabase()
	server := func(id uint) *echo.Echo {
		e := echo.New()
		e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
			return func(c echo.Context) error {
				f.activate(id, schema)
				c.Set("user", f.user)
				request.SetAuthorizedConnectionID(c, id)
				return next(c)
			}
		})
		e.GET("/:resource/:id", z.readPath)
		e.PATCH("/:resource/:id", z.mutate)
		e.POST("/:resource", z.mutate)
		return e
	}
	for _, id := range []uint{17, 18} {
		db := f.resolver.BoundDatabase(models.GridEntry{}, f.user, f.activate(id, schema))
		if db == nil {
			t.Fatal("cannot open content alias")
		}
		pool, err := db.DB()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = pool.Close() })
	}
	a, b := server(17), server(18)
	const path = "/grid_entry/1?zoneid=36"
	before := getSnapshot(t, b, path)
	current := getSnapshot(t, a, path)
	removed := pathRequest(t, a, http.MethodPost, "/grid_entry", pathEdit{
		Action: "delete", ZoneID: 36, GridID: 1, Number: 1, Expected: current.Points, Revision: current.Revision,
	}, 200)
	empty := getSnapshot(t, a, path)
	var deleted waypointSnapshot
	if err := json.Unmarshal(removed, &deleted); err != nil || deleted.Points == nil || len(deleted.Points) != 0 || !reflect.DeepEqual(deleted, empty) {
		t.Fatalf("delete and reopen must return the same empty array and revision: %s, %+v, %v", removed, empty, err)
	}
	pathRequest(t, a, http.MethodPost, "/grid_entry", pathEdit{
		Action: "add", ZoneID: 36, GridID: 1, SpawnID: 1, Point: &current.Points[0], Expected: empty.Points, Revision: empty.Revision,
	}, 200)
	after := getSnapshot(t, b, path)
	if !reflect.DeepEqual(after.Points, before.Points) {
		t.Fatal("expected identical replacement")
	}
	pathRequest(t, b, http.MethodPatch, "/grid_entry/1", before.move(), 409)
	if before.Revision != current.Revision || after.Revision == before.Revision || after.Revision != getSnapshot(t, a, path).Revision {
		t.Fatal("connections to the same content path disagreed on its revision")
	}
	// A matching database identity must not confer another connection's grants.
	pathRequest(t, server(19), http.MethodGet, path, nil, 403)
	pathRequest(t, server(19), http.MethodPatch, "/grid_entry/1", after.move(), 403)
	pathRequest(t, b, http.MethodPatch, "/grid_entry/1", after.move(), 200)
	var ids []uint
	if err := f.spire.Model(&models.UserEventLog{}).Order("id").Pluck("server_database_connection_id", &ids).Error; err != nil || !reflect.DeepEqual(ids, []uint{17, 17, 18}) {
		t.Fatalf("unexpected audit connections: %v, %v", ids, err)
	}
}

func gridCRUDServer(db, spire *gorm.DB) *echo.Echo {
	resolver := database.NewResolver(database.NewConnections(spire, db, nil), nil, nil, nil)
	e := editorServer(resolver)
	crud := crudcontrollers.NewGridEntryController(resolver, auditlog.NewUserEvent(resolver, gocache.New(gocache.NoExpiration, 0)))
	for _, route := range crud.Routes() {
		e.Add(route.Method(), "/crud/"+route.Route(), route.Handler())
	}
	return e
}

// Moving the content tables to another schema and back simulates the same
// path being edited through a new database endpoint, then reopened on the
// original one. Rebuilding the path byte for byte must not restore its token.
func TestZoneEditorPathRevisionsFollowContent(t *testing.T) {
	original, moved, spire := zoneTestDatabase(t), zoneTestDatabase(t), zoneTestDatabase(t)
	seedEditorPath(t, original, spire)
	if err := database.PreparePathRevisions(original); err != nil {
		t.Fatal(err)
	}
	transfer := func(from, to *gorm.DB) {
		t.Helper()
		// zoneTestDatabase creates these scratch schema names itself.
		schema := to.Migrator().CurrentDatabase()
		if err := from.Exec("RENAME TABLE grid TO `" + schema + "`.grid," +
			" grid_entries TO `" + schema + "`.grid_entries," +
			" spire_sage_path_revisions TO `" + schema + "`.spire_sage_path_revisions").Error; err != nil {
			t.Fatal(err)
		}
	}
	const path = "/grid_entry/1?zoneid=36"
	before := getSnapshot(t, gridCRUDServer(original, spire), path)
	transfer(original, moved)
	e := gridCRUDServer(moved, spire)
	pathRequest(t, e, http.MethodDelete, "/crud/grid_entry/1?zoneid=36&number=1", nil, 200)
	pathRequest(t, e, http.MethodPut, "/crud/grid_entry", before.Points[0], 200)
	after := getSnapshot(t, e, path)
	if !reflect.DeepEqual(before.Points, after.Points) || before.Revision == after.Revision {
		t.Fatal("replacement did not produce a distinct revision for the same values")
	}
	transfer(moved, original)
	e = gridCRUDServer(original, spire)
	if reopened := getSnapshot(t, e, path); !reflect.DeepEqual(reopened, after) {
		t.Fatalf("moved content lost its revision: got %+v, want %+v", reopened, after)
	}
	pathRequest(t, e, http.MethodPatch, "/grid_entry/1", before.move(), 409)
	pathRequest(t, e, http.MethodPatch, "/grid_entry/1", after.move(), 200)
}

func TestZoneEditorConcurrentPathInitialization(t *testing.T) {
	content, spire := zoneTestDatabase(t), zoneTestDatabase(t)
	seedEditorPath(t, content, spire)
	// Simulate two Spire installations that use different metadata stores
	// and open the same untouched path before either has initialized it.
	a := editorServer(database.NewResolver(database.NewConnections(spire, content, nil), nil, nil, nil))
	b := editorServer(database.NewResolver(database.NewConnections(nil, content, nil), nil, nil, nil))
	const path = "/grid_entry/1?zoneid=36"
	before := getSnapshot(t, a, path)
	if !reflect.DeepEqual(before, getSnapshot(t, b, path)) || content.Migrator().HasTable(&database.SagePathRevision{}) {
		t.Fatal("readers disagreed or created metadata before the first structural write")
	}
	body, err := json.Marshal(pathEdit{
		Action: "delete", ZoneID: 36, GridID: 1, Number: 1, Expected: before.Points, Revision: before.Revision,
	})
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	result := make(chan int, 2)
	for _, server := range []*echo.Echo{a, b} {
		go func() {
			<-start
			result <- sendEditorRequest(server, http.MethodPost, "/grid_entry", body).Code
		}()
	}
	close(start)
	first, second := <-result, <-result
	if (first != 200 || second != 409) && (first != 409 || second != 200) {
		t.Fatalf("expected one committed edit and one conflict, got %d and %d", first, second)
	}
	after := getSnapshot(t, b, path)
	if after.Revision == before.Revision || len(after.Points) != 0 || !reflect.DeepEqual(after, getSnapshot(t, a, path)) {
		t.Fatal("the two installations did not observe the same committed revision")
	}
}

func TestZoneEditorPathRevisionSetup(t *testing.T) {
	db, spire := zoneTestDatabase(t), zoneTestDatabase(t)
	seedEditorPath(t, db, spire)
	e := gridCRUDServer(db, spire)
	const path = "/grid_entry/1?zoneid=36"
	before := getSnapshot(t, e, path)
	pathRequest(t, e, http.MethodPatch, "/grid_entry/1", before.move(), 200)
	if db.Migrator().HasTable(&database.SagePathRevision{}) {
		t.Fatal("opening or moving a waypoint should not provision metadata")
	}

	// Even a caller that mistakenly attempts setup inside a transaction
	// must not implicitly commit its changes by running DDL.
	tx := db.Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	if err := tx.Exec("UPDATE grid_entries SET x=55 WHERE gridid=1 AND zoneid=36").Error; err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	err := database.PreparePathRevisions(tx)
	if rollback := tx.Rollback().Error; rollback != nil {
		t.Fatal(rollback)
	}
	if err == nil || db.Migrator().HasTable(&database.SagePathRevision{}) || getSnapshot(t, e, path).Points[0].X != 9 {
		t.Fatal("path revision setup committed the caller's transaction")
	}
	if err := db.Set("gorm:table_options", "ENGINE=MyISAM").Migrator().CreateTable(&database.SagePathRevision{}); err != nil {
		t.Fatal(err)
	}
	current := getSnapshot(t, e, path)
	pathRequest(t, e, http.MethodPost, "/grid_entry", pathEdit{
		Action: "delete", ZoneID: 36, GridID: 1, Number: 1, Expected: current.Points, Revision: current.Revision,
	}, 409)
	pathRequest(t, e, http.MethodDelete, "/crud/grid_entry/1?zoneid=36&number=1", nil, 500)
	if !reflect.DeepEqual(getSnapshot(t, e, path), current) {
		t.Fatal("a nontransactional metadata table allowed a structural edit")
	}
}

func TestZoneEditorPathCRUDReplacement(t *testing.T) {
	db := zoneTestDatabase(t)
	seedEditorPath(t, db, db)
	e := gridCRUDServer(db, db)
	const path = "/grid_entry/1?zoneid=36"
	const entry = "/crud/grid_entry/1?zoneid=36&number=1"
	before := getSnapshot(t, e, path)
	other := getSnapshot(t, e, "/grid_entry/1?zoneid=37")
	pathRequest(t, e, http.MethodDelete, entry, nil, 200)
	empty := getSnapshot(t, e, path)
	if empty.Revision == before.Revision || len(empty.Points) != 0 {
		t.Fatal("CRUD delete did not invalidate the original path")
	}
	pathRequest(t, e, http.MethodPut, "/crud/grid_entry", before.Points[0], 200)
	current := getSnapshot(t, e, path)
	if !reflect.DeepEqual(before.Points, current.Points) {
		t.Fatal("expected identical replacement")
	}
	pathRequest(t, e, http.MethodPatch, "/grid_entry/1", before.move(), 409)
	if before.Revision == current.Revision || empty.Revision == current.Revision || getSnapshot(t, e, "/grid_entry/1?zoneid=37").Revision != other.Revision {
		t.Fatal("replacement did not invalidate only the affected path")
	}
	changed := current.Points[0]
	changed.Pause = 42
	pathRequest(t, e, http.MethodPatch, entry, changed, 200)
	pathRequest(t, e, http.MethodPatch, "/grid_entry/1", current.move(), 200)
	merged := getSnapshot(t, e, path)
	if merged.Points[0].X != 9 || merged.Points[0].Pause != 42 || merged.Revision != current.Revision {
		t.Fatalf("unexpected merge: %+v", merged)
	}
}

func TestZoneEditorPathCRUDSelectedFields(t *testing.T) {
	db, spire := zoneTestDatabase(t), zoneTestDatabase(t)
	seedEditorPath(t, db, spire)
	e := gridCRUDServer(db, spire)
	const path = "/grid_entry/1?zoneid=36"
	const entry = "/crud/grid_entry/1?zoneid=36&number=1&select="
	before := getSnapshot(t, e, path)
	change := before.Points[0]
	// A full request body can disagree with every key in the URL. Only
	// explicitly selected columns may change, even on a structural write.
	change.Gridid, change.Zoneid, change.Number = 2, 37, 4
	change.X, change.Y = 9, 99
	pathRequest(t, e, http.MethodPatch, entry+"x", change, 200)
	want := before.Points[0]
	want.X = 9
	first := getSnapshot(t, e, path)
	if !reflect.DeepEqual(first.Points, []models.GridEntry{want}) || first.Revision != before.Revision || db.Migrator().HasTable(&database.SagePathRevision{}) {
		t.Fatalf("select=x changed other fields or provisioned revision storage: %+v", first)
	}
	change.X = 33
	pathRequest(t, e, http.MethodPatch, entry+"number.x", change, 200)
	want.Number, want.X = 4, 33
	after := getSnapshot(t, e, path)
	if !reflect.DeepEqual(after.Points, []models.GridEntry{want}) || after.Revision == before.Revision {
		t.Fatalf("selected renumber changed other fields or kept the old revision: %+v", after)
	}
}

func TestZoneEditorPathCRUDMixedRenumber(t *testing.T) {
	db := zoneTestDatabase(t)
	seedEditorPath(t, db, db)
	if err := db.Exec("UPDATE grid_entries SET number=2 WHERE gridid=1 AND zoneid=37").Error; err != nil {
		t.Fatal(err)
	}
	e := gridCRUDServer(db, db)
	const path = "/grid_entry/1?zoneid=36"
	const other = "/grid_entry/1?zoneid=37"
	before, unchanged := getSnapshot(t, e, path), getSnapshot(t, e, other)
	resolver := database.NewResolver(database.NewConnections(db, db, nil), nil, nil, nil)
	query := db.Model(&models.GridEntry{}).Select("*").Where("gridid=?", 1).Order("number")
	if err := resolver.UpdateGridEntries(query, map[string]any{"number": 2}); err != nil {
		t.Fatal(err)
	}
	after := getSnapshot(t, e, path)
	if len(after.Points) != 1 || after.Points[0].Number != 2 || after.Revision == before.Revision || !reflect.DeepEqual(getSnapshot(t, e, other), unchanged) {
		t.Fatalf("mixed renumber did not update just the changed path: %+v", after)
	}
}

func TestZoneEditorPathCRUDLargeMove(t *testing.T) {
	db := zoneTestDatabase(t)
	seedEditorPath(t, db, db)
	// Three placeholders per composite key would exceed the prepared
	// statement limit. Keep one more matching row outside the requested page.
	const size = 22000
	for offset := 1; offset <= size; offset *= 2 {
		if err := db.Exec("INSERT INTO grid_entries(gridid,zoneid,number) SELECT gridid,zoneid,number+? FROM grid_entries WHERE gridid=1 AND zoneid=36 AND number<=?", offset, size+1-offset).Error; err != nil {
			t.Fatal(err)
		}
	}
	resolver := database.NewResolver(database.NewConnections(db, db, nil), nil, nil, nil)
	move := func() error {
		query := db.Model(&models.GridEntry{}).Where("gridid=? AND zoneid=?", 1, 36).Order("number").Limit(size)
		return resolver.UpdateGridEntries(query, map[string]any{"gridid": 2})
	}
	count := func(id int, want int64) {
		t.Helper()
		var n int64
		if err := db.Model(&models.GridEntry{}).Where("gridid=? AND zoneid=36", id).Count(&n).Error; err != nil || n != want {
			t.Fatalf("grid %d has %d rows, want %d: %v", id, n, want, err)
		}
	}
	// A duplicate at the end must roll back every preceding batch.
	if err := db.Exec("UPDATE grid_entries SET number=? WHERE zoneid=36 AND gridid=2", size).Error; err != nil {
		t.Fatal(err)
	}
	if err := move(); err == nil {
		t.Fatal("accepted a duplicate destination key")
	}
	count(1, size+1)
	count(2, 1)
	var revisions []database.SagePathRevision
	if err := db.Find(&revisions).Error; err != nil || len(revisions) != 0 {
		t.Fatalf("revisions advanced on rollback: %+v %v", revisions, err)
	}
	if err := db.Exec("DELETE FROM grid_entries WHERE zoneid=36 AND gridid=2").Error; err != nil {
		t.Fatal(err)
	}
	if err := move(); err != nil {
		t.Fatal(err)
	}
	count(1, 1)
	count(2, size)
	var remaining int
	if err := db.Raw("SELECT number FROM grid_entries WHERE gridid=1 AND zoneid=36").Row().Scan(&remaining); err != nil || remaining != size+1 {
		t.Fatalf("wrong waypoint left behind: %d, %v", remaining, err)
	}
	if err := db.Order("grid_id").Find(&revisions).Error; err != nil || len(revisions) != 2 || revisions[0].GridID != 1 || revisions[1].GridID != 2 {
		t.Fatalf("missing path revisions: %+v %v", revisions, err)
	}
}

func TestZoneEditorPathCRUDMovesAndFilteredDelete(t *testing.T) {
	db, spire := zoneTestDatabase(t), zoneTestDatabase(t)
	seedEditorPath(t, db, spire)
	e := gridCRUDServer(db, spire)
	const first = "/grid_entry/1?zoneid=36"
	const second = "/grid_entry/2?zoneid=36"
	const other = "/grid_entry/1?zoneid=37"
	read := func(path string) waypointSnapshot { return getSnapshot(t, e, path) }
	a, b, c := read(first), read(second), read(other)
	moved := a.Points[0]
	moved.Number = 2
	pathRequest(t, e, http.MethodPatch, "/crud/grid_entry/1?zoneid=36&number=1", moved, 200)
	next := read(first)
	if next.Revision == a.Revision || next.Points[0] != moved {
		t.Fatalf("renumbered waypoint kept its old revision: %+v", next)
	}
	moved.Gridid = 2
	pathRequest(t, e, http.MethodPatch, "/crud/grid_entry/1?zoneid=36&number=2", moved, 200)
	a, changed := read(first), read(second)
	if len(a.Points) != 0 || a.Revision == next.Revision || b.Revision == changed.Revision ||
		len(changed.Points) != 2 || changed.Points[1] != moved || !reflect.DeepEqual(read(other), c) {
		t.Fatalf("grid transfer affected the wrong paths: %+v %+v", a, changed)
	}
	moved.Gridid, moved.Zoneid = 1, 37
	pathRequest(t, e, http.MethodPatch, "/crud/grid_entry/2?zoneid=36&number=2", moved, 200)
	b, transferred := read(second), read(other)
	if len(b.Points) != 1 || b.Revision == changed.Revision || transferred.Revision == c.Revision ||
		len(transferred.Points) != 2 || transferred.Points[1] != moved {
		t.Fatalf("zone transfer affected the wrong paths: %+v %+v", b, transferred)
	}
	pathRequest(t, e, http.MethodPut, "/crud/grid_entry", next.Points[0], 200)
	before := read(first)
	// A grid ID without a zone can span several paths, but only rows
	// matching the original number filter may be removed.
	pathRequest(t, e, http.MethodDelete, "/crud/grid_entry/1?where=number__2", nil, 200)
	after, remaining := read(first), read(other)
	if after.Revision == before.Revision || len(after.Points) != 0 ||
		remaining.Revision == transferred.Revision || !reflect.DeepEqual(remaining.Points, c.Points) ||
		!reflect.DeepEqual(read(second), b) {
		t.Fatalf("filtered delete missed a revision or changed unrelated data: %+v %+v", after, remaining)
	}
}

func TestZoneEditorPathCRUDRechecksFilteredDelete(t *testing.T) {
	checkFilteredWaypointEdit(t, http.MethodDelete)
}

func TestZoneEditorPathCRUDRechecksFilteredUpdate(t *testing.T) {
	checkFilteredWaypointEdit(t, http.MethodPatch)
}

func checkFilteredWaypointEdit(t *testing.T, method string) {
	t.Helper()
	db := zoneTestDatabase(t)
	seedEditorPath(t, db, db)
	e := gridCRUDServer(db, db)
	const first = "/grid_entry/1?zoneid=36"
	const other = "/grid_entry/1?zoneid=37"
	before, concurrent := getSnapshot(t, e, first), getSnapshot(t, e, other)
	// After discovering the candidate keys but before acquiring the grid
	// locks, another connection changes one match and adds a new match.
	var changed bool
	if err := db.Callback().Query().After("gorm:query").Register("test:change_filter", func(tx *gorm.DB) {
		if _, selecting := tx.Statement.Dest.(*[]models.GridEntry); !selecting || changed {
			return
		}
		changed = true
		for _, sql := range []string{
			"UPDATE grid_entries SET pause=22 WHERE gridid=1 AND zoneid=37 AND number=1",
			"INSERT INTO grid_entries VALUES (1,36,2,5,10,0,-1,3,0)",
		} {
			if err := db.Exec(sql).Error; err != nil {
				tx.AddError(err)
				return
			}
		}
	}); err != nil {
		t.Fatal(err)
	}
	if method == http.MethodPatch {
		move := concurrent.Points[0]
		move.Number = 3
		pathRequest(t, e, method, "/crud/grid_entry/1?zoneid=37&where=pause__3", move, 500)
	} else {
		pathRequest(t, e, method, "/crud/grid_entry/1?where=pause__3", nil, 500)
	}
	added := before.Points[0]
	added.Number = 2
	before.Points = append(before.Points, added)
	concurrent.Points[0].Pause = 22
	if !changed || !reflect.DeepEqual(getSnapshot(t, e, first), before) || !reflect.DeepEqual(getSnapshot(t, e, other), concurrent) {
		t.Fatalf("filtered %s failed to preserve the other connection's changes or rolled back only part of the edit", method)
	}
}

func TestZoneEditorPathCRUDFailedRevisionRollsBack(t *testing.T) {
	db, spire := zoneTestDatabase(t), zoneTestDatabase(t)
	seedEditorPath(t, db, spire)
	e := gridCRUDServer(db, spire)
	const path = "/grid_entry/1?zoneid=36"
	const entry = "/crud/grid_entry/1?zoneid=36&number=1"
	before := getSnapshot(t, e, path)
	if err := database.PreparePathRevisions(db); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TRIGGER fail_path BEFORE INSERT ON spire_sage_path_revisions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='unavailable'").Error; err != nil {
		t.Fatal(err)
	}
	added := before.Points[0]
	added.Number = 2
	pathRequest(t, e, http.MethodPut, "/crud/grid_entry", added, 500)
	pathRequest(t, e, http.MethodPatch, entry, added, 500)
	pathRequest(t, e, http.MethodDelete, entry, nil, 500)
	if after := getSnapshot(t, e, path); !reflect.DeepEqual(after, before) {
		t.Fatalf("a failed revision write modified content: %+v", after)
	}
}
