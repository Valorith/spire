package eqemuserver

import (
	"context"
	"os"
	"testing"

	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/eqemuserverconfig"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/iancoleman/strcase"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
)

// Use the same MySQL dialector as boot and Resolver, without opening a socket.
func liveTestPool(t *testing.T, dsn string) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(mysql.New(mysql.Config{DSN: dsn, SkipInitializeWithVersion: true}),
		&gorm.Config{DisableAutomaticPing: true})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pool.Close() })
	return db
}

func TestLiveDefaultPoolBinding(t *testing.T) {
	pool := liveTestPool(t, "spire:pass/@word@tcp(db.example:3306)/game?charset=utf8mb4&parseTime=True&loc=Local")
	a := Controller{db: database.NewResolver(database.NewConnections(nil, pool, nil), nil, nil, nil)}
	var conn models.UserServerDatabaseConnection
	game := eqemuserverconfig.DatabaseConfig{Host: "DB.example", Port: "03306", Db: "game"}
	if !a.matchesLiveDatabases(&game, nil, conn) || !a.matchesLiveDatabases(&game, &game, conn) {
		t.Fatal("matching default game pool rejected")
	}
	if a.matchesLiveDatabases(nil, nil, conn) || (&Controller{}).matchesLiveDatabases(&game, nil, conn) {
		t.Fatal("missing config or resolver accepted")
	}
	for _, changed := range []eqemuserverconfig.DatabaseConfig{
		{Host: "other.example", Port: "3306", Db: "game"},
		{Host: "db.example", Port: "3307", Db: "game"},
		{Host: "db.example", Port: "3306", Db: "GAME"},
		{Host: "db.example", Port: "3306"},
		{Port: "3306", Db: "game"},
		{Host: "db.example", Port: "0", Db: "game"},
		{Host: "db.example", Port: "65536", Db: "game"},
	} {
		if a.matchesLiveDatabases(&changed, nil, conn) || a.matchesLiveDatabases(&game, &changed, conn) {
			t.Errorf("default pool accepted a changed game or split content target %v", changed)
		}
	}
}

func TestLiveSavedDatabaseBinding(t *testing.T) {
	var a Controller
	game := &eqemuserverconfig.DatabaseConfig{Host: "game.example", Port: "3306", Db: "game"}
	split := &eqemuserverconfig.DatabaseConfig{Host: "content.example", Port: "3307", Db: "content"}
	conn := models.UserServerDatabaseConnection{ServerDatabaseConnectionId: 7,
		ServerDatabaseConnection: models.ServerDatabaseConnection{ID: 7, DbHost: game.Host, DbPort: game.Port, DbName: game.Db}}
	db := &conn.ServerDatabaseConnection
	check := func(implicit, repeated, separate bool) {
		t.Helper()
		if a.matchesLiveDatabases(game, nil, conn) != implicit ||
			a.matchesLiveDatabases(game, game, conn) != repeated ||
			a.matchesLiveDatabases(game, split, conn) != separate {
			t.Fatal("saved connection did not match the effective game and content databases")
		}
	}
	check(true, true, false)
	db.ContentDbHost, db.ContentDbPort, db.ContentDbName = split.Host, split.Port, split.Db
	check(true, true, false) // no content username, so the resolver still uses game
	db.ContentDbUsername = "spire"
	check(false, false, true)
	db.ContentDbPort = "3306"
	check(false, false, false)
	db.ContentDbHost, db.ContentDbPort, db.ContentDbName = game.Host, game.Port, game.Db
	check(true, true, false)
	db.DbHost = "wrong.example"
	check(false, false, false)
}

