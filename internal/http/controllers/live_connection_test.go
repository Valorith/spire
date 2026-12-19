package controllers

import (
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/user"
	"github.com/labstack/echo/v4"
	gocache "github.com/patrickmn/go-cache"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
)

func TestLivePinnedConnectionDeletion(t *testing.T) {
	dsn := os.Getenv("SPIRE_LIVE_TEST_DSN")
	if dsn == "" {
		t.Skip("set SPIRE_LIVE_TEST_DSN to an isolated test database")
	}
	db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	pool.SetMaxOpenConns(1)
	// Shadow every table the real deletion handler can touch.
	tables := []string{"spire_server_database_connections", "spire_user_server_database_connections",
		"spire_user_server_resource_permissions", "spire_user_event_log"}
	for _, table := range tables {
		if err := db.Exec("CREATE TEMPORARY TABLE " + table +
			" (id INT PRIMARY KEY, created_by INT, server_database_connection_id INT, deleted_at DATETIME NULL)").Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Exec("INSERT INTO " + table + " VALUES (7,2,7,NULL),(8,2,8,NULL)").Error; err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("SPIRE_LIVE_CONNECTION_ID", "07")
	cache := gocache.New(time.Minute, 0)
	r := database.NewResolver(database.NewConnections(db, nil, nil), nil, nil, cache)
	cc := ConnectionsController{db: r, spireuser: user.NewUser(r, nil, cache)}
	for _, tc := range []struct {
		id   string
		want int
	}{{"0", http.StatusBadRequest}, {"7", http.StatusConflict}, {"8", http.StatusOK}} {
		rec := httptest.NewRecorder()
		c := echo.New().NewContext(httptest.NewRequest(http.MethodDelete, "/connection/"+tc.id, nil), rec)
		c.SetParamNames("connection")
		c.SetParamValues(tc.id)
		c.Set("user", models.User{ID: 2})
		if err := cc.delete(c); err != nil || rec.Code != tc.want {
			t.Fatalf("deleting connection %s returned %d (%v)", tc.id, rec.Code, err)
		}
	}
	for _, table := range tables {
		var ids []int
		if err := db.Table(table).Where("deleted_at IS NULL").Pluck("id", &ids).Error; err != nil || len(ids) != 1 || ids[0] != 7 {
			t.Fatalf("expected only pinned records in %s, got %v (%v)", table, ids, err)
		}
	}
}

func TestLiveDefaultAuditRequiresAdmin(t *testing.T) {
	t.Setenv("APP_ENV", "production")
	for _, id := range []uint{0, 2} {
		rec := httptest.NewRecorder()
		c := echo.New().NewContext(httptest.NewRequest(http.MethodGet, "/connection/0/audit-log?page=1", nil), rec)
		c.SetParamNames("connection_id")
		c.SetParamValues("0")
		c.Set("user", models.User{ID: id})
		if err := (&ConnectionsController{}).auditLog(c); err != nil || rec.Code != http.StatusForbidden {
			t.Fatalf("unexpected default audit response %d (%v)", rec.Code, err)
		}
	}
}
