package controllers

import (
	"sync"

	"github.com/EQEmuTools/spire/internal/models"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// The client can only restore a row deleted by this user on this connection.
// Keep receipts bounded and local to the server process, like scene history.
type deletedSpawn models.Spawn2
type spawnOwner struct{ user, connection uint }
type spawnReceipt struct {
	owner spawnOwner
	token string
	row   models.Spawn2
	busy  bool
}
type spawnArchive struct {
	mu      sync.Mutex
	entries []spawnReceipt
}

func (a *spawnArchive) add(owner spawnOwner, row models.Spawn2) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	token := uuid.NewString()
	if len(a.entries) >= 512 {
		for i, r := range a.entries {
			if !r.busy {
				a.entries = append(a.entries[:i], a.entries[i+1:]...)
				break
			}
		}
		if len(a.entries) >= 512 {
			return ""
		}
	}
	a.entries = append(a.entries, spawnReceipt{owner: owner, token: token, row: row})
	return token
}
func (a *spawnArchive) take(owner spawnOwner, token string) (models.Spawn2, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for i, r := range a.entries {
		if r.token == token && r.owner == owner && !r.busy {
			a.entries[i].busy = true
			return r.row, true
		}
	}
	return models.Spawn2{}, false
}
func (a *spawnArchive) release(token string, committed bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for i, r := range a.entries {
		if r.token == token {
			if committed {
				a.entries = append(a.entries[:i], a.entries[i+1:]...)
			} else {
				a.entries[i].busy = false
			}
			return
		}
	}
}

func restoreSpawn(original models.Spawn2) func(*gorm.DB) (any, error) {
	return func(tx *gorm.DB) (any, error) {
		row := original
		var zone models.Zone
		if err := tx.Clauses(lockRow).Select("zoneidnumber").Where("short_name=? AND (version=? OR ?=-1)", row.Zone.String, row.Version, row.Version).Take(&zone).Error; err != nil {
			return nil, err
		}
		if row.Pathgrid > 0 {
			if err := tx.Clauses(lockRow).Where("zoneid=? AND id=?", zone.Zoneidnumber, row.Pathgrid).Take(&models.Grid{}).Error; err != nil {
				return nil, err
			}
		}
		if err := tx.Clauses(lockRow).Where("id=?", row.SpawngroupID).Take(&models.Spawngroup{}).Error; err != nil {
			return nil, err
		}
		// Insert only. A reused ID must cause the entire transaction to fail.
		if err := tx.Omit(clause.Associations).Create(&row).Error; err != nil {
			return nil, err
		}
		if err := tx.Preload("NpcType").Where("spawngroupID=?", row.SpawngroupID).Order("chance DESC, npcID").Find(&row.Spawnentries).Error; err != nil {
			return nil, err
		}
		return row, nil
	}
}
