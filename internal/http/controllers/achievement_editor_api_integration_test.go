package controllers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/EQEmuTools/spire/internal/auditlog"
	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/models"
	driver "github.com/go-sql-driver/mysql"
	"github.com/labstack/echo/v4"
	"github.com/patrickmn/go-cache"
	"gorm.io/gorm"
)

func installAchievementTestTables(t *testing.T, content, state *gorm.DB) {
	t.Helper()
	ddl, err := os.ReadFile("testdata/achievement_editor.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, query := range strings.Split(string(ddl), ";") {
		if strings.TrimSpace(query) != "" {
			db := content
			if strings.Contains(query, "CREATE TABLE character_") {
				db = state
			}
			if err := db.Exec(query).Error; err != nil {
				t.Fatal(err)
			}
		}
	}

	if err := state.Exec("INSERT INTO character_data VALUES (19, 1, 'Offline', 50, 1, 0, 0, NULL)").Error; err != nil {
		t.Fatal(err)
	}
	if err := content.Exec("INSERT INTO achievement_categories (id, name, description) VALUES (10, 'Levels', '')").Error; err != nil {
		t.Fatal(err)
	}
}

func newAchievementEditorTestAPI(t *testing.T) (*gorm.DB, *echo.Echo) {
	t.Helper()
	db, audit := newAchievementEditorTestDatabase(t), newAchievementEditorTestDatabase(t)
	t.Setenv("APP_ENV", "testing")
	t.Setenv("DISCORD_MONITOR_URL", "")
	installAchievementTestTables(t, db, db)
	audit.Config.DisableForeignKeyConstraintWhenMigrating = true
	if err := audit.Migrator().CreateTable(&models.UserEventLog{}, &database.AchievementRetirement{}); err != nil {
		t.Fatal(err)
	}
	if err := audit.Exec("CREATE TABLE spire_users (id INT PRIMARY KEY, user_name VARCHAR(64), full_name VARCHAR(64))").Error; err != nil {
		t.Fatal(err)
	}

	// Bound pool checkout as well as GET_LOCK. A second checkout would
	// otherwise hang the whole suite on a local database with one slot.
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	pool.SetMaxOpenConns(1)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	db = db.WithContext(ctx)
	ch := cache.New(cache.NoExpiration, 0)
	resolver := database.NewResolver(database.NewConnections(audit, db, nil), nil, nil, ch)
	controller := NewAchievementEditorController(resolver, auditlog.NewUserEvent(resolver, ch))
	e := echo.New()
	for _, route := range controller.Routes() {
		e.Add(route.Method(), "/"+route.Route(), route.Handler(), route.Middlewares()...)
	}
	return db, e
}

func achievementAPICall(t *testing.T, e *echo.Echo, method, path string, body any, want int, out any) {
	t.Helper()
	achievementAPICallForConnection(t, e, "0", method, path, body, want, out)
}

func achievementAPICallForConnection(t *testing.T, e *echo.Echo, id, method, path string, body any, want int, out any) {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(data))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(achievementConnectionHeader, id)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	if rec.Code != want {
		t.Fatalf("%s %s got %d, want %d: %s", method, path, rec.Code, want, rec.Body)
	}
	if out != nil {
		if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
}

type achievementTestSnapshot struct {
	Definition achievementEditorGraph
	Revision   string
}

