package controllers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/env"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/permissions"
	"github.com/gertd/go-pluralize"
	driver "github.com/go-sql-driver/mysql"
	"github.com/labstack/echo/v4"
	gocache "github.com/patrickmn/go-cache"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestZoneCopyPlan(t *testing.T) {
	in := zoneCopyRequest{SourceID: 1, ZoneID: 314, ShortName: "  FoO_2 ", LongName: " Test zone ", Tables: []string{"grid_entries", "doors", "grid"}}
	plan, err := in.plan()
	if err != nil || len(plan) != 4 || plan[0].model.TableName() != "zone" ||
		plan[2].model.TableName() != "grid" || plan[3].model.TableName() != "grid_entries" ||
		in.ShortName != "foo_2" || in.LongName != "Test zone" {
		t.Fatalf("bad copy plan: %+v, %v", plan, err)
	}
	for _, tables := range [][]string{{"zone"}, {"bad_table"}, {"doors", "doors"}, {"grid_entries"}, {"spawn_events"}, {"spawngroup"}, {"spawnentry"}, {"spawnentry", "spawn2"}} {
		invalid := in
		invalid.Tables = tables
		if _, err := invalid.plan(); err == nil {
			t.Fatalf("accepted invalid tables %v", tables)
		}
	}
	for _, name := range []string{"", "../a", "a b", strings.Repeat("x", 33)} {
		invalid := in
		invalid.ShortName = name
		if _, err := invalid.plan(); err == nil {
			t.Fatalf("accepted invalid name %q", name)
		}
	}
	for _, id := range []int{-1, 0, 65536} {
		invalid := in
		invalid.ZoneID = id
		if _, err := invalid.plan(); err == nil {
			t.Fatalf("accepted invalid zone ID %d", id)
		}
	}
}

func TestZoneCopyRejectsMissingAndUnauthorizedConnections(t *testing.T) {
	t.Setenv("APP_ENV", env.AppEnvProduction)
	db, err := gorm.Open(mysql.New(mysql.Config{
		DSN: "qa@tcp(127.0.0.1:1)/qa", SkipInitializeWithVersion: true,
	}), &gorm.Config{DryRun: true, DisableAutomaticPing: true})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	cache := gocache.New(gocache.NoExpiration, 0)
	resolver := database.NewResolver(database.NewConnections(db, nil, nil), nil, nil, cache)
	service := permissions.NewService(resolver, cache, nil, pluralize.NewClient())
	controller := NewZoneEditorController(resolver, service, nil)
	for _, id := range []uint{0, 17} {
		cache.Set("active-user-db-connection-2", models.UserServerDatabaseConnection{
			ID: id, UserId: 2, ServerDatabaseConnectionId: id, Active: 1,
		}, gocache.NoExpiration)
		req := httptest.NewRequest(http.MethodPost, "/api/v1/zone-editor/duplicate",
			strings.NewReader(`{"source_id":1,"zoneidnumber":500,"short_name":"copy","long_name":"Copy","tables":["doors"]}`))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
		rec := httptest.NewRecorder()
		ctx := echo.New().NewContext(req, rec)
		ctx.Set("user", models.User{ID: 2})
		if id > 0 {
			request.SetAuthorizedConnectionID(ctx, id+1)
			if _, _, problem := controller.authorizedDatabase(ctx, true, nil, "zone"); problem == nil || problem.Code != http.StatusConflict {
				t.Fatal("connection changed between middleware and controller without a conflict")
			}
			request.SetAuthorizedConnectionID(ctx, id)
		}
		if err := controller.duplicate(ctx); err != nil || rec.Code != http.StatusForbidden {
			t.Fatalf("connection %d: expected forbidden, got %d %s, %v", id, rec.Code, rec.Body, err)
		}
	}
}

