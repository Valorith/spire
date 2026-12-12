package controllers

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"time"

	driver "github.com/go-sql-driver/mysql"
	"github.com/labstack/echo/v4"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
)

func achievementAuditEvents(events []string) []string {
	names := make([]string, 0, len(events)*4)
	for _, event := range events {
		names = append(names, event, event+"_PENDING", event+"_FAILED", event+"_UNCONFIRMED")
	}
	return names
}

// The Spire audit store and the emulator databases can be on different hosts.
// Only a confirmed commit gets the completed event name. Losing contact with
// the audit store must never turn a committed write into a client retry.
func (a *AchievementEditorController) auditedAchievementUpdate(c echo.Context, event string, payload map[string]interface{}, update func() error) (uint, error) {
	payload["outcome"] = "pending"
	id, err := writeOperationalEditorAudit(c, a.auditLog, event+"_PENDING", payload)
	if err != nil {
		return 0, err
	}
	db := a.db.GetSpireDb()
	// Reconcile abandoned attempts on the next write of this kind. There is
	// no reliable way to infer a remote commit from the current graph alone.
	if err := db.Table("spire_user_event_log").
		Where("server_database_connection_id = ? AND event_name = ? AND created_at < ?",
			a.auditLog.ActiveConnectionID(c), event+"_PENDING", time.Now().Add(-15*time.Minute)).
		Updates(map[string]interface{}{
			"event_name": event + "_UNCONFIRMED",
			"data":       gorm.Expr("JSON_SET(data, '$.outcome', 'unconfirmed')"),
		}).Error; err != nil {
		db.Logger.Error(c.Request().Context(), "Could not reconcile interrupted achievement audits: %v", err)
	}
	err = update()
	name := event
	payload["outcome"] = "committed"
	if err != nil {
		name += "_FAILED"
		payload["outcome"] = "failed"
	}
	data, auditErr := json.Marshal(payload)
	if auditErr == nil {
		result := db.Table("spire_user_event_log").Where("id = ? AND event_name IN ?", id,
			[]string{event + "_PENDING", event + "_UNCONFIRMED"}).
			Updates(map[string]interface{}{"event_name": name, "data": string(data)})
		auditErr = result.Error
		if auditErr == nil && result.RowsAffected != 1 {
			auditErr = gorm.ErrRecordNotFound
		}
	}
	if auditErr != nil {
		db.Logger.Error(c.Request().Context(), "Could not confirm outcome %s for achievement audit %d: %v", payload["outcome"], id, auditErr)
	}
	return id, err
}

// Include a non-secret fingerprint so two Spire connections pointing to the
// same content database also honor each other's retired IDs.
func achievementContentKey(db *gorm.DB) string {
	dialect, ok := db.Dialector.(*mysql.Dialector)
	if !ok || dialect.DSN == "" {
		return ""
	}
	cfg, err := driver.ParseDSN(dialect.DSN)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256([]byte(cfg.Net + "\x00" + cfg.Addr + "\x00" + cfg.DBName))
	return hex.EncodeToString(sum[:])
}

func (a *AchievementEditorController) identityGuard(c echo.Context) achievementEditorIdentityGuard {
	state, audit := a.characterDB(c), a.db.GetSpireDb()
	connectionID := a.auditLog.ActiveConnectionID(c)
	return func(tx *gorm.DB, id uint32) error {
		// Old zone snapshots may still write the previous definition even if
		// its first durable state row has not appeared yet. A deletion recorded
		// by Spire permanently reserves the ID, including an uncertain commit.
		deleted := achievementEditorEventDefinitionDelete
		query := achievementEditorDatabaseForRole(tx, audit).Table("spire_user_event_log").
			Where("event_name IN ?", []string{deleted, deleted + "_PENDING", deleted + "_UNCONFIRMED"}).
			Where("JSON_VALID(data) AND CAST(JSON_UNQUOTE(JSON_EXTRACT(data, '$.achievement_id')) AS UNSIGNED) = ?", id)
		if key := achievementContentKey(tx); key != "" {
			query = query.Where("(server_database_connection_id = ? OR JSON_UNQUOTE(JSON_EXTRACT(data, '$.content_key')) = ?)", connectionID, key)
		} else {
			query = query.Where("server_database_connection_id = ?", connectionID)
		}
		var count int64
		if err := query.Count(&count).Error; err != nil {
			return err
		}
		if count > 0 {
			return operationalEditorConflict("Achievement ID %d is retired. Choose a never-used ID.", id)
		}
		return achievementEditorRejectDurableIdentityReuse(achievementEditorDatabaseForRole(tx, state), id)
	}
}
