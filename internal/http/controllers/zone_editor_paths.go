package controllers

import (
	"errors"
	"fmt"
	"math"
	"sort"

	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type pathEdit struct {
	Action   string             `json:"action"`
	ZoneID   int                `json:"zoneid"`
	GridID   int                `json:"gridid"`
	SpawnID  int                `json:"spawn_id"`
	Expected []models.GridEntry `json:"expected"`
	Revision string             `json:"revision"`
	Point    *models.GridEntry  `json:"point"`
	Drawing  []drawWaypoint     `json:"drawing"`
	Number   int                `json:"number"`
}

func parsePathEdit(c echo.Context) (zoneEdit, error) {
	var in pathEdit
	if c.Bind(&in) != nil || in.ZoneID <= 0 || in.GridID < 0 || in.Expected == nil {
		return zoneEdit{}, errors.New("Invalid grid or missing original path")
	}
	if in.GridID > 0 && in.Revision == "" {
		return zoneEdit{}, errors.New("Missing path revision")
	}
	edit := zoneEdit{
		structuralPath: true,
		resources:      []string{"grid_entry"}, readOnly: []string{"grid"},
		description: fmt.Sprintf("Waypoint %s in zone %d, grid %d, spawn %d", in.Action, in.ZoneID, in.GridID, in.SpawnID),
		apply:       in.apply,
	}
	switch in.Action {
	case "add", "draw":
		if in.SpawnID <= 0 || in.Action == "add" && in.Point == nil {
			return zoneEdit{}, errors.New("Missing waypoint or spawn")
		}
		if in.Action == "draw" {
			if err := in.validateDrawing(); err != nil {
				return zoneEdit{}, err
			}
		}
		if in.GridID == 0 {
			if len(in.Expected) > 0 {
				return zoneEdit{}, errors.New("New paths must be empty")
			}
			edit.resources = append(edit.resources, "grid", "spawn_2")
			edit.readOnly = []string{"zone"}
		} else {
			edit.readOnly = append(edit.readOnly, "spawn_2", "zone")
		}
	case "delete":
		if in.GridID == 0 || in.Number < 0 {
			return zoneEdit{}, errors.New("Invalid waypoint")
		}
	default:
		return zoneEdit{}, errors.New("Unsupported path operation")
	}
	return edit, nil
}

// The zone row serializes first-waypoint creation even when there are no
// grids yet. An existing grid is always scoped by both parts of its key.
func (in pathEdit) apply(tx *gorm.DB) (any, error) {
	var grid models.Grid
	if in.Action == "add" || in.Action == "draw" {
		var spawn models.Spawn2
		if err := tx.Clauses(lockRow).Take(&spawn, in.SpawnID).Error; err != nil {
			return nil, err
		}
		if spawn.Pathgrid != in.GridID {
			return nil, operationalEditorConflict("The spawn's path changed")
		}
		var id int
		if err := tx.Raw("SELECT id FROM zone WHERE zoneidnumber=? AND short_name=? ORDER BY id LIMIT 1 FOR UPDATE", in.ZoneID, spawn.Zone.String).Scan(&id).Error; err != nil {
			return nil, err
		}
		if id == 0 {
			return nil, operationalEditorConflict("The spawn is not in this zone")
		}
	}
	creating := in.GridID == 0
	if creating {
		id, err := freeGridID(tx, in.ZoneID)
		if err != nil {
			return nil, err
		}
		in.GridID = id
		grid = models.Grid{ID: id, Zoneid: in.ZoneID, Type2: 1}
		if err := tx.Omit(clause.Associations).Create(&grid).Error; err != nil {
			return nil, err
		}
	} else if err := tx.Clauses(lockRow).Where("id=? AND zoneid=?", in.GridID, in.ZoneID).Take(&grid).Error; err != nil {
		return nil, err
	} else if err := checkPathRevision(tx, in.ZoneID, in.GridID, in.Revision); err != nil {
		return nil, err
	}

	saved, err := lockPath(tx, in.GridID, in.ZoneID, in.Expected, nil)
	if err != nil {
		return nil, err
	}
	result := echo.Map{}
	if in.Action == "draw" {
		if err := in.saveDrawing(tx, saved); err != nil {
			return nil, err
		}
		result["grid"] = grid
	} else if in.Action == "add" {
		point := *in.Point
		point.Zoneid, point.Gridid, point.Number = in.ZoneID, in.GridID, 1
		if len(saved) > 0 {
			point.Number = saved[len(saved)-1].Number + 1
		}
		if point.Number < 1 || point.Number > math.MaxInt32 {
			return nil, operationalEditorConflict("No free waypoint number")
		}
		if err := tx.Create(&point).Error; err != nil {
			return nil, err
		}
		result["point"] = point
	} else {
		removed := tx.Where("gridid=? AND zoneid=? AND number=?", in.GridID, in.ZoneID, in.Number).Delete(&models.GridEntry{})
		if removed.Error != nil {
			return nil, removed.Error
		}
		if removed.RowsAffected != 1 {
			return nil, operationalEditorConflict("Waypoint no longer exists")
		}
		// Shift in ascending order so every composite key is free before reuse.
		if err := tx.Exec("UPDATE grid_entries SET number=number-1 WHERE gridid=? AND zoneid=? AND number>? ORDER BY number ASC", in.GridID, in.ZoneID, in.Number).Error; err != nil {
			return nil, err
		}
	}
	if creating {
		update := tx.Model(&models.Spawn2{}).Where("id=? AND pathgrid=0", in.SpawnID).UpdateColumn("pathgrid", in.GridID)
		if update.Error != nil {
			return nil, update.Error
		}
		if update.RowsAffected != 1 {
			return nil, operationalEditorConflict("Could not link the new grid")
		}
		result["grid"] = grid
	}
	updated := []models.GridEntry{}
	if err := tx.Where("gridid=? AND zoneid=?", in.GridID, in.ZoneID).Order("number").Find(&updated).Error; err != nil {
		return nil, err
	}
	result["points"] = updated
	revision, err := database.AdvancePathRevision(tx, in.ZoneID, in.GridID)
	if err != nil {
		return nil, err
	}
	result["revision"] = revision
	return result, nil
}

// The grid lock and revision check protect against number reuse. Also
// compare the path to detect changes made outside Sage. A partial
// edit checks the selected row's changed fields separately, so another
// editor can still adjust its pause while we move it.
func lockPath(tx *gorm.DB, gridID, zoneID int, expected []models.GridEntry, editing *int) ([]models.GridEntry, error) {
	var saved []models.GridEntry
	if err := tx.Clauses(lockRow).Where("gridid=? AND zoneid=?", gridID, zoneID).Order("number").Find(&saved).Error; err != nil {
		return nil, err
	}
	if len(saved) != len(expected) {
		return nil, operationalEditorConflict("The path changed. Reload the grid.")
	}
	for i, point := range saved {
		old := expected[i]
		if editing != nil && point.Number == *editing && old.Gridid == gridID && old.Zoneid == zoneID && old.Number == point.Number {
			continue
		}
		if point != old {
			return nil, operationalEditorConflict("The path changed. Reload the grid.")
		}
	}
	return saved, nil
}

func freeGridID(tx *gorm.DB, zoneID int) (int, error) {
	var last int
	if err := tx.Raw("SELECT id FROM grid WHERE zoneid=? AND id>0 ORDER BY id DESC LIMIT 1 FOR UPDATE", zoneID).Scan(&last).Error; err != nil {
		return 0, err
	}
	// The CRUD grid delete can leave its waypoints behind. Never attach
	// those rows to a new spawn, including when looking for gaps at INT_MAX.
	find := func(candidate int, ids []int) (int, error) {
		var occupied []int
		if err := tx.Table("grid_entries").Where("zoneid=? AND gridid>=?", zoneID, candidate).
			Distinct("gridid").Pluck("gridid", &occupied).Error; err != nil {
			return 0, err
		}
		ids = append(ids, occupied...)
		sort.Ints(ids)
		for _, id := range ids {
			if id > candidate {
				break
			}
			if id == candidate {
				if candidate == math.MaxInt32 {
					return 0, nil
				}
				candidate++
			}
		}
		return candidate, nil
	}
	if last < math.MaxInt32 {
		if id, err := find(last+1, nil); err != nil || id != 0 {
			return id, err
		}
	}
	var ids []int
	if err := tx.Table("grid").Where("zoneid=? AND id>0", zoneID).Clauses(lockRow).Pluck("id", &ids).Error; err != nil {
		return 0, err
	}
	candidate, err := find(1, ids)
	if err == nil && candidate == 0 {
		return 0, operationalEditorConflict("No free grid ID")
	}
	return candidate, err
}
