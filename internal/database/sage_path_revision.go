package database

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"

	"github.com/go-sql-driver/mysql"
	"github.com/google/uuid"
	gormMysql "gorm.io/driver/mysql"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// SagePathRevision belongs to the database containing the grid. A path
// can be reached through multiple Spire connections or a different server
// after a restart. Its revision must commit and move with the path.
type SagePathRevision struct {
	// Retain the key column from the original Spire migration. Zero denotes
	// a database-local row and never depends on the selected connection.
	ConnectionID uint64 `gorm:"primaryKey;autoIncrement:false"`
	ZoneID       int    `gorm:"primaryKey;autoIncrement:false"`
	GridID       int    `gorm:"primaryKey;autoIncrement:false"`
	Revision     string `gorm:"type:char(36);not null"`
}

func (SagePathRevision) TableName() string       { return "spire_sage_path_revisions" }
func (SagePathRevision) Connection() string      { return "spire" }
func (SagePathRevision) Relationships() []string { return nil }

var ErrPathRevisionStorage = errors.New("waypoint revision storage unavailable")

func pathTableError(err error, code uint16) bool {
	var dbErr *mysql.MySQLError
	return errors.As(err, &dbErr) && dbErr.Number == code
}

// PreparePathRevisions is only called for an authorized structural edit.
// Local installations already have this table from spire:migrate. A separate
// content database may need it on first use. DDL implicitly commits in MySQL,
// so it must run before opening the transaction or taking any grid locks.
func PreparePathRevisions(db *gorm.DB) error {
	clean := db.Session(&gorm.Session{NewDB: true})
	var exists int
	err := clean.Raw(`SELECT COUNT(*) FROM information_schema.tables
		WHERE table_schema=DATABASE() AND table_name=?`, (SagePathRevision{}).TableName()).Scan(&exists).Error
	if err != nil || exists > 0 {
		return err
	}
	if _, inTx := db.Statement.ConnPool.(gorm.TxCommitter); inTx {
		return errors.New("cannot initialize path revisions inside a transaction")
	}
	// Another editor may have created it first. Both write paths check
	// the table's transaction support again inside the content transaction.
	err = clean.Set("gorm:table_options", "ENGINE=InnoDB").Migrator().CreateTable(&SagePathRevision{})
	if err != nil && !pathTableError(err, 1050) {
		return fmt.Errorf("initialize spire_sage_path_revisions on the content database: %w", err)
	}
	return nil
}

// CurrentPathRevision runs under the grid lock. Viewing an untouched grid
// requires no insert or schema creation. A missing table is a legacy path,
// while a denied or failed read must never be treated as an empty result.
func CurrentPathRevision(tx *gorm.DB, zoneID, gridID int) (string, error) {
	var row SagePathRevision
	result := tx.Clauses(clause.Locking{Strength: "SHARE"}).
		Where("connection_id=0 AND zone_id=? AND grid_id=?", zoneID, gridID).Limit(1).Find(&row)
	if result.Error != nil && !pathTableError(result.Error, 1146) {
		return "", fmt.Errorf("%w: %w", ErrPathRevisionStorage, result.Error)
	}
	if result.RowsAffected > 0 {
		if row.Revision == "" {
			return "", fmt.Errorf("%w: empty path revision", ErrPathRevisionStorage)
		}
		return row.Revision, nil
	}

	// Scope only the initial read to this configured destination. Never use
	// endpoint or server settings to look up a persisted revision. A change
	// of address before the first write can at most require a fresh read.
	var schema string
	if err := tx.Raw("SELECT IF(@@lower_case_table_names=0, DATABASE(), LOWER(DATABASE()))").Row().Scan(&schema); err != nil {
		return "", err
	}
	dialect, ok := tx.Dialector.(*gormMysql.Dialector)
	if !ok || dialect.Config == nil || dialect.DSN == "" {
		return "", errors.New("content database endpoint unavailable")
	}
	cfg, err := mysql.ParseDSN(dialect.DSN)
	if err != nil {
		return "", errors.New("invalid content database endpoint")
	}
	scope := sha256.Sum256([]byte(cfg.Net + "\x00" + strings.ToLower(cfg.Addr) + "\x00" + schema))
	return fmt.Sprintf("initial-v2-%x-%d-%d", scope[:16], zoneID, gridID), nil
}

// AdvancePathRevision is part of the same transaction as the structural
// edit. A failure or a lost connection cannot commit just one of the two.
func AdvancePathRevision(tx *gorm.DB, zoneID, gridID int) (string, error) {
	token, err := uuid.NewRandom()
	if err != nil {
		return "", err
	}
	row := SagePathRevision{ZoneID: zoneID, GridID: gridID, Revision: token.String()}
	err = tx.Clauses(clause.OnConflict{DoUpdates: clause.AssignmentColumns([]string{"revision"})}).Create(&row).Error
	if err != nil {
		return "", fmt.Errorf("%w: %w", ErrPathRevisionStorage, err)
	}
	return row.Revision, nil
}