func TestLiveNamedPoolBinding(t *testing.T) {
	game := liveTestPool(t, "spire@tcp(127.0.0.1:13306)/game")
	content := liveTestPool(t, "spire@tcp([::1]:13307)/content")
	conn := models.UserServerDatabaseConnection{ServerDatabaseConnectionId: 7,
		ServerDatabaseConnection: models.ServerDatabaseConnection{
			ID: 7, DbHost: "127.0.0.1", DbPort: "13306", DbName: "game",
			ContentDbUsername: "spire", ContentDbHost: "[::1]", ContentDbPort: "13307", ContentDbName: "content",
		}}
	if !matchesLivePools(game, content, conn) {
		t.Fatal("matching named pools rejected")
	}
	if matchesLivePools(game, game, conn) || matchesLivePools(content, content, conn) {
		t.Fatal("accepted a stale game or content pool for the same connection ID")
	}
	conn.ServerDatabaseConnection.ContentDbUsername = ""
	if !matchesLivePools(game, game, conn) || matchesLivePools(game, content, conn) {
		t.Fatal("removing content credentials did not require both pools to use game")
	}
	// An explicit connection overrides the dialector's DSN. Its destination
	// cannot be inferred from that string even when it looks like a match.
	override, err := gorm.Open(mysql.New(mysql.Config{
		DSN: "spire@tcp(127.0.0.1:13306)/game", Conn: content.ConnPool, SkipInitializeWithVersion: true,
	}), &gorm.Config{DisableAutomaticPing: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, unknown := range []*gorm.DB{nil, {}, override, liveTestPool(t, "spire@unix(/tmp/mysql.sock)/game")} {
		if matchesLivePools(unknown, game, conn) || matchesLivePools(game, unknown, conn) {
			t.Fatal("accepted an unknown database target")
		}
	}
}

func TestLiveCurrentPermissions(t *testing.T) {
	view := liveGrant{ResourceName: strcase.ToScreamingSnake("Sage Live Positions"), CanRead: 1, CanWrite: 1}
	act := liveGrant{ResourceName: strcase.ToScreamingSnake("Sage Live GM Actions"), CanRead: 1, CanWrite: 1}
	zones := liveGrant{ResourceName: strcase.ToScreamingSnake("Server Zone Servers"), CanRead: 1}
	for _, tc := range []struct {
		name               string
		grants             []liveGrant
		read, write, atlas bool
	}{
		{"no membership", nil, false, false, false},
		{"owner", []liveGrant{{Owner: 2}}, true, true, true},
		{"other owner", []liveGrant{{Owner: 3}}, false, false, false},
		{"positions only", []liveGrant{view}, true, false, false},
		{"actions only", []liveGrant{act}, false, false, false},
		{"both Live grants", []liveGrant{act, view}, true, true, false},
		{"zone list only", []liveGrant{zones}, false, false, false},
		{"positions and zone list", []liveGrant{view, zones}, true, false, true},
		{"zone list write only", []liveGrant{view, {ResourceName: liveZoneListGrant, CanWrite: 1}}, true, false, false},
		{"client list", []liveGrant{view, {ResourceName: "SERVER_PLAYERS_ONLINE", CanRead: 1}}, true, false, false},
		{"all read", []liveGrant{{ResourceName: "ALL", CanRead: 1}}, true, false, true},
		{"all write", []liveGrant{{ResourceName: "ALL", CanWrite: 1}}, false, false, false},
		{"all read and scoped write", []liveGrant{{ResourceName: "ALL", CanRead: 1}, act}, true, true, true},
		{"scoped read and all write", []liveGrant{view, {ResourceName: "ALL", CanWrite: 1}}, true, true, false},
		{"invalid flag", []liveGrant{view, {ResourceName: liveWriteGrant, CanWrite: 2}, {ResourceName: liveZoneListGrant, CanRead: 2}}, true, false, false},
	} {
		want := livePermissions{read: tc.read, write: tc.write, atlas: tc.atlas}
		if got := effectiveLiveGrants(2, tc.grants); got != want {
			t.Errorf("%s: got %+v, want %+v", tc.name, got, want)
		}
	}
	if got := liveGrants(context.Background(), nil, 2, models.UserServerDatabaseConnection{}, false); got != (livePermissions{}) {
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
	check := func(view, act, atlas bool) {
		t.Helper()
		want := livePermissions{read: view, write: act, atlas: atlas}
		if got := liveGrants(context.Background(), db, 2, conn, false); got != want {
			t.Fatalf("expected %+v, got %+v", want, got)
		}
	}
	check(true, true, true)
	exec("INSERT INTO spire_user_server_database_connections VALUES (99,2,7,1,NULL)")
	check(false, false, false)
	conn = models.UserServerDatabaseConnection{ID: 99, UserId: 2, ServerDatabaseConnectionId: 7, Active: 1,
		ServerDatabaseConnection: models.ServerDatabaseConnection{ID: 7, DbHost: "localhost", DbPort: "3306", DbName: "game"}}
	check(false, false, false) // local admin needs grants on a selected connection
	exec("INSERT INTO spire_user_server_resource_permissions VALUES (1,7,'ALL',1,1),(2,8,'ALL',1,1),(2,7,'SAGE_LIVE_POSITIONS',1,0),(2,7,'SAGE_LIVE_GM_ACTIONS',0,1)")
	check(true, true, false)
	exec("INSERT INTO spire_user_server_resource_permissions VALUES (2,7,'SERVER_ZONE_SERVERS',1,0)")
	check(true, true, true)
	exec("UPDATE spire_user_server_resource_permissions SET can_read = 0 WHERE resource_name = 'SERVER_ZONE_SERVERS'")
	check(true, true, false)
	// Concurrent switches may leave two active memberships. Never use a
	// cached selection until only one remains, even if it is pinned.
	exec("INSERT INTO spire_user_server_database_connections VALUES (100,2,8,1,NULL),(101,1,7,1,NULL)")
	check(false, false, false)
	if got := liveGrants(context.Background(), db, 2, conn, true); got != (livePermissions{}) {
		t.Fatal("ambiguous selection retained pinned access")
	}
	exec("UPDATE spire_user_server_database_connections SET deleted_at = NOW() WHERE id = 100")
	check(true, true, false)
	exec("DELETE FROM spire_user_server_resource_permissions WHERE resource_name = 'SAGE_LIVE_GM_ACTIONS'")
	check(true, false, false)
	exec("UPDATE spire_server_database_connections SET created_by = 2")
	check(true, true, true)
	exec("UPDATE spire_users SET is_admin = 0 WHERE id=2")
	check(false, false, false)
	if got := liveGrants(context.Background(), db, 2, conn, true); !got.read || !got.write || !got.atlas {
		t.Fatal("owner of the explicitly pinned connection lost access")
	}
	exec("UPDATE spire_users SET is_admin = 1 WHERE id=2")
	exec("UPDATE spire_server_database_connections SET db_name = 'GAME'")
	check(false, false, false)
	exec("UPDATE spire_server_database_connections SET db_name = 'game', content_db_username = 'test', content_db_host = 'localhost', content_db_port = '3306', content_db_name = 'content'")
	check(false, false, false)
	target := &conn.ServerDatabaseConnection
	target.ContentDbUsername, target.ContentDbHost, target.ContentDbPort, target.ContentDbName = "test", "localhost", "3306", "content"
	check(true, true, true)
	exec("UPDATE spire_server_database_connections SET content_db_host = 'other'")
	check(false, false, false)
	exec("UPDATE spire_server_database_connections SET content_db_host = 'localhost'")
	check(true, true, true)
	exec("UPDATE spire_user_server_database_connections SET active = 0")
	check(false, false, false)
	exec("DELETE FROM spire_user_server_database_connections")
	check(false, false, false)
	conn = models.UserServerDatabaseConnection{}
	exec("UPDATE spire_users SET is_admin = 0")
	check(false, false, false)
}
