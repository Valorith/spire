package controllers

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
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
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
)

func TestAchievementEditorConnectionPreconditions(t *testing.T) {
	for _, tc := range []struct {
		env, method, expected string
		want                  int
	}{
		{"production", http.MethodGet, "", http.StatusForbidden},
		{"production", http.MethodPatch, "0", http.StatusForbidden},
		{"local", http.MethodGet, "", http.StatusNoContent},
		{"local", http.MethodPatch, "", http.StatusPreconditionRequired},
		{"local", http.MethodPatch, "1", http.StatusConflict},
		{"local", http.MethodPatch, "0", http.StatusNoContent},
	} {
		t.Setenv("APP_ENV", tc.env)
		e := echo.New()
		e.Add(tc.method, "/", func(c echo.Context) error { return c.NoContent(http.StatusNoContent) }, (&AchievementEditorController{}).bindConnection)
		req := httptest.NewRequest(tc.method, "/", nil)
		req.Header.Set(achievementConnectionHeader, tc.expected)
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Errorf("%+v returned %d", tc, rec.Code)
		}
	}
}

func TestAchievementEditorConnectionSwitchIntegration(t *testing.T) {
	dsn := os.Getenv("SPIRE_ACHIEVEMENT_IT_MYSQL")
	if dsn == "" {
		t.Skip("set SPIRE_ACHIEVEMENT_IT_MYSQL to a test DSN without a database name")
	}
	// Reuse the zone editor's isolated two-connection fixture.
	t.Setenv("SPIRE_ZONE_COPY_TEST_DSN", dsn)
	f := newEditorConnections(t)
	log := auditlog.NewUserEvent(f.resolver, f.cache)
	controller := NewAchievementEditorController(f.resolver, log)
	original := f.content.Migrator().CurrentDatabase()
	f.activate(17, original)
	e := echo.New()
	e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			c.Set("user", f.user)
			request.SetAuthorizedConnectionID(c, 17)
			return next(c)
		}
	})
	e.PATCH("/test", func(c echo.Context) error {
		f.activate(18, f.spire.Migrator().CurrentDatabase())
		for _, db := range []*gorm.DB{controller.contentDB(c), controller.characterDB(c)} {
			if db == nil || db.Migrator().CurrentDatabase() != original {
				t.Fatal("achievement request followed a connection switch")
			}
			pool, err := db.DB()
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = pool.Close() })
		}
		id, err := writeOperationalEditorAudit(c, log, achievementEditorEventDefinitionUpdate, echo.Map{"achievement_id": 1})
		if err != nil {
			t.Fatal(err)
		}
		var row models.UserEventLog
		if err := f.spire.First(&row, id).Error; err != nil || row.ServerDatabaseConnectionId != 17 || log.ActiveConnectionID(c) != 17 {
			t.Fatalf("misdirected audit entry: %+v, %v", row, err)
		}
		return c.NoContent(http.StatusOK)
	}, controller.bindConnection)
	// A switch inside the first request keeps its original databases. A
	// switch between authorization and binding must reject the next request.
	for _, tc := range []struct {
		id   string
		want int
	}{{"18", http.StatusConflict}, {"17", http.StatusOK}, {"17", http.StatusConflict}} {
		resp := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPatch, "/test", nil)
		req.Header.Set(achievementConnectionHeader, tc.id)
		e.ServeHTTP(resp, req)
		if resp.Code != tc.want {
			t.Fatalf("got %d, want %d: %s", resp.Code, tc.want, resp.Body)
		}
	}
}

