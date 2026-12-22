package eqemuserver

import (
	"context"
	"net"
	"strconv"
	"strings"

	"github.com/EQEmuTools/spire/internal/eqemuserverconfig"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/go-sql-driver/mysql"
	gormMysql "gorm.io/driver/mysql"
	"gorm.io/gorm"
)

const (
	liveReadGrant     = "SAGE_LIVE_POSITIONS"
	liveWriteGrant    = "SAGE_LIVE_GM_ACTIONS"
	liveZoneListGrant = "SERVER_ZONE_SERVERS"
)

type liveDBTarget struct {
	host, port, name string
}

func (db liveDBTarget) matches(other liveDBTarget) bool {
	port, err := strconv.ParseUint(db.port, 10, 16)
	// Boot parses the configured port as an integer before building the DSN.
	otherPort, otherErr := strconv.ParseUint(other.port, 10, 16)
	return err == nil && otherErr == nil && port != 0 && port == otherPort &&
		db.host != "" && strings.EqualFold(db.host, other.host) &&
		db.name != "" && db.name == other.name
}

// The resolver keeps its original pools across config reloads and caches named
// pools by ID. Read the DSN used to open the pool, without a database round trip.
func livePoolTarget(db *gorm.DB) liveDBTarget {
	if db == nil || db.Config == nil || db.ConnPool == nil {
		return liveDBTarget{}
	}
	d, ok := db.Dialector.(*gormMysql.Dialector)
	if !ok || d == nil || d.Config == nil || d.Conn != nil || d.DriverName != "mysql" {
		return liveDBTarget{}
	}
	cfg, err := mysql.ParseDSN(d.DSN)
	if err != nil || cfg.Net != "tcp" {
		return liveDBTarget{}
	}
	host, port, err := net.SplitHostPort(cfg.Addr)
	if err != nil {
		return liveDBTarget{}
	}
	// Both pool constructors interpolate the host verbatim into tcp(host:port).
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	return liveDBTarget{host, port, cfg.DBName}
}

func savedLiveTargets(db models.ServerDatabaseConnection) (game, content liveDBTarget) {
	game = liveDBTarget{db.DbHost, db.DbPort, db.DbName}
	content = game
	// Mirror Resolver.openUserDatabase's choice of content credentials.
	if db.ContentDbUsername != "" {
		content = liveDBTarget{db.ContentDbHost, db.ContentDbPort, db.ContentDbName}
	}
	return game, content
}

func (a *Controller) matchesLiveDatabases(game, content *eqemuserverconfig.DatabaseConfig, conn models.UserServerDatabaseConnection) bool {
	if game == nil {
		return false
	}
	worldGame := liveDBTarget{game.Host, game.Port, game.Db}
	worldContent := worldGame
	// World and Zone open a second database when its host is set. Reject
	// partial targets instead of silently treating them as the game database.
	if content != nil && (content.Host != "" || content.Db != "") {
		worldContent = liveDBTarget{content.Host, content.Port, content.Db}
	}
	if conn.ServerDatabaseConnectionId == 0 {
		// Both rule_values and zone come from the default game pool.
		return a.db != nil && worldGame.matches(worldContent) && worldGame.matches(livePoolTarget(a.db.GetEqemuDb()))
	}
	savedGame, savedContent := savedLiveTargets(conn.ServerDatabaseConnection)
	return worldGame.matches(savedGame) && worldContent.matches(savedContent)
}

func matchesLivePools(game, content *gorm.DB, conn models.UserServerDatabaseConnection) bool {
	savedGame, savedContent := savedLiveTargets(conn.ServerDatabaseConnection)
	return savedGame.matches(livePoolTarget(game)) && savedContent.matches(livePoolTarget(content))
}

type liveGrant struct {
	Owner             uint
	ResourceName      string
	CanRead, CanWrite uint8
}

type livePermissions struct {
	read, write, atlas bool
	// The grants could not be read. This is not a denial.
	failed bool
}

