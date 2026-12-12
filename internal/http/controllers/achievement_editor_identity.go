package controllers

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"

	"github.com/EQEmuTools/spire/internal/database"
	driver "github.com/go-sql-driver/mysql"
	"github.com/labstack/echo/v4"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// An old zone snapshot can still emit the first character row for a deleted
// definition. Retire its ID even when all character tables are empty. Use both
// the configured endpoint and the database server identity so a new connection
// or a DNS alias cannot silently bypass retirement. Store no credentials.
func achievementContentKeys(tx *gorm.DB, connectionID uint) ([]string, error) {
	var server struct {
		Host       string
		Port       uint
		ServerID   uint64
		SchemaName string
	}
	if err := tx.Raw("SELECT @@hostname AS host, @@port AS port, @@server_id AS server_id, DATABASE() AS schema_name").Scan(&server).Error; err != nil {
		return nil, err
	}
	if server.Host == "" || server.SchemaName == "" {
		return nil, fmt.Errorf("cannot determine achievement content database identity")
	}
	hash := func(key string) string {
		sum := sha256.Sum256([]byte(key))
		return hex.EncodeToString(sum[:])
	}
	keys := []string{hash(fmt.Sprintf("server:%s:%d:%d/%s", server.Host, server.Port, server.ServerID, server.SchemaName))}
	if dialect, ok := tx.Dialector.(*mysql.Dialector); ok && dialect.DSN != "" {
		if cfg, err := driver.ParseDSN(dialect.DSN); err == nil {
			keys = append(keys, hash("endpoint:"+cfg.Net+":"+cfg.Addr+"/"+server.SchemaName))
		}
	}
	if connectionID != 0 {
		keys = append(keys, hash(fmt.Sprintf("connection:%d", connectionID)))
	}
	return keys, nil
}

func (a *AchievementEditorController) retireIdentity(c echo.Context) achievementEditorIdentityGuard {
	spire, connectionID := a.db.GetSpireDb(), a.auditLog.ActiveConnectionID(c)
	return func(tx *gorm.DB, id uint32) error {
		keys, err := achievementContentKeys(tx, connectionID)
		if err != nil {
			return err
		}
		rows := make([]database.AchievementRetirement, 0, len(keys))
		for _, key := range keys {
			rows = append(rows, database.AchievementRetirement{ContentKey: key, AchievementID: id})
		}
		return achievementEditorDatabaseForRole(tx, spire).Clauses(clause.OnConflict{DoNothing: true}).Create(&rows).Error
	}
}

func (a *AchievementEditorController) identityGuard(c echo.Context) achievementEditorIdentityGuard {
	state, spire := a.characterDB(c), a.db.GetSpireDb()
	connectionID := a.auditLog.ActiveConnectionID(c)
	return func(tx *gorm.DB, id uint32) error {
		keys, err := achievementContentKeys(tx, connectionID)
		if err != nil {
			return err
		}
		var count int64
		if err := achievementEditorDatabaseForRole(tx, spire).Model(&database.AchievementRetirement{}).
			Where("content_key IN ? AND achievement_id = ?", keys, id).Count(&count).Error; err != nil {
			return err
		}
		if count > 0 {
			return operationalEditorConflict("Achievement ID %d is retired. Choose a never-used ID.", id)
		}
		return achievementEditorRejectDurableIdentityReuse(achievementEditorDatabaseForRole(tx, state), id)
	}
}
