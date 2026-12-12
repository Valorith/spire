package database

import (
	"errors"
	"sort"

	"github.com/EQEmuTools/spire/internal/models"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type gridKey struct{ zone, grid int }

// The generated endpoints can target several zones with one grid ID.
// Take the same grid locks as Sage, in a deterministic order, before
// modifying any waypoints. Missing grids can still have orphaned entries.
func editGridStructure(tx *gorm.DB, paths map[gridKey]bool, write func() error) error {
	clean := tx.Session(&gorm.Session{NewDB: true})
	var transactional int
	if err := clean.Raw(`SELECT COUNT(*) FROM information_schema.tables t
		JOIN information_schema.engines e ON e.engine=t.engine
		WHERE t.table_schema=DATABASE() AND t.table_name IN ('grid','grid_entries',?) AND e.transactions='YES'`,
		(SagePathRevision{}).TableName()).Scan(&transactional).Error; err != nil {
		return err
	}
	if transactional != 3 {
		return errors.New("structural waypoint edits require transactional grid and revision tables")
	}
	keys := make([]gridKey, 0, len(paths))
	for key := range paths {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].zone != keys[j].zone {
			return keys[i].zone < keys[j].zone
		}
		return keys[i].grid < keys[j].grid
	})
	for _, key := range keys {
		var grid models.Grid
		if err := clean.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("id=? AND zoneid=?", key.grid, key.zone).Limit(1).Find(&grid).Error; err != nil {
			return err
		}
	}
	if err := write(); err != nil {
		return err
	}
	for _, key := range keys {
		if _, err := AdvancePathRevision(clean, key.zone, key.grid); err != nil {
			return err
		}
	}
	return nil
}

func (d *Resolver) CreateGridEntry(db *gorm.DB, row *models.GridEntry) error {
	if err := PreparePathRevisions(db); err != nil {
		return err
	}
	return db.Transaction(func(tx *gorm.DB) error {
		return editGridStructure(tx, map[gridKey]bool{{row.Zoneid, row.Gridid}: true}, func() error {
			return tx.Create(row).Error
		})
	})
}

func (d *Resolver) DeleteGridEntries(query *gorm.DB) error {
	return d.changeGridEntries(query, nil)
}

func (d *Resolver) UpdateGridEntries(query *gorm.DB, changes map[string]any) error {
	for _, key := range []string{"number", "gridid", "zoneid"} {
		if _, changed := changes[key]; changed {
			return d.changeGridEntries(query, changes)
		}
	}
	// A change to a pause, position or facing keeps the waypoint identity.
	return query.Updates(changes).Error
}

// Preserve the generated query's filters and limit. Restrict the final
// statement to the exact keys discovered before locking so concurrent
// inserts cannot extend the operation to a path we did not lock.
func (d *Resolver) changeGridEntries(query *gorm.DB, changes map[string]any) error {
	if err := PreparePathRevisions(query); err != nil {
		return err
	}
	return query.Transaction(func(tx *gorm.DB) error {
		var rows []models.GridEntry
		if err := tx.Session(&gorm.Session{}).Select("gridid", "zoneid", "number").Find(&rows).Error; err != nil {
			return err
		}
		if len(rows) == 0 {
			return gorm.ErrRecordNotFound
		}
		keys := make([][]any, 0, len(rows))
		paths := make(map[gridKey]bool)
		for _, row := range rows {
			keys = append(keys, []any{row.Gridid, row.Zoneid, row.Number})
			path := gridKey{row.Zoneid, row.Gridid}
			paths[path] = true
			if grid, ok := changes["gridid"].(int); ok {
				path.grid = grid
			}
			if zone, ok := changes["zoneid"].(int); ok {
				path.zone = zone
			}
			paths[path] = true
		}
		return editGridStructure(tx, paths, func() error {
			target := tx.Session(&gorm.Session{NewDB: true}).Model(&models.GridEntry{}).
				Where(query).Where("(gridid,zoneid,number) IN ?", keys)
			var result *gorm.DB
			if changes == nil {
				result = target.Delete(&models.GridEntry{})
			} else {
				result = target.Updates(changes)
			}
			if result.Error != nil {
				return result.Error
			}
			if result.RowsAffected != int64(len(keys)) {
				return errors.New("waypoints changed during edit")
			}
			return nil
		})
	})
}