func TestAchievementEditorGrantAndSnapshotIntegration(t *testing.T) {
	db, e := newAchievementEditorTestAPI(t)
	const path = "/achievement-editor/definition"
	const reason = "Review grant order and catalog membership"
	graph := validAchievementEditorGraph()
	graph.Enabled = false
	graph.Rewards = []achievementEditorReward{{Sequence: 5, RewardType: 2, Amount: " 1 ", Enabled: true}}
	var created, imported, saved, cloned achievementTestSnapshot
	achievementAPICall(t, e, "PUT", path, echo.Map{"definition": graph, "reason": reason}, 201, &created)
	if created.Revision == "" || len(created.Definition.Rewards) != 1 || created.Definition.Rewards[0].RewardID != "1" || created.Definition.Rewards[0].Amount != "1" {
		t.Fatalf("missing saved IDs or amounts: %+v", created)
	}
	for _, query := range []string{
		"INSERT INTO reward_sets (reward_set_id,title,enabled) VALUES (11,'Choice',1)",
		"INSERT INTO reward_sources (source_type,source_id,reward_set_id,enabled) VALUES (1,1,11,1)",
		"INSERT INTO reward_options (reward_set_id,option_id,sequence,label,enabled) VALUES (11,1,1,'AA',1)",
		"INSERT INTO reward_option_entries (reward_set_id,option_id,sequence,reward_id) VALUES (11,1,42,1)",
	} {
		if err := db.Exec(query).Error; err != nil {
			t.Fatal(err)
		}
	}
	achievementAPICall(t, e, "GET", path+"/1", nil, 200, &imported)
	graph = imported.Definition
	graph.Name = "Updated title"
	graph.Components[0].Criteria[0].TargetValue = "050"
	graph.RewardSet.Mappings[0].RewardID = "0001"
	body := echo.Map{"definition": graph, "reason": reason, "expected_revision": imported.Revision}
	achievementAPICall(t, e, "PATCH", path+"/1", body, 200, &saved)
	achievementAPICall(t, e, "PATCH", path+"/1", body, 409, nil)
	clone := echo.Map{"new_id": 2, "reason": reason, "expected_revision": saved.Revision, "confirmation": "CLONE 1"}
	achievementAPICall(t, e, "PUT", path+"/1/clone", clone, 201, &cloned)
	for _, result := range []achievementTestSnapshot{saved, cloned} {
		g := result.Definition
		if len(g.Rewards) != 1 || !g.Rewards[0].AlsoAutomatic || g.Rewards[0].Sequence != 5 || g.RewardSet == nil || len(g.RewardSet.Mappings) != 1 || g.RewardSet.Mappings[0].Sequence != 42 || g.RewardSet.Mappings[0].RewardID != g.Rewards[0].RewardID {
			t.Fatalf("lost an automatic or selectable grant: %+v", g)
		}
		current, err := newAchievementEditorRepository(db).readDefinition(g.ID)
		if err != nil {
			t.Fatal(err)
		}
		if revision, err := achievementEditorDefinitionRevision(current); err != nil || revision != result.Revision {
			t.Fatalf("returned a different revision: %s, %v", revision, err)
		}
	}
	if saved.Definition.Rewards[0].RewardID == cloned.Definition.Rewards[0].RewardID {
		t.Fatal("clone reused the source's grant")
	}
	var history operationalEditorAuditPage
	achievementAPICall(t, e, "GET", "/achievement-editor/audit?achievement_id=2", nil, 200, &history)
	if len(history.Data) != 1 || history.Data[0].EventName != achievementEditorEventDefinitionClone {
		t.Fatalf("clone history: %+v", history)
	}
	achievementAPICall(t, e, "DELETE", path+"/2", echo.Map{"confirmation": "DELETE 2", "expected_revision": cloned.Revision, "reason": reason}, 200, nil)
	achievementAPICall(t, e, "PUT", path+"/1/clone", clone, 409, nil)
	// A failure reading the save response must also roll back the write.
	_, err := saveAchievementEditorSnapshot(db, 404, func(tx *gorm.DB) error {
		return tx.Exec("UPDATE achievements SET name='should rollback' WHERE id=1").Error
	}, (*achievementEditorRepository).loadDefinition, achievementEditorDefinitionRevision)
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("readback should fail: %v", err)
	}
	var name string
	if err := db.Raw("SELECT name FROM achievements WHERE id=1").Scan(&name).Error; err != nil || name != saved.Definition.Name {
		t.Fatalf("failed readback committed: %q, %v", name, err)
	}
}

