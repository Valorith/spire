package database

import (
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// SagePathRevision is Spire metadata. EQEmu's grid_entries primary key
// includes a reusable sequence number and cannot identify a waypoint after
// a path is renumbered. No columns are added to the game schema.
type SagePathRevision struct {
	// Keep the original column name on installations with the first migration.
	ContentID uint64 `gorm:"column:connection_id;primaryKey;autoIncrement:false"`
	ZoneID    int    `gorm:"primaryKey;autoIncrement:false"`
	GridID    int    `gorm:"primaryKey;autoIncrement:false"`
	Revision  string `gorm:"type:char(36);not null"`
}

func (SagePathRevision) TableName() string       { return "spire_sage_path_revisions" }
func (SagePathRevision) Connection() string      { return "spire" }
func (SagePathRevision) Relationships() []string { return nil }

// PathRevisions lives for one content transaction. Both the generated
// endpoints and Sage lock the affected grids before reading or advancing it.
type PathRevisions struct {
	content, store *gorm.DB
	contentID      *uint64
}

func (d *Resolver) PathRevisions(db, tx *gorm.DB) *PathRevisions {
	store := d.GetSpireDb()
	if store != nil {
		if store.ConnPool == db.ConnPool {
			// Local mode can share a single connection pool. A rollback
			// then restores the metadata along with the content.
			store = tx
		} else {
			store = store.WithContext(tx.Statement.Context)
		}
	}
	return &PathRevisions{content: tx, store: store}
}

// Use the server and schema actually selected by this transaction. Saved
// connection IDs, host aliases, credentials and optional content overrides
// can differ between users editing the same path. This key is never used
// for permissions, routing or audit attribution.
func (r *PathRevisions) key(zoneID, gridID int) (SagePathRevision, error) {
	if r.store == nil {
		return SagePathRevision{}, errors.New("Spire path revision store unavailable")
	}
	if r.contentID == nil {
		var identity string
		err := r.content.Raw(`SELECT CONCAT_WS(CHAR(0), @@hostname, @@port, @@server_id,
			IF(@@lower_case_table_names=0, DATABASE(), LOWER(DATABASE())))`).Row().Scan(&identity)
		if err != nil {
			return SagePathRevision{}, err
		}
		sum := sha256.Sum256([]byte(identity))
		id := binary.BigEndian.Uint64(sum[:8])
		r.contentID = &id
	}
	return SagePathRevision{ContentID: *r.contentID, ZoneID: zoneID, GridID: gridID}, nil
}

func (r *PathRevisions) Current(zoneID, gridID int) (string, error) {
	row, err := r.key(zoneID, gridID)
	if err != nil {
		return "", err
	}
	result := r.store.Clauses(clause.Locking{Strength: "SHARE"}).
		Where("connection_id=? AND zone_id=? AND grid_id=?", row.ContentID, zoneID, gridID).Limit(1).Find(&row)
	if result.Error != nil {
		return "", result.Error
	}
	if result.RowsAffected == 0 {
		// Opening a legacy path for viewing must not require a write.
		return fmt.Sprintf("initial-%d-%d-%d", row.ContentID, zoneID, gridID), nil
	}
	return row.Revision, nil
}

// Advance only after all structural operations succeed, before releasing
// the grid lock. For remote content an aborted commit may invalidate an
// extra snapshot. A failed revision write always aborts the content edit.
func (r *PathRevisions) Advance(zoneID, gridID int) (string, error) {
	row, err := r.key(zoneID, gridID)
	if err != nil {
		return "", err
	}
	token, err := uuid.NewRandom()
	if err != nil {
		return "", err
	}
	row.Revision = token.String()
	err = r.store.Clauses(clause.OnConflict{DoUpdates: clause.AssignmentColumns([]string{"revision"})}).Create(&row).Error
	return row.Revision, err
}
