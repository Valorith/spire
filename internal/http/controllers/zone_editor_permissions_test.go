package controllers

import (
	"encoding/json"
	"testing"

	"github.com/EQEmuTools/spire/internal/http/crudcontrollers"
	"github.com/EQEmuTools/spire/internal/http/middleware"
	"github.com/EQEmuTools/spire/internal/http/routes"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/permissions"
	"github.com/gertd/go-pluralize"
	"github.com/labstack/echo/v4"
)

// Exercise the same route matching as a collaborator with individual table
// grants. Connection owners and users with ALL bypass the prefix checks.
func TestZoneEditorCompositePermissions(t *testing.T) {
	f := newEditorConnections(t)
	if err := f.spire.Exec("UPDATE spire_server_database_connections SET created_by=9 WHERE id=17").Error; err != nil {
		t.Fatal(err)
	}
	f.activate(17, f.content.Migrator().CurrentDatabase())
	f.content.Config.DisableForeignKeyConstraintWhenMigrating = true
	if err := f.content.Migrator().CreateTable(&models.Spawn2{}, &models.Spawngroup{}, &models.Spawnentry{},
		&models.Merchantlist{}, &models.Loottable{}, &models.LoottableEntry{}, &models.Lootdrop{}, &models.LootdropEntry{}); err != nil {
		t.Fatal(err)
	}
	for _, sql := range []string{
		"ALTER TABLE zone ADD short_name VARCHAR(32) DEFAULT 'befallen', ADD version INT DEFAULT 0",
		"CREATE TABLE npc_types(id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(64), merchant_id INT, loottable_id INT) ENGINE=InnoDB",
		"INSERT INTO npc_types VALUES (1,'a_rat',0,0)",
		"CREATE TABLE items(id INT PRIMARY KEY, name VARCHAR(32), icon INT) ENGINE=InnoDB",
		"INSERT INTO items VALUES (3,'Pearl',760)",
		"CREATE TABLE global_loot(id INT PRIMARY KEY, loottable_id INT) ENGINE=InnoDB",
	} {
		if err := f.content.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	service := permissions.NewService(f.resolver, f.cache, nil, pluralize.NewClient())
	e := echo.New()
	e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			c.Set("user", f.user)
			return next(c)
		}
	})
	e.Use(middleware.NewPermissionsMiddleware(f.resolver, nil, f.cache, service).Handle())
	for _, controller := range []interface{ Routes() []*routes.Route }{
		NewZoneEditorController(f.resolver, service, nil),
		&crudcontrollers.Spawn2Controller{}, &crudcontrollers.SpawngroupController{}, &crudcontrollers.SpawnentryController{},
		&crudcontrollers.ZoneController{}, &crudcontrollers.NpcTypeController{}, &crudcontrollers.ItemController{},
		&crudcontrollers.MerchantlistController{}, &crudcontrollers.LoottableController{}, &crudcontrollers.LoottableEntryController{},
		&crudcontrollers.LootdropController{}, &crudcontrollers.LootdropEntryController{}, &crudcontrollers.GlobalLootController{},
	} {
		for _, route := range controller.Routes() {
			e.Add(route.Method(), "/api/v1/"+route.Route(), route.Handler(), route.Middlewares()...)
		}
	}
	// The service infers resource identifiers from the registered routes.
	grants := map[string]*models.UserServerResourcePermission{}
	for _, resource := range service.GetResources(e.Routes()) {
		if len(resource.RouteMatchPrefixes) == 2 {
			grants[resource.RouteMatchPrefixes[0]] = &models.UserServerResourcePermission{
				UserId: f.user.ID, ServerDatabaseConnectionId: 17, ResourceName: resource.Identifier,
			}
		}
	}
	grant := func(name string, read, write uint8) {
		t.Helper()
		row := grants[name]
		if row == nil {
			t.Fatalf("missing CRUD grant for %s", name)
		}
		row.CanRead, row.CanWrite = read, write
		if err := f.spire.Save(row).Error; err != nil {
			t.Fatal(err)
		}
		f.cache.Delete("user-permissions-2")
	}
	send := func(method, path string, body any, want int, result any) {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		rec := sendEditorRequest(e, method, "/api/v1/sage-edit/"+path, data)
		if rec.Code != want {
			t.Fatalf("%s %s got %d, want %d: %s", method, path, rec.Code, want, rec.Body)
		}
		if result != nil {
			if err := json.Unmarshal(rec.Body.Bytes(), result); err != nil {
				t.Fatal(err)
			}
		}
	}
	grant("zone", 1, 0)
	grant("spawn_2", 1, 1)
	grant("npc_type", 1, 0)
	grant("spawnentry", 1, 1)
	grant("spawngroup", 1, 1)
	template := echo.Map{"spawn": echo.Map{"zone": "befallen"}, "name": "rats", "npc_id": 1,
		"template_name": "a_rat", "npc_name": "a_big_rat"}
	send("POST", "spawn_template", template, 403, nil)
	grant("npc_type", 1, 1)
	var source models.Spawn2
	send("POST", "spawn_template", template, 200, &source)
	copy := echo.Map{"source": source, "mode": "link", "position": echo.Map{"x": 5, "y": 4, "z": 6, "heading": 0}}
	grant("npc_type", 1, 0)
	grant("spawnentry", 1, 0)
	send("POST", "scene_copy", echo.Map{"zone": "befallen", "zone_id": 36, "rows": []echo.Map{
		{"resource": "spawn_2", "source": source, "position": copy["position"], "name": "copy"},
	}}, 403, nil)
	send("POST", "scene_layout", echo.Map{"rows": []echo.Map{
		{"resource": "spawn_2", "id": source.ID, "expected": echo.Map{"x": 0}, "changes": echo.Map{"x": 1}},
		{"resource": "npc_type", "id": 1, "expected": echo.Map{"size": 1}, "changes": echo.Map{"size": 2}},
	}}, 403, nil)
	grant("spawngroup", 0, 0)
	send("POST", "spawn_copy", copy, 403, nil)
	grant("spawngroup", 1, 0)
	send("POST", "spawn_copy", copy, 200, nil)
	copy["name"], copy["mode"] = "independent", "copy"
	send("POST", "spawn_copy", copy, 403, nil)
	grant("spawngroup", 1, 1)
	grant("spawnentry", 1, 1)
	send("POST", "spawn_copy", copy, 200, nil)

	for _, kind := range []string{"merchant", "loot"} {
		writes, reads := inventoryResources(kind)
		for _, name := range writes {
			grant(name, 1, 0)
		}
		grant("item", 0, 0)
		send("GET", kind+"/1", nil, 403, nil)
		for _, name := range reads {
			grant(name, 1, 0)
		}
		var snapshot inventorySnapshot
		send("GET", kind+"/1", nil, 200, &snapshot)
		add := echo.Map{"revision": snapshot.Revision, "npc_id": 1, "action": "add", "scope": "npc", "item_id": 3,
			"chance": 100, "charges": 1, "equip": false, "multiplier": 1, "probability": 100, "level": 1, "faction": 0, "alt_cost": 0}
		send("POST", kind, add, 403, nil)
		for _, name := range writes[1:] {
			grant(name, 1, 1)
		}
		send("POST", kind, add, 403, nil)
		grant("npc_type", 1, 1)
		send("POST", kind, add, 200, nil)
	}
}