func TestAchievementEditorStateSafetyIntegration(t *testing.T) {
	db, e := newAchievementEditorTestAPI(t)
	const path = "/character-achievement-editor/character/19"
	exec := func(query string) {
		t.Helper()
		if err := db.Exec(query).Error; err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO achievements (id, name, description, enabled, version) VALUES (1, 'Level test', '', 1, 0)")
	exec("INSERT INTO achievement_components (achievement_id, component_type, component_id, name, description) VALUES (1,0,100,'Reach a level','')")
	exec("INSERT INTO achievement_criteria (achievement_id,component_type,component_id,required_count,enabled) VALUES (1,0,100,30,1)")
	revision := func() string {
		t.Helper()
		var page achievementEditorCharacterDetailPage
		achievementAPICall(t, e, "GET", path, nil, 200, &page)
		if len(page.Detail.Definitions) != 1 || page.Detail.Definitions[0].StateRevision == "" {
			t.Fatalf("missing reset revision: %+v", page)
		}
		return page.Detail.Definitions[0].StateRevision
	}
	submit := func(method, action, confirmation string, body echo.Map, status int) {
		t.Helper()
		body["character_confirmation"] = "Offline"
		body["confirmation"] = confirmation
		body["reason"] = "Reviewed the character's durable state"
		body["achievement_id"] = 1
		body["expected_version"] = 0
		achievementAPICall(t, e, method, path+"/"+action, body, status, nil)
	}
	progress := echo.Map{"component_type": 0, "component_id": 100, "expected_current_count": "0"}
	submit("PATCH", "progress", "PROGRESS 1", progress, 422)
	progress["current_count"] = nil
	submit("PATCH", "progress", "PROGRESS 1", progress, 422)
	progress["current_count"] = 22
	submit("PATCH", "progress", "PROGRESS 1", progress, 200)
	reset := echo.Map{"expected_state_revision": revision()}
	progress["expected_current_count"] = "22"
	progress["current_count"] = 0
	submit("PATCH", "progress", "PROGRESS 1", progress, 200)
	submit("PATCH", "reset", "RESET 1", reset, 409)
	exec("INSERT INTO character_achievement_pending_updates (update_id,character_id,source_target_type,source_target_id,operation,achievement_id,status,created_at) VALUES (101,19,1,1,1,1,2,1),(102,19,1,1,1,1,2,1),(103,19,1,1,1,1,0,1)")
	reset["expected_state_revision"] = revision()
	reset["acknowledge_stale_processing_lease"] = true
	reset["reviewed_processing_ids"] = []string{"101"}
	submit("PATCH", "reset", "RESET 1", reset, 409)
	if reset["expected_state_revision"] != revision() {
		t.Fatal("unreviewed reset changed character state")
	}
	reset["reviewed_processing_ids"] = []string{"101", "102"}
	discard := echo.Map{"update_id": "103", "action": "discard"}
	submit("DELETE", "update", "DISCARD UPDATE 103", discard, 422)
	discard["expected_status"] = 0
	submit("DELETE", "update", "DISCARD UPDATE 103", discard, 422)
	discard["expected_attempt_count"] = 0
	submit("DELETE", "update", "DISCARD UPDATE 103", discard, 200)
	submit("PATCH", "reset", "RESET 1", reset, 409)
	reset["expected_state_revision"] = revision()
	submit("PATCH", "reset", "RESET 1", reset, 200)
	exec("INSERT INTO rewards (reward_id, reward_type, amount, enabled) VALUES (11,2,1,1),(12,2,1,1)")
	exec("INSERT INTO reward_source_entries (source_type,source_id,sequence,reward_id) VALUES(1,1,1,11)")
	exec("INSERT INTO reward_sets (reward_set_id,title,enabled) VALUES (9,'Choice',1)")
	exec("INSERT INTO reward_sources (source_type,source_id,reward_set_id,enabled) VALUES(1,1,9,1)")
	exec("INSERT INTO reward_options (reward_set_id,option_id,sequence,label,enabled) VALUES (9,1,1,'AA',1)")
	exec("INSERT INTO reward_option_entries (reward_set_id,option_id,sequence,reward_id) VALUES (9,1,1,12)")
	exec("INSERT INTO character_achievement_rewards (character_id,achievement_id,reward_id,status) VALUES (19,1,11,0),(19,1,12,0)")
	exec("INSERT INTO character_achievement_reward_selections (character_id,achievement_id,reward_set_id,selected_option_id,status) VALUES (19,1,9,1,0)")
	for _, test := range []struct {
		route, phrase string
		body          echo.Map
	}{
		{"reward/retry", "RETRY REWARD 11", echo.Map{"reward_id": "11"}},
		{"selection/retry", "RETRY SELECTION 9", echo.Map{"reward_set_id": 9}},
	} {
		test.body["acknowledge_duplicate_risk"] = true
		submit("PATCH", test.route, test.phrase, test.body, 422)
		test.body["expected_status"] = 0
		submit("PATCH", test.route, test.phrase, test.body, 200)
	}
	reset = echo.Map{"expected_state_revision": revision(), "clear_reward_history": true, "acknowledge_regrant_risk": true}
	exec("UPDATE character_achievement_rewards SET attempt_count=2 WHERE reward_id=11")
	submit("PATCH", "reset", "RESET REWARDS 1", reset, 409)
	reset["expected_state_revision"] = revision()
	exec("DELETE FROM achievements WHERE id=1")
	submit("PATCH", "reset", "RESET REWARDS 1", reset, 409)
	reset["expected_state_revision"] = revision()
	submit("PATCH", "reset", "RESET REWARDS 1", reset, 200)
	for _, table := range achievementEditorDurableCharacterStateTables {
		var count int64
		if err := db.Table(table).Count(&count).Error; err != nil || count != 0 {
			t.Fatalf("orphan recovery left %d rows in %s: %v", count, table, err)
		}
	}
}

func TestAchievementEditorOrphanEdgesAndStatePrivacyIntegration(t *testing.T) {
	db, e := newAchievementEditorTestAPI(t)
	for _, query := range []string{
		"INSERT INTO achievements (id,name,description,enabled) VALUES (1,'First','',1),(2,'Second','',1)",
		"INSERT INTO achievement_criteria (achievement_id,component_type,component_id,event_type,target_id,enabled) VALUES (2,0,100,11,1,1)",
		"INSERT INTO achievement_components (achievement_id,component_type,component_id,name,description) VALUES (2,1,100,'Different type','')",
	} {
		if err := db.Exec(query).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, want := range []int{0, 1} {
		if want == 1 {
			if err := db.Exec("INSERT INTO achievement_components (achievement_id,component_type,component_id,name,description) VALUES (2,0,100,'Restored','')").Error; err != nil {
				t.Fatal(err)
			}
		}
		context, err := buildAchievementEditorValidationContext(db, validAchievementEditorGraph(), true)
		if err != nil || len(context.DependencyEdges[2]) != want {
			t.Fatalf("dependency count for restored=%d: %v, %v", want, context.DependencyEdges, err)
		}
	}
	if err := db.Exec("DROP TABLE character_achievement_pending_updates").Error; err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/achievement-editor/definition", "/achievement-editor/definition/1/clone"} {
		var result struct {
			Details struct{ Character achievementEditorSchemaArea }
		}
		achievementAPICall(t, e, "PUT", path, echo.Map{}, 503, &result)
		state := result.Details.Character
		if state.Ready || state.Database != "" || len(state.Tables) != 0 || len(state.Issues) != 0 {
			t.Fatalf("character diagnostics exposed to an author: %+v", state)
		}
	}
	var result achievementEditorSchemaDiagnostics
	achievementAPICall(t, e, "GET", "/character-achievement-editor/schema", nil, 200, &result)
	if result.Ready || len(result.Character.Issues) == 0 {
		t.Fatal("missing administrative diagnostics")
	}
}

// Exercise the remote resolver with independent content and character schemas,
// including a production request made with a draft opened on a different server.
func newSplitAchievementTestAPI(t *testing.T, f editorConnections, state *gorm.DB) *echo.Echo {
	t.Helper()
	if err := f.spire.Migrator().CreateTable(&database.AchievementRetirement{}); err != nil {
		t.Fatal(err)
	}
	t.Setenv("APP_ENV", "production")
	t.Setenv("MYSQL_MAX_OPEN_CONNECTIONS", "1")
	conn := f.activate(17, state.Migrator().CurrentDatabase())
	remote := &conn.ServerDatabaseConnection
	remote.ContentDbName = f.content.Migrator().CurrentDatabase()
	remote.ContentDbHost, remote.ContentDbPort = remote.DbHost, remote.DbPort
	remote.ContentDbUsername, remote.ContentDbPassword = remote.DbUsername, remote.DbPassword
	f.cache.Set(fmt.Sprintf("active-user-db-connection-%d", f.user.ID), conn, cache.NoExpiration)
	for _, model := range []models.Modelable{achievementEditorContentModel{}, models.CharacterDatum{}} {
		db := f.resolver.BoundDatabase(model, f.user, conn)
		if db == nil {
			t.Fatal("could not open split test database")
		}
		pool, err := db.DB()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = pool.Close() })
	}
	controller := NewAchievementEditorController(f.resolver, auditlog.NewUserEvent(f.resolver, f.cache))
	e := echo.New()
	e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			c.Set("user", f.user)
			request.SetAuthorizedConnectionID(c, f.resolver.GetUserConnection(f.user).ServerDatabaseConnectionId)
			return next(c)
		}
	})
	for _, route := range controller.Routes() {
		e.Add(route.Method(), "/"+route.Route(), route.Handler(), route.Middlewares()...)
	}
	return e
}