// The optional DSN omits the database and points to a disposable MariaDB/MySQL
// server. Create and drop only the uniquely named test schema.
func zoneTestDatabase(t *testing.T) *gorm.DB {
	t.Helper()
	t.Setenv("APP_ENV", env.AppEnvTesting)
	dsn := os.Getenv("SPIRE_ZONE_COPY_TEST_DSN")
	if dsn == "" {
		t.Skip("set SPIRE_ZONE_COPY_TEST_DSN for MariaDB integration tests")
	}
	cfg, err := driver.ParseDSN(dsn)
	if err != nil || cfg.DBName != "" {
		t.Fatal("DSN must omit the database name")
	}
	open := func(schema string) *gorm.DB {
		cfg.DBName, cfg.ParseTime = schema, true
		db, err := gorm.Open(mysql.Open(cfg.FormatDSN()), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
		if err != nil {
			t.Fatal(err)
		}
		pool, err := db.DB()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = pool.Close() })
		return db
	}
	root := open("")
	schema := fmt.Sprintf("spire_zone_copy_%d", time.Now().UnixNano())
	if err := root.Exec("CREATE DATABASE " + schema).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := root.Exec("DROP DATABASE " + schema).Error; err != nil {
			t.Error(err)
		}
	})
	return open(schema)
}

