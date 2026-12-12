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
	for _, want := range []int{http.StatusOK, http.StatusConflict} {
		resp := httptest.NewRecorder()
		e.ServeHTTP(resp, httptest.NewRequest(http.MethodPatch, "/test", nil))
		if resp.Code != want {
			t.Fatalf("got %d, want %d: %s", resp.Code, want, resp.Body)
		}
	}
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
	for _, sql := range []string{
		"CREATE TABLE achievements (id INT PRIMARY KEY, version INT, enabled INT)",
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
	err := achievementEditorWithAdvisoryLock(db, lockName, 1, func(locked *gorm.DB) error {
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
			e.ServeHTTP(resp, httptest.NewRequest(route.Method(), path+"?refresh=1", nil))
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