func TestAchievementEditorSplitDatabaseIntegration(t *testing.T) {
	state := newAchievementEditorTestDatabase(t)
	t.Setenv("SPIRE_ZONE_COPY_TEST_DSN", os.Getenv("SPIRE_ACHIEVEMENT_IT_MYSQL"))
	f := newEditorConnections(t)
	e := newSplitAchievementTestAPI(t, f, state)
	call := func(method, path string, data any, want int, out any) {
		t.Helper()
		achievementAPICallForConnection(t, e, "17", method, path, data, want, out)
	}
	const discovery = "/character-achievement-editor/schema"
	const definition = "/achievement-editor/definition"
	const character = "/character-achievement-editor/character/19"
	var schema achievementEditorSchemaDiagnostics
	call("GET", discovery, nil, 200, &schema)
	if schema.Ready || schema.ConnectionID != 17 {
		t.Fatal("legacy server reported support or wrong connection")
	}
	installAchievementTestTables(t, f.content, state)
	call("GET", discovery+"?refresh=1", nil, 200, &schema)
	if !schema.Ready || !schema.Content.Ready || !schema.Character.Ready || schema.ConnectionID != 17 {
		t.Fatalf("split schema rejected: %+v", schema)
	}
	graph := validAchievementEditorGraph()
	graph.Enabled = false
	var snapshot achievementTestSnapshot
	call("PUT", definition, echo.Map{"definition": graph, "reason": "Create on content database"}, 201, &snapshot)
	if snapshot.Revision == "" || snapshot.Definition.ID != 1 {
		t.Fatal("missing content snapshot")
	}
	graph = snapshot.Definition
	graph.Enabled = true
	call("PATCH", definition+"/1", echo.Map{"definition": graph, "reason": "Publish approved definition", "expected_version": graph.Version, "expected_revision": snapshot.Revision}, 200, &snapshot)
	call("PATCH", character+"/progress", echo.Map{
		"achievement_id": 1, "component_type": 0, "component_id": 100, "expected_version": graph.Version,
		"expected_current_count": "0", "current_count": 1, "character_confirmation": "Offline", "confirmation": "PROGRESS 1", "reason": "Repair missing progress",
	}, 200, nil)
	var page achievementEditorCharacterDetailPage
	call("GET", character, nil, 200, &page)
	if len(page.Detail.Progress) != 1 || len(page.Detail.Definitions) != 1 || page.Detail.Definitions[0].StateRevision == "" {
		t.Fatalf("incorrect split state: %+v", page.Detail)
	}
	reset := echo.Map{"achievement_id": 1, "expected_version": graph.Version, "expected_state_revision": page.Detail.Definitions[0].StateRevision,
		"character_confirmation": "Offline", "confirmation": "RESET 1", "reason": "Reset reviewed progress"}
	f.activate(18, f.spire.Migrator().CurrentDatabase())
	call("PATCH", character+"/reset", reset, 409, nil)
	call("GET", discovery, nil, 409, nil)
	call("PUT", definition, echo.Map{"definition": graph, "reason": "Wrong server"}, 409, nil)
	var count int64
	if err := state.Table("character_achievement_progress").Where("character_id=19 AND achievement_id=1 AND current_count=1").Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("stale draft changed character state: count=%d, %v", count, err)
	}
	if err := f.spire.Table("spire_user_event_log").Where("server_database_connection_id=17").Count(&count).Error; err != nil || count != 3 {
		t.Fatalf("expected three bound audits: count=%d, %v", count, err)
	}
	if err := f.spire.Table("spire_user_event_log").Where("server_database_connection_id<>17").Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("audit went to a different server: count=%d, %v", count, err)
	}
}