func TestZoneCopyIntegration(t *testing.T) {
	db := zoneTestDatabase(t)
	exec := func(stmt string) {
		if err := db.Exec(stmt).Error; err != nil {
			t.Fatal(err)
		}
	}
	exec("CREATE TABLE zone (id INT AUTO_INCREMENT PRIMARY KEY, zoneidnumber INT, version TINYINT, short_name VARCHAR(32), long_name VARCHAR(255), file_name VARCHAR(32), map_file_name VARCHAR(32), custom VARCHAR(32), UNIQUE(zoneidnumber,version)) ENGINE=InnoDB")
	exec("INSERT INTO zone VALUES (1,36,0,'befallen','Original','',NULL,'v0'), (2,36,2,'befallen','Other','',NULL,'v2')")
	exec("CREATE TABLE doors (id INT AUTO_INCREMENT PRIMARY KEY, zone VARCHAR(32), version INT, doorid INT, twice INT AS (doorid * 2) STORED) ENGINE=InnoDB")
	exec("INSERT INTO doors (zone,version,doorid) VALUES ('befallen',0,1),('befallen',2,2),('befallen',-1,3),('elsewhere',-1,4)")
	exec("ALTER TABLE zone ADD graveyard_id INT DEFAULT 0")
	exec("UPDATE zone SET graveyard_id=5 WHERE id=2")
	exec("CREATE TABLE graveyard (id INT AUTO_INCREMENT PRIMARY KEY, zone_id INT, x FLOAT, y FLOAT, z FLOAT, heading FLOAT) ENGINE=InnoDB")
	exec("INSERT INTO graveyard VALUES (5,36,10,20,30,96), (6,37,10,20,30,96)")
	exec("ALTER TABLE doors ADD dest_zone VARCHAR(32) DEFAULT 'elsewhere'")
	exec("UPDATE doors SET dest_zone='befallen' WHERE doorid=2")
	exec("CREATE TABLE zone_points (id INT AUTO_INCREMENT PRIMARY KEY, zone VARCHAR(32), version INT, target_zone_id INT, target_instance INT) ENGINE=InnoDB")
	exec("INSERT INTO zone_points VALUES (1,'befallen',-1,36,17), (2,'befallen',2,37,18)")
	exec("CREATE TABLE global_loot (id INT AUTO_INCREMENT PRIMARY KEY, zone MEDIUMTEXT, loottable_id INT) ENGINE=InnoDB")
	exec("INSERT INTO global_loot VALUES (1,'36',9),(2,'2|36|37',10),(3,'136|360',11),(4,'',12),(5,NULL,13)")
	exec("CREATE TABLE spawn_conditions (id INT, zone VARCHAR(32), PRIMARY KEY(zone,id)) ENGINE=InnoDB")
	exec("INSERT INTO spawn_conditions VALUES (19,'befallen')")
	exec("CREATE TABLE spawn_condition_values (id INT, zone VARCHAR(32), instance_id INT, PRIMARY KEY(zone,id,instance_id)) ENGINE=InnoDB")
	exec("INSERT INTO spawn_condition_values VALUES (19,'befallen',0),(19,'befallen',77)")
	exec("CREATE TABLE grid (id INT, zoneid INT, PRIMARY KEY (id,zoneid)) ENGINE=InnoDB")
	exec("INSERT INTO grid VALUES (73,36)")
	exec("CREATE TABLE grid_entries (gridid INT, zoneid INT, number INT, PRIMARY KEY (gridid,zoneid,number)) ENGINE=InnoDB")
	exec("INSERT INTO grid_entries VALUES (73,36,1), (73,36,2)")
	exec("CREATE TABLE spawngroup (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) UNIQUE, spawn_limit INT, custom INT) ENGINE=InnoDB")
	exec("INSERT INTO spawngroup VALUES (7,'Shared',3,77),(19,'Solo',1,82),(37,'Other',1,0)")
	exec("CREATE TABLE spawnentry (spawngroupID INT, npcID INT, chance INT, PRIMARY KEY (spawngroupID,npcID)) ENGINE=InnoDB")
	exec("INSERT INTO spawnentry VALUES (7,503,40),(7,504,60),(19,503,100),(37,505,100)")
	exec("CREATE TABLE spawn2 (id INT AUTO_INCREMENT PRIMARY KEY, zone VARCHAR(32), version INT, pathgrid INT, _condition INT, spawngroupID INT) ENGINE=InnoDB")
	exec("INSERT INTO spawn2 VALUES (1,'befallen',2,73,19,7),(2,'befallen',-1,0,0,7),(3,'befallen',2,0,0,19),(4,'befallen',0,0,0,37)")
	exec("CREATE TABLE ground_spawns (id INT AUTO_INCREMENT PRIMARY KEY, zoneid INT, version INT) ENGINE=InnoDB")
	exec("INSERT INTO ground_spawns VALUES (1,36,2)")
	exec("CREATE TABLE traps (id INT AUTO_INCREMENT PRIMARY KEY, zone VARCHAR(32), version INT) ENGINE=MyISAM")
	resolver := database.NewResolver(database.NewConnections(nil, db, nil), nil, nil, nil)
	controller := NewZoneEditorController(resolver, nil, nil)
	duplicate := func(in zoneCopyRequest, want int) zoneCopyResult {
		t.Helper()
		body, err := json.Marshal(in)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/v1/zone-editor/duplicate", strings.NewReader(string(body)))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
		rec := httptest.NewRecorder()
		if err := controller.duplicate(echo.New().NewContext(req, rec)); err != nil {
			t.Fatal(err)
		}
		if rec.Code != want {
			t.Fatalf("got %d, want %d: %s", rec.Code, want, rec.Body)
		}
		var result zoneCopyResult
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	check := func(query string, want int) {
		t.Helper()
		var got int
		if err := db.Raw(query).Scan(&got).Error; err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Fatalf("%s = %d, want %d", query, got, want)
		}
	}
	in := zoneCopyRequest{SourceID: 2, ZoneID: 501, ShortName: "copy", LongName: "Copy", Tables: []string{"doors", "grid_entries", "spawn2", "spawngroup", "grid", "ground_spawns",
		"zone_points", "graveyard", "global_loot", "spawn_conditions", "spawn_condition_values"}}
	result := duplicate(in, http.StatusOK)
	if result.Zone.ID <= 2 || result.Zone.Version != 2 || result.Counts["doors"] != 2 || result.Counts["grid_entries"] != 2 {
		t.Fatalf("bad zone copy: %+v", result.Counts)
	}
	check("SELECT COUNT(*) FROM zone WHERE zoneidnumber=501 AND short_name='copy' AND file_name='befallen' AND custom='v2'", 1)
	check("SELECT COUNT(*) FROM doors WHERE zone='copy' AND version IN (-1,2) AND id>4 AND twice IN (4,6)", 2)
	check("SELECT COUNT(*) FROM grid_entries WHERE zoneid=501 AND gridid=73", 2)
	check("SELECT COUNT(*) FROM spawn2 WHERE zone='copy' AND pathgrid=73 AND _condition=19", 1)
	if result.Counts["spawngroup"] != 2 || result.Counts["spawnentry"] != 3 {
		t.Fatalf("bad group counts: %v", result.Counts)
	}
	check("SELECT COUNT(*) FROM spawn2 s JOIN spawngroup g ON s.spawngroupID=g.id WHERE s.zone='copy' AND g.name='copy_501_7' AND spawn_limit=3 AND custom=77", 2)
	check("SELECT COUNT(*) FROM spawnentry e JOIN spawngroup g ON e.spawngroupID=g.id WHERE g.name='copy_501_7' AND npcID=504 AND chance=60", 1)
	check("SELECT COUNT(*) FROM spawn2 WHERE zone='copy' AND spawngroupID IN (7,19,37)", 0)
	exec("UPDATE spawnentry e JOIN spawngroup g ON g.id=e.spawngroupID SET e.chance=0 WHERE g.name='copy_501_7'")
	check("SELECT COUNT(*) FROM spawnentry WHERE spawngroupID=7 AND npcID=504 AND chance=60", 1)
	check("SELECT COUNT(*) FROM spawn_conditions WHERE zone='copy' AND id=19", 1)
	check("SELECT COUNT(*) FROM spawn_condition_values WHERE zone='copy' AND id=19 AND instance_id=0", 1)
	check("SELECT COUNT(*) FROM spawn_condition_values WHERE zone='copy' AND instance_id<>0", 0)
	check("SELECT COUNT(*) FROM doors WHERE zone='copy' AND dest_zone='copy'", 1)
	check("SELECT COUNT(*) FROM doors WHERE zone='copy' AND dest_zone='elsewhere'", 1)
	check("SELECT COUNT(*) FROM zone_points WHERE zone='copy' AND version=-1 AND target_zone_id=501 AND target_instance=0", 1)
	check("SELECT COUNT(*) FROM zone_points WHERE zone='copy' AND version=2 AND target_zone_id=37 AND target_instance=18", 1)
	check("SELECT COUNT(*) FROM global_loot WHERE zone='501' AND loottable_id IN (9,10)", 2)
	check("SELECT COUNT(*) FROM global_loot", 7)
	check("SELECT COUNT(*) FROM global_loot WHERE zone='2|36|37'", 1)
	check("SELECT COUNT(*) FROM zone z JOIN graveyard g ON g.id=z.graveyard_id WHERE z.zoneidnumber=501 AND g.zone_id=501", 1)
	check("SELECT COUNT(*) FROM ground_spawns WHERE zoneid=501", 1)
	duplicate(in, http.StatusConflict)
	in.ZoneID = 502
	duplicate(in, http.StatusConflict)
	in.ShortName = "another"
	exec("CREATE TRIGGER fail_copy BEFORE INSERT ON ground_spawns FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='forced insert failure'")
	duplicate(in, http.StatusInternalServerError)
	check("SELECT COUNT(*) FROM zone WHERE zoneidnumber=502", 0)
	check("SELECT COUNT(*) FROM doors WHERE zone='another'", 0)
	check("SELECT COUNT(*) FROM global_loot WHERE zone='502'", 0)
	check("SELECT COUNT(*) FROM graveyard WHERE zone_id=502", 0)
	check("SELECT COUNT(*) FROM grid_entries WHERE zoneid=502", 0)
	check("SELECT COUNT(*) FROM spawn2 WHERE zone='another'", 0)
	check("SELECT COUNT(*) FROM spawngroup", 5)
	check("SELECT COUNT(*) FROM spawnentry", 7)
	check("SELECT COUNT(*) FROM doors WHERE zone='befallen'", 3)
	in.Tables = []string{"traps"}
	duplicate(in, http.StatusConflict)
	check("SELECT COUNT(*) FROM zone WHERE zoneidnumber=502", 0)
	in.Tables = []string{"spawn2", "spawngroup"}
	exec("INSERT INTO spawngroup (name) VALUES ('another_502_7')")
	duplicate(in, http.StatusConflict)
	check("SELECT COUNT(*) FROM zone WHERE zoneidnumber=502", 0)
	check("SELECT COUNT(*) FROM spawngroup", 6)
	in.Tables = []string{"spawn2"}
	duplicate(in, http.StatusOK)
	check("SELECT COUNT(*) FROM spawn2 WHERE zone='another' AND pathgrid=0 AND _condition=0 AND spawngroupID IN (7,19)", 3)
	check("SELECT COUNT(*) FROM grid WHERE zoneid=502", 0)

	// Exercise every optional table together, including per-character keys,
	// signed shared versions and a template with an external entrance.
	exec("DROP TRIGGER fail_copy")
	exec("ALTER TABLE traps ENGINE=InnoDB")
	exec("INSERT INTO traps VALUES (1,'befallen',2),(2,'befallen',0),(3,'befallen',-1)")
	exec("CREATE TABLE object (id INT AUTO_INCREMENT PRIMARY KEY, zoneid INT, version INT) ENGINE=InnoDB")
	exec("INSERT INTO object VALUES (1,36,0),(2,36,2),(3,36,-1),(4,37,2)")
	exec("CREATE TABLE adventure_template (id INT AUTO_INCREMENT PRIMARY KEY, zone VARCHAR(32), zone_version INT, zone_in_zone_id INT, graveyard_zone_id INT) ENGINE=InnoDB")
	exec("INSERT INTO adventure_template VALUES (1,'befallen',2,37,36),(2,'befallen',0,36,37)")
	exec("CREATE TABLE spawn_events (id INT AUTO_INCREMENT PRIMARY KEY, zone VARCHAR(32), cond_id INT) ENGINE=InnoDB")
	exec("INSERT INTO spawn_events VALUES (1,'befallen',19)")
	exec("CREATE TABLE char_create_combinations (race INT, start_zone INT, PRIMARY KEY(race,start_zone)) ENGINE=InnoDB")
	exec("INSERT INTO char_create_combinations VALUES (9,36)")
	exec("CREATE TABLE character_exp_modifiers (character_id INT, zone_id INT, instance_version INT, PRIMARY KEY(character_id,zone_id,instance_version)) ENGINE=InnoDB")
	exec("INSERT INTO character_exp_modifiers VALUES (19,36,2),(19,36,0),(19,37,2)")
	exec("CREATE TABLE zone_flags (charID INT, zoneID INT, PRIMARY KEY(charID,zoneID)) ENGINE=InnoDB")
	exec("INSERT INTO zone_flags VALUES (19,36),(20,37)")
	exec("CREATE TABLE quest_globals (charid INT, npcid INT, zoneid INT, name VARCHAR(32), PRIMARY KEY(charid,npcid,zoneid,name)) ENGINE=InnoDB")
	exec("INSERT INTO quest_globals VALUES (19,0,36,'test'),(19,0,0,'global')")
	for _, name := range []string{"blocked_spells", "fishing", "forage"} {
		exec("CREATE TABLE " + name + " (id INT AUTO_INCREMENT PRIMARY KEY, zoneid INT) ENGINE=InnoDB")
		exec("INSERT INTO " + name + " VALUES (1,36),(2,37)")
	}
	all := zoneCopyRequest{SourceID: 2, ZoneID: 503, ShortName: "complete", LongName: "All options"}
	for _, table := range zoneCopyTables {
		name := table.model.TableName()
		if name != "zone" && name != "spawnentry" {
			all.Tables = append(all.Tables, name)
		}
	}
	result = duplicate(all, http.StatusOK)
	for _, table := range zoneCopyTables {
		name := table.model.TableName()
		if result.Counts[name] == 0 {
			t.Errorf("Expected records copied for %s", name)
		}
	}
	check("SELECT COUNT(*) FROM adventure_template WHERE zone='complete' AND zone_in_zone_id=37 AND graveyard_zone_id=503", 1)
	check("SELECT COUNT(*) FROM spawn_events WHERE zone='complete' AND cond_id=19", 1)
	check("SELECT COUNT(*) FROM object WHERE zoneid=503 AND version IN (-1,2)", 2)
	check("SELECT COUNT(*) FROM object WHERE zoneid=503 AND version=0", 0)
	check("SELECT COUNT(*) FROM traps WHERE zone='complete'", 1)
	check("SELECT COUNT(*) FROM traps WHERE zone='complete' AND version=2", 1)
	check("SELECT COUNT(*) FROM zone_flags WHERE zoneID=503 AND charID=19", 1)
	check("SELECT COUNT(*) FROM char_create_combinations WHERE start_zone=503 AND race=9", 1)
	check("SELECT COUNT(*) FROM character_exp_modifiers WHERE zone_id=503", 1)
	check("SELECT COUNT(*) FROM quest_globals WHERE zoneid=503 AND name='test'", 1)
}
