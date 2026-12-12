package database

import (
	"errors"
	"slices"
	"sort"

	"github.com/EQEmuTools/spire/internal/models"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type gridKey struct{ zone, grid int }

// The generated endpoints can target several zones with one grid ID.
// Take the same grid locks as Sage, in a deterministic order, before
// modifying any waypoints. Missing grids can still have orphaned entries.
// A false value locks a matched path whose keys are already up to date.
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
		if !paths[key] {
			continue
		}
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
	// A partial read makes unselected fields appear changed. Apply GORM's
	// column mask to the generated diff before dispatch and audit logging.
	stmt := query.Statement
	if stmt.Schema == nil {
		// A direct bulk query may not have run First yet. GORM needs the
		// schema to expand "*" and map Go field names to column names.
		stmt = query.Session(&gorm.Session{Initialized: true}).Statement
		if err := stmt.Parse(&models.GridEntry{}); err != nil {
			return err
		}
	}
	columns, restricted := stmt.SelectAndOmitColumns(false, true)
	for field := range changes {
		if include, known := columns[field]; (known && !include) || (!known && restricted) {
			delete(changes, field)
		}
	}
	if len(changes) == 0 {
		return nil
	}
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
		paths := make(map[gridKey]bool)
		number, renumber := changes["number"].(int)
		for _, row := range rows {
			from := gridKey{row.Zoneid, row.Gridid}
			to := from
			if grid, ok := changes["gridid"].(int); ok {
				to.grid = grid
			}
			if zone, ok := changes["zoneid"].(int); ok {
				to.zone = zone
			}
			changed := changes == nil || from != to || (renumber && number != row.Number)
			paths[from] = paths[from] || changed
			paths[to] = paths[to] || changed
		}
		return editGridStructure(tx, paths, func() error {
			// Each key adds three parameters. Leave room for the original
			// filters and assignments under MySQL's prepared statement limit.
			for batch := range slices.Chunk(rows, 1000) {
				if err := writeGridBatch(tx, query, batch, changes); err != nil {
					return err
				}
			}
			return nil
		})
	})
}

func writeGridBatch(tx, query *gorm.DB, rows []models.GridEntry, changes map[string]any) error {
	keys := make([][]any, len(rows))
	for i, row := range rows {
		keys[i] = []any{row.Gridid, row.Zoneid, row.Number}
	}
	target := tx.Session(&gorm.Session{NewDB: true}).Model(&models.GridEntry{}).
		Where(query).Where("(gridid,zoneid,number) IN ?", keys)
	if changes == nil {
		result := target.Delete(&models.GridEntry{})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != int64(len(keys)) {
			return errors.New("waypoints changed during edit")
		}
		return nil
	}
	// MySQL counts changed rows by default. Lock and count matches instead
	// so a row already at its desired number doesn't look like a lost edit.
	var matched []int
	if err := target.Session(&gorm.Session{}).Clauses(clause.Locking{Strength: "UPDATE"}).Pluck("number", &matched).Error; err != nil {
		return err
	}
	if len(matched) != len(keys) {
		return errors.New("waypoints changed during edit")
	}
	return target.Updates(changes).Error
}