func TestAchievementResetBlocksLateQueueInsertIntegration(t *testing.T) {
	db, e := newAchievementEditorTestAPI(t)
	// Test an initially empty queue, where locking existing records alone
	// would still permit a new update to be deleted without review.
	if err := db.Exec("INSERT INTO achievements(id,name,description,enabled) VALUES (1,'Guarded','',1)").Error; err != nil {
		t.Fatal(err)
	}
	var page achievementEditorCharacterDetailPage
	achievementAPICall(t, e, "GET", "/character-achievement-editor/character/19", nil, 200, &page)
	if len(page.Detail.Definitions) != 1 {
		t.Fatal("missing achievement")
	}
	req := achievementEditorResetRequest{ExpectedStateRevision: page.Detail.Definitions[0].StateRevision}
	req.AchievementID = 1
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	pool.SetMaxOpenConns(2)
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	writer, err := pool.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Close()
	if _, err := writer.ExecContext(ctx, "SET SESSION innodb_lock_wait_timeout=1"); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED").Error; err != nil {
		t.Fatal(err)
	}
	const insert = "INSERT INTO character_achievement_pending_updates (update_id,character_id,source_target_type,source_target_id,operation,achievement_id,status,created_at) VALUES (123,19,1,1,1,1,0,1)"
	err = achievementEditorWithAdvisoryLock(db, achievementEditorAuthoringLock, 1, func(content *gorm.DB) error {
		return withCharacterAchievementEditorLock(db, content, 19, "Offline", func(tx, _ *gorm.DB) error {
			if err := verifyAchievementReset(tx, 19, false, req); err != nil {
				return err
			}
			_, err := writer.ExecContext(ctx, insert)
			var sqlErr *driver.MySQLError
			if !errors.As(err, &sqlErr) || sqlErr.Number != 1205 {
				return fmt.Errorf("late insert should wait on reset, got %v", err)
			}
			return nil
		})
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := writer.ExecContext(ctx, insert); err != nil {
		t.Fatalf("writer could not proceed after reset: %v", err)
	}
}

func TestAchievementRetirementFailureRollsBackDeleteIntegration(t *testing.T) {
	state := newAchievementEditorTestDatabase(t)
	t.Setenv("SPIRE_ZONE_COPY_TEST_DSN", os.Getenv("SPIRE_ACHIEVEMENT_IT_MYSQL"))
	f := newEditorConnections(t)
	e := newSplitAchievementTestAPI(t, f, state)
	installAchievementTestTables(t, f.content, state)
	graph := validAchievementEditorGraph()
	graph.Enabled = false
	var created, retained achievementTestSnapshot
	const path = "/achievement-editor/definition"
	const reason = "Retire an obsolete achievement"
	achievementAPICallForConnection(t, e, "17", "PUT", path, echo.Map{"definition": graph, "reason": reason}, 201, &created)
	if err := f.spire.Exec("CREATE TRIGGER block_retirement BEFORE INSERT ON spire_achievement_retirements FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='private database diagnostic'").Error; err != nil {
		t.Fatal(err)
	}
	body := echo.Map{"confirmation": "DELETE 1", "expected_revision": created.Revision, "reason": reason}
	var problem struct{ Error string }
	achievementAPICallForConnection(t, e, "17", "DELETE", path+"/1", body, 500, &problem)
	if problem.Error == "" || strings.Contains(problem.Error, "private database diagnostic") {
		t.Fatalf("leaked storage details: %s", problem.Error)
	}
	achievementAPICallForConnection(t, e, "17", "GET", path+"/1", nil, 200, &retained)
	if created.Revision != retained.Revision {
		t.Fatal("partial delete after retirement failure")
	}
	if err := f.spire.Exec("DROP TRIGGER block_retirement").Error; err != nil {
		t.Fatal(err)
	}
	achievementAPICallForConnection(t, e, "17", "DELETE", path+"/1", body, 200, nil)
	if err := f.spire.Exec("DELETE FROM spire_user_event_log WHERE server_database_connection_id=17").Error; err != nil {
		t.Fatal(err)
	}
	achievementAPICallForConnection(t, e, "17", "PUT", path, echo.Map{"definition": graph, "reason": reason}, 409, nil)
}
