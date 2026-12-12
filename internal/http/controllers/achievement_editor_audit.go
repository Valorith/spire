package controllers

import (
	"encoding/json"
	"time"

	"github.com/labstack/echo/v4"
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
