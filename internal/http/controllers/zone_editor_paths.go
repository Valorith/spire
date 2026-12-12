package controllers

import (
	"errors"
	"fmt"
	"math"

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
	Point    *models.GridEntry  `json:"point"`
	Number   int                `json:"number"`
}

func parsePathEdit(c echo.Context) (zoneEdit, error) {
	var in pathEdit
	if c.Bind(&in) != nil || in.ZoneID <= 0 || in.GridID < 0 || in.Expected == nil {
		return zoneEdit{}, errors.New("Invalid grid or missing original path")
	}
	edit := zoneEdit{
		resources: []string{"grid_entry"}, readOnly: []string{"grid"},
		description: fmt.Sprintf("Waypoint %s in zone %d, grid %d, spawn %d", in.Action, in.ZoneID, in.GridID, in.SpawnID),
		apply:       in.apply,
	}
	switch in.Action {
	case "add":
		if in.Point == nil || in.SpawnID <= 0 {
			return zoneEdit{}, errors.New("Missing waypoint or spawn")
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
	if in.Action == "add" {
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
	}

	points := func() *gorm.DB { return tx.Where("gridid=? AND zoneid=?", in.GridID, in.ZoneID).Order("number") }
	var saved []models.GridEntry
	if err := points().Clauses(lockRow).Find(&saved).Error; err != nil {
		return nil, err
	}
	if len(saved) != len(in.Expected) {
		return nil, operationalEditorConflict("The path changed. Reload the grid.")
	}
	for i, point := range saved {
		if point != in.Expected[i] {
			return nil, operationalEditorConflict("The path changed. Reload the grid.")
		}
	}
	result := echo.Map{}
	if in.Action == "add" {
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
	var updated []models.GridEntry
	if err := points().Find(&updated).Error; err != nil {
		return nil, err
	}
	result["points"] = updated
	return result, nil
}

func freeGridID(tx *gorm.DB, zoneID int) (int, error) {
	var last int
	if err := tx.Raw("SELECT id FROM grid WHERE zoneid=? AND id>0 ORDER BY id DESC LIMIT 1 FOR UPDATE", zoneID).Scan(&last).Error; err != nil {
		return 0, err
	}
	if last < math.MaxInt32 {
		return last + 1, nil
	}
	var ids []int
	if err := tx.Table("grid").Where("zoneid=? AND id>0", zoneID).Order("id").Clauses(lockRow).Pluck("id", &ids).Error; err != nil {
		return 0, err
	}
	candidate := 1
	for _, id := range ids {
		if candidate != id {
			break
		}
		candidate++
	}
	if candidate > math.MaxInt32 {
		return 0, operationalEditorConflict("No free grid ID")
	}
	return candidate, nil
}