// Membership and ACL caches can outlive a Live lease. Recheck the signed-in
// user's current grants on each HTTP request, never on the frame path.
func liveGrants(ctx context.Context, db *gorm.DB, userID uint, conn models.UserServerDatabaseConnection, pinned bool) livePermissions {
	if db == nil || userID == 0 {
		return livePermissions{}
	}
	q := db.WithContext(ctx).Model(&models.User{}).Where("spire_users.id = ?", userID)
	if conn.ServerDatabaseConnectionId == 0 {
		// A cached default connection must never override a new selection.
		var count int64
		err := q.Where(`spire_users.is_admin = 1 AND NOT EXISTS (
			SELECT 1 FROM spire_user_server_database_connections
			WHERE user_id = spire_users.id AND active = 1 AND deleted_at IS NULL
		)`).Count(&count).Error
		admin := err == nil && count == 1
		return livePermissions{read: admin, write: admin, atlas: admin, failed: err != nil}
	}

	// Concurrent switches can briefly leave multiple active memberships.
	// Check uniqueness before filtering by the cached ID, in the same query.
	q = q.Joins(`JOIN (
		SELECT user_id, MIN(id) AS id, MIN(server_database_connection_id) AS server_database_connection_id
		FROM spire_user_server_database_connections
		WHERE user_id = ? AND active = 1 AND deleted_at IS NULL
		GROUP BY user_id HAVING COUNT(*) = 1
	) AS m ON m.user_id = spire_users.id`, userID)

	// An existing connection can be repointed. Its cached database targets
	// must still match the active row, even on a case-insensitive collation.
	target := conn.ServerDatabaseConnection
	q = q.Joins("JOIN spire_server_database_connections AS c ON c.id = m.server_database_connection_id AND c.deleted_at IS NULL").
		Where("m.id = ? AND c.id = ?", conn.ID, conn.ServerDatabaseConnectionId).
		Where("BINARY c.db_host = ? AND BINARY c.db_port = ? AND BINARY c.db_name = ?", target.DbHost, target.DbPort, target.DbName)
	// Anyone can save a connection. Matching database coordinates alone
	// must not turn its creator into a game operator.
	if !pinned {
		q = q.Joins("JOIN spire_users AS owner ON owner.id = c.created_by AND owner.is_admin = 1 AND owner.deleted IS NULL")
	}
	if target.ContentDbUsername == "" {
		q = q.Where("COALESCE(c.content_db_username, '') = ''")
	} else {
		q = q.Where("c.content_db_username <> '' AND BINARY c.content_db_host = ? AND BINARY c.content_db_port = ? AND BINARY c.content_db_name = ?",
			target.ContentDbHost, target.ContentDbPort, target.ContentDbName)
	}

	var grants []liveGrant
	err := q.Select("c.created_by AS owner, p.resource_name, p.can_read, p.can_write").
		Joins(`LEFT JOIN spire_user_server_resource_permissions AS p
			ON p.user_id = m.user_id AND p.server_database_connection_id = c.id AND p.resource_name IN ?`,
			[]string{"ALL", liveReadGrant, liveWriteGrant, liveZoneListGrant}).Find(&grants).Error
	if err != nil {
		return livePermissions{failed: true}
	}
	return effectiveLiveGrants(userID, grants)
}

func effectiveLiveGrants(userID uint, grants []liveGrant) livePermissions {
	var read, write, zoneList bool
	for _, g := range grants {
		if g.Owner == userID {
			return livePermissions{read: true, write: true, atlas: true}
		}
		if g.ResourceName == "ALL" || g.ResourceName == liveReadGrant {
			read = read || g.CanRead == 1
		}
		if g.ResourceName == "ALL" || g.ResourceName == liveWriteGrant {
			write = write || g.CanWrite == 1
		}
		if g.ResourceName == "ALL" || g.ResourceName == liveZoneListGrant {
			zoneList = zoneList || g.CanRead == 1
		}
	}
	return livePermissions{read: read, write: read && write, atlas: read && zoneList}
}
