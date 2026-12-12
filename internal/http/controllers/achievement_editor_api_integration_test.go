package controllers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/EQEmuTools/spire/internal/auditlog"
	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
	"github.com/patrickmn/go-cache"
	"gorm.io/gorm"
)

func newAchievementEditorTestAPI(t *testing.T) (*gorm.DB, *echo.Echo) {
	t.Helper()
	db, audit := newAchievementEditorTestDatabase(t), newAchievementEditorTestDatabase(t)
	t.Setenv("APP_ENV", "testing")
	t.Setenv("DISCORD_MONITOR_URL", "")
	ddl, err := os.ReadFile("testdata/achievement_editor.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, query := range strings.Split(string(ddl), ";") {
		if strings.TrimSpace(query) != "" {
			if err := db.Exec(query).Error; err != nil {
				t.Fatal(err)
			}
		}
	}
	audit.Config.DisableForeignKeyConstraintWhenMigrating = true
	if err := audit.Migrator().CreateTable(&models.UserEventLog{}); err != nil {
		t.Fatal(err)
	}
	if err := audit.Exec("CREATE TABLE spire_users (id INT PRIMARY KEY, user_name VARCHAR(64), full_name VARCHAR(64))").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("INSERT INTO character_data VALUES (19, 1, 'Offline', 50, 1, 0, 0, NULL)").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("INSERT INTO achievement_categories (id, name, description) VALUES (10, 'Levels', '')").Error; err != nil {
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
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(data))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(achievementConnectionHeader, "0")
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
