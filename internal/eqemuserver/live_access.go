package eqemuserver

import (
	"context"

	"github.com/EQEmuTools/spire/internal/models"
	"gorm.io/gorm"
)

const (
	liveReadGrant  = "SAGE_LIVE_POSITIONS"
	liveWriteGrant = "SAGE_LIVE_GM_ACTIONS"
)

type liveGrant struct {
	Owner             uint
	ResourceName      string
	CanRead, CanWrite uint8
}

// Membership and ACL caches can outlive a Live lease. Recheck the signed-in
// user's current grants on each HTTP request, never on the frame path.
func liveGrants(ctx context.Context, db *gorm.DB, userID uint, conn models.UserServerDatabaseConnection, pinned bool) (bool, bool) {
	if db == nil || userID == 0 {
		return false, false
	}
	q := db.WithContext(ctx).Model(&models.User{}).Where("spire_users.id = ?", userID).
		Joins(`LEFT JOIN spire_user_server_database_connections AS m
			ON m.user_id = spire_users.id AND m.active = 1 AND m.deleted_at IS NULL`)
	if conn.ServerDatabaseConnectionId == 0 {
		// A cached default connection must never override a new selection.
		var count int64
		err := q.Where("spire_users.is_admin = 1 AND m.id IS NULL").Count(&count).Error
		admin := err == nil && count == 1
		return admin, admin
	}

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
			[]string{"ALL", liveReadGrant, liveWriteGrant}).Find(&grants).Error
	if err != nil {
		return false, false
	}
	return effectiveLiveGrants(userID, grants)
}

func effectiveLiveGrants(userID uint, grants []liveGrant) (read, write bool) {
	for _, g := range grants {
		if g.Owner == userID {
			return true, true
		}
		if g.ResourceName == "ALL" || g.ResourceName == liveReadGrant {
			read = read || g.CanRead == 1
		}
		if g.ResourceName == "ALL" || g.ResourceName == liveWriteGrant {
			write = write || g.CanWrite == 1
		}
	}
	return read, read && write
}
