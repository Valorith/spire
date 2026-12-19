package eqemuserver

import (
	"context"
	"os"
	"testing"

	"github.com/EQEmuTools/spire/internal/models"
	"github.com/iancoleman/strcase"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
)

func TestLiveCurrentPermissions(t *testing.T) {
	view := liveGrant{ResourceName: strcase.ToScreamingSnake("Sage Live Positions"), CanRead: 1, CanWrite: 1}
	act := liveGrant{ResourceName: strcase.ToScreamingSnake("Sage Live GM Actions"), CanRead: 1, CanWrite: 1}
	for _, tc := range []struct {
		name        string
		grants      []liveGrant
		read, write bool
	}{
		{"no membership", nil, false, false},
		{"owner", []liveGrant{{Owner: 2}}, true, true},
		{"other owner", []liveGrant{{Owner: 3}}, false, false},
		{"positions only", []liveGrant{view}, true, false},
		{"actions only", []liveGrant{act}, false, false},
		{"both", []liveGrant{act, view}, true, true},
		{"all read", []liveGrant{{ResourceName: "ALL", CanRead: 1}}, true, false},
		{"all write", []liveGrant{{ResourceName: "ALL", CanWrite: 1}}, false, false},
		{"all read and scoped write", []liveGrant{{ResourceName: "ALL", CanRead: 1}, act}, true, true},
		{"scoped read and all write", []liveGrant{view, {ResourceName: "ALL", CanWrite: 1}}, true, true},
		{"invalid flag", []liveGrant{view, {ResourceName: liveWriteGrant, CanWrite: 2}}, true, false},
	} {
		if read, write := effectiveLiveGrants(2, tc.grants); read != tc.read || write != tc.write {
			t.Errorf("%s: got read=%v write=%v", tc.name, read, write)
		}
	}
	if read, write := liveGrants(context.Background(), nil, 2, models.UserServerDatabaseConnection{}, false); read || write {
		t.Fatal("granted access without the Spire database")
	}
}

func TestLiveAccessRevocation(t *testing.T) {
	dsn := os.Getenv("SPIRE_LIVE_TEST_DSN")
	if dsn == "" {
		t.Skip("set SPIRE_LIVE_TEST_DSN to a scratch MariaDB database")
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
	// Pin the connection so a lost session cannot fall through to real tables.
	if err := db.Connection(func(tx *gorm.DB) error {
		checkLiveAccessRevocation(t, tx)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func checkLiveAccessRevocation(t *testing.T, db *gorm.DB) {
	exec := func(sql string) {
		t.Helper()
		if err := db.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	exec("CREATE TEMPORARY TABLE spire_users (id INT PRIMARY KEY, is_admin TINYINT, deleted DATETIME)")
	exec(`CREATE TEMPORARY TABLE spire_server_database_connections (
		id INT PRIMARY KEY, created_by INT, deleted_at DATETIME,
		db_host VARCHAR(50), db_port VARCHAR(50), db_name VARCHAR(50),
		content_db_username VARCHAR(50), content_db_host VARCHAR(50), content_db_port VARCHAR(50), content_db_name VARCHAR(50))`)
	exec("CREATE TEMPORARY TABLE spire_user_server_database_connections (id INT PRIMARY KEY, user_id INT, server_database_connection_id INT, active TINYINT, deleted_at DATETIME)")
	exec("CREATE TEMPORARY TABLE spire_user_server_resource_permissions (user_id INT, server_database_connection_id INT, resource_name VARCHAR(64), can_read TINYINT, can_write TINYINT)")
	exec("INSERT INTO spire_users VALUES (1,1,NULL),(2,1,NULL)")
	exec("INSERT INTO spire_server_database_connections VALUES (7,1,NULL,'localhost','3306','game',NULL,NULL,NULL,NULL)")
	// Keep the same cached identity and connection while changing live grants.
	var conn models.UserServerDatabaseConnection
	check := func(view, act bool) {
		t.Helper()
		if read, write := liveGrants(context.Background(), db, 2, conn, false); read != view || write != act {
			t.Fatalf("expected read=%v write=%v, got read=%v write=%v", view, act, read, write)
		}
	}
	check(true, true)
	exec("INSERT INTO spire_user_server_database_connections VALUES (99,2,7,1,NULL)")
	check(false, false)
	conn = models.UserServerDatabaseConnection{ID: 99, UserId: 2, ServerDatabaseConnectionId: 7, Active: 1,
		ServerDatabaseConnection: models.ServerDatabaseConnection{ID: 7, DbHost: "localhost", DbPort: "3306", DbName: "game"}}
	check(false, false) // local admin needs grants on a selected connection
	exec("INSERT INTO spire_user_server_resource_permissions VALUES (1,7,'ALL',1,1),(2,8,'ALL',1,1),(2,7,'SAGE_LIVE_POSITIONS',1,0),(2,7,'SAGE_LIVE_GM_ACTIONS',0,1)")
	check(true, true)
	exec("DELETE FROM spire_user_server_resource_permissions WHERE resource_name = 'SAGE_LIVE_GM_ACTIONS'")
	check(true, false)
	exec("UPDATE spire_server_database_connections SET created_by = 2")
	check(true, true)
	exec("UPDATE spire_users SET is_admin = 0 WHERE id=2")
	check(false, false)
	if read, write := liveGrants(context.Background(), db, 2, conn, true); !read || !write {
		t.Fatal("owner of the explicitly pinned connection lost access")
	}
	exec("UPDATE spire_users SET is_admin = 1 WHERE id=2")
	exec("UPDATE spire_server_database_connections SET db_name = 'GAME'")
	check(false, false)
	exec("UPDATE spire_server_database_connections SET db_name = 'game', content_db_username = 'test', content_db_host = 'localhost', content_db_port = '3306', content_db_name = 'content'")
	check(false, false)
	target := &conn.ServerDatabaseConnection
	target.ContentDbUsername, target.ContentDbHost, target.ContentDbPort, target.ContentDbName = "test", "localhost", "3306", "content"
	check(true, true)
	exec("UPDATE spire_server_database_connections SET content_db_host = 'other'")
	check(false, false)
	exec("UPDATE spire_server_database_connections SET content_db_host = 'localhost'")
	check(true, true)
	exec("UPDATE spire_user_server_database_connections SET active = 0")
	check(false, false)
	exec("DELETE FROM spire_user_server_database_connections")
	check(false, false)
	conn = models.UserServerDatabaseConnection{}
	exec("UPDATE spire_users SET is_admin = 0")
	check(false, false)
}