func TestAchievementEditorAuditAndRetirementIntegration(t *testing.T) {
	dsn := os.Getenv("SPIRE_ACHIEVEMENT_IT_MYSQL")
	if dsn == "" {
		t.Skip("set SPIRE_ACHIEVEMENT_IT_MYSQL to a test DSN without a database name")
	}
	t.Setenv("SPIRE_ZONE_COPY_TEST_DSN", dsn)
	f := newEditorConnections(t)
	controller := NewAchievementEditorController(f.resolver, auditlog.NewUserEvent(f.resolver, f.cache))
	c := echo.New().NewContext(httptest.NewRequest(http.MethodDelete, "/", nil), httptest.NewRecorder())
	request.BindConnection(c, models.UserServerDatabaseConnection{})
	event := achievementEditorEventDefinitionDelete
	check := func(id uint, name, outcome string) {
		t.Helper()
		var row models.UserEventLog
		var data struct {
			Outcome string `json:"outcome"`
		}
		if err := f.spire.First(&row, id).Error; err != nil || row.EventName != name ||
			json.Unmarshal([]byte(row.Data), &data) != nil || data.Outcome != outcome {
			t.Fatalf("audit %d: %+v, %v", id, row, err)
		}
	}
	if err := f.spire.Migrator().CreateTable(&database.AchievementRetirement{}); err != nil {
		t.Fatal(err)
	}
	payload := map[string]interface{}{"achievement_id": 42}
	rejected := errors.New("stale revision")
	id, err := controller.auditedAchievementUpdate(c, event, payload, func() error { return rejected })
	if !errors.Is(err, rejected) {
		t.Fatalf("lost original rejection: %v", err)
	}
	check(id, event+"_FAILED", "failed")
	id, err = controller.auditedAchievementUpdate(c, event, payload, func() error {
		var pending int64
		if err := f.spire.Model(&models.UserEventLog{}).Where("event_name = ?", event+"_PENDING").Count(&pending).Error; err != nil || pending != 1 {
			t.Fatalf("missing pending record: %d, %v", pending, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	check(id, event, "committed")
	if err := controller.retireIdentity(c)(f.content, 42); err != nil {
		t.Fatal(err)
	}
	if err := f.spire.Exec("DELETE FROM spire_user_event_log WHERE server_database_connection_id = 0").Error; err != nil {
		t.Fatal(err)
	}
	// Reconnecting to the same content under a new ID must not undo retirement.
	request.BindConnection(c, models.UserServerDatabaseConnection{ServerDatabaseConnectionId: 17})
	if err := controller.identityGuard(c)(f.content, 42); err == nil || !strings.Contains(err.Error(), "retired") {
		t.Fatalf("accepted a retired ID: %v", err)
	}
	request.BindConnection(c, models.UserServerDatabaseConnection{})
	// A failure after commit cannot advertise a failed write or a successful one.
	id, err = controller.auditedAchievementUpdate(c, event, payload, func() error {
		return f.spire.Exec("CREATE TRIGGER reject_audit BEFORE UPDATE ON spire_user_event_log FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'unavailable'").Error
	})
	if err != nil {
		t.Fatal(err)
	}
	check(id, event+"_PENDING", "pending")
	if err := f.spire.Exec("DROP TRIGGER reject_audit").Error; err != nil {
		t.Fatal(err)
	}
	if err := f.spire.Exec("UPDATE spire_user_event_log SET created_at = ? WHERE id = ?", time.Now().Add(-time.Hour), id).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := controller.auditedAchievementUpdate(c, event, payload, func() error { return rejected }); !errors.Is(err, rejected) {
		t.Fatal(err)
	}
	check(id, event+"_UNCONFIRMED", "unconfirmed")
}

// Use an isolated database, never the server's configured EQEmu database.
func newAchievementEditorTestDatabase(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := os.Getenv("SPIRE_ACHIEVEMENT_IT_MYSQL")
	if dsn == "" {
		t.Skip("set SPIRE_ACHIEVEMENT_IT_MYSQL to a test DSN without a database name")
	}
	cfg, err := driver.ParseDSN(dsn)
	if err != nil || cfg.DBName != "" {
		t.Fatal("expected a test DSN without a database name")
	}
	cfg.ParseTime = true
	open := func() *gorm.DB {
		t.Helper()
		db, err := gorm.Open(mysql.Open(cfg.FormatDSN()), &gorm.Config{})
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
	root := open()
	cfg.DBName = fmt.Sprintf("spire_achievements_it_%d", time.Now().UnixNano())
	if err := root.Exec("CREATE DATABASE " + cfg.DBName).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := root.Exec("DROP DATABASE " + cfg.DBName).Error; err != nil {
			t.Error(err)
		}
	})
	return open()
}

func TestAchievementEditorLockedPolicyIntegration(t *testing.T) {
	db := newAchievementEditorTestDatabase(t)
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	pool.SetMaxOpenConns(1)
	for _, sql := range []string{
		"CREATE TABLE achievements (id INT PRIMARY KEY, version INT, enabled INT)",
		"CREATE TABLE character_data (id INT PRIMARY KEY, account_id INT, name VARCHAR(64), level INT, class INT, ingame INT, last_login INT, deleted_at DATETIME NULL)",
		"INSERT INTO character_data VALUES (19, 1, 'Offline', 40, 2, 0, 0, NULL)",
		"CREATE TABLE achievement_components (achievement_id INT, component_type INT, component_id INT, sequence INT)",
		"CREATE TABLE achievement_criteria (id INT PRIMARY KEY, achievement_id INT, component_type INT, component_id INT, enabled INT, required_count INT)",
		"INSERT INTO achievements VALUES (1, 5, 1)",
		"INSERT INTO achievement_components VALUES (1, 0, 100, 7)",
		"INSERT INTO achievement_criteria VALUES (10, 1, 0, 100, 1, 12), (11, 1, 0, 100, 0, 25)",
	} {
		if err := db.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	lockName := db.Migrator().CurrentDatabase()
	err = achievementEditorWithAdvisoryLock(db, lockName, 1, func(locked *gorm.DB) error {
		// Follow the exact progress handler's policy reads on one connection.
		if _, err := loadAchievementDefinitionPolicyFromDB(locked, 1); err != nil {
			return err
		}
		sequence, required, err := loadAchievementEditorComponentRuntimePolicy(locked, 1, 0, 100)
		if err != nil {
			return err
		}
		if sequence != 7 || required != 12 {
			t.Errorf("got sequence %d, required %d", sequence, required)
		}
		var ownsLock bool
		if err := locked.Raw("SELECT IS_USED_LOCK(?) = CONNECTION_ID()", lockName).Scan(&ownsLock).Error; err != nil || !ownsLock {
			t.Errorf("lost lock during policy reads: %v", err)
		}
		if err := withCharacterAchievementEditorLock(db, locked, 19, "Offline", func(tx, policy *gorm.DB) error {
			if tx != policy || achievementEditorDatabaseForRole(tx, db) != tx {
				t.Fatal("shared pool did not reuse the active transaction")
			}
			_, err := loadAchievementDefinitionPolicyFromDB(policy, 1)
			return err
		}); err != nil {
			return err
		}
		_, err = loadAchievementDefinitionPolicyFromDB(locked, 2)
		return err
	})
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("expected only the missing definition to fail: %v", err)
	}
	var released bool
	if err := db.Raw("SELECT IS_FREE_LOCK(?)", lockName).Scan(&released).Error; err != nil || !released {
		t.Fatalf("failed policy read left the lock held: %v", err)
	}
}

func TestAchievementEditorLegacyServerIntegration(t *testing.T) {
	db := newAchievementEditorTestDatabase(t)
	if err := db.Exec("CREATE TABLE character_data (id INT PRIMARY KEY, name VARCHAR(64))").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("INSERT INTO character_data VALUES (1, 'Unchanged')").Error; err != nil {
		t.Fatal(err)
	}
	resolver := database.NewResolver(database.NewConnections(nil, db, nil), nil, nil, nil)
	controller := NewAchievementEditorController(resolver, nil)
	e := echo.New()
	for _, route := range controller.Routes() {
		e.Add(route.Method(), "/"+route.Route(), route.Handler(), route.Middlewares()...)
	}
	for _, partial := range []bool{false, true} {
		if partial {
			if err := db.Exec("CREATE TABLE achievements (id INT PRIMARY KEY)").Error; err != nil {
				t.Fatal(err)
			}
		}
		for _, route := range controller.Routes() {
			path := "/" + strings.NewReplacer(":id", "1", ":kind", "items").Replace(route.Route())
			if strings.HasSuffix(path, "/metadata") || strings.HasSuffix(path, "/audit") {
				continue // These endpoints do not require achievement tables.
			}
			resp := httptest.NewRecorder()
			req := httptest.NewRequest(route.Method(), path+"?refresh=1", nil)
			req.Header.Set(achievementConnectionHeader, "0")
			e.ServeHTTP(resp, req)
			if strings.HasSuffix(path, "/schema") {
				var result achievementEditorSchemaDiagnostics
				if resp.Code != http.StatusOK || json.Unmarshal(resp.Body.Bytes(), &result) != nil ||
					result.Ready || len(result.Content.Issues) == 0 || result.Content.Tables["achievements"].Present != partial {
					t.Fatalf("incorrect schema for partial=%t on %s: %d %s", partial, path, resp.Code, resp.Body)
				}
			} else if resp.Code != http.StatusServiceUnavailable || !strings.Contains(resp.Body.String(), `"field":"schema"`) {
				t.Errorf("%s %s accessed unavailable data: %d %s", route.Method(), path, resp.Code, resp.Body)
			}
		}
	}
	var tables int
	if err := db.Raw("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE()").Scan(&tables).Error; err != nil || tables != 2 {
		t.Fatalf("unexpected schema changes: %d tables, %v", tables, err)
	}
	var name string
	if err := db.Raw("SELECT name FROM character_data WHERE id = 1").Scan(&name).Error; err != nil || name != "Unchanged" {
		t.Fatalf("existing character not preserved: %q, %v", name, err)
	}
}
