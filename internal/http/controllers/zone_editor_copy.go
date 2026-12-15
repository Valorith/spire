package controllers

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"reflect"
	"sort"

	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Templates keep references to placements in the current zone. The client
// supplies a snapshot for conflict detection, never the record to insert.
type sceneCopyRow struct {
	Resource string          `json:"resource"`
	Source   json.RawMessage `json:"source"`
	Position *copyPosition   `json:"position"`
	Name     string          `json:"name"`
	original models.Modelable
	id       int
}

type sceneCopy struct {
	Zone    string         `json:"zone"`
	ZoneID  int            `json:"zone_id"`
	Version int16          `json:"version"`
	Link    bool           `json:"link"`
	Rows    []sceneCopyRow `json:"rows"`
}

func (plan *sceneCopy) spawnInput(row sceneCopyRow) spawnCopyInput {
	mode := "copy"
	if plan.Link {
		mode = "link"
	}
	return spawnCopyInput{Source: *row.original.(*models.Spawn2), Position: row.Position,
		Version: plan.Version, Mode: mode, Name: row.Name}
}

func parseSceneCopy(c echo.Context) (zoneEdit, error) {
	var plan sceneCopy
	if c.Bind(&plan) != nil || plan.Zone == "" || plan.ZoneID < 1 || plan.Version < 0 || plan.Version > 255 ||
		len(plan.Rows) == 0 || len(plan.Rows) > 64 {
		return zoneEdit{}, errors.New("Expected a zone and up to 64 placements")
	}
	edit := zoneEdit{readOnly: []string{"zone"}, description: fmt.Sprintf("Duplicated %d placements in %s v%d", len(plan.Rows), plan.Zone, plan.Version)}
	kinds, seen := map[string]bool{}, map[string]bool{}
	for i := range plan.Rows {
		row := &plan.Rows[i]
		p := row.Position
		if p == nil || p.X == nil || p.Y == nil || p.Z == nil || p.Heading == nil ||
			*p.Heading < 0 || *p.Heading > 512 || math.Abs(float64(*p.X)) >= 900000 ||
			math.Abs(float64(*p.Y)) >= 900000 || math.Abs(float64(*p.Z)) >= 900000 {
			return zoneEdit{}, errors.New("Missing or invalid placement")
		}
		row.original = editorTable(row.Resource)
		if row.original == nil || json.Unmarshal(row.Source, row.original) != nil {
			return zoneEdit{}, errors.New("Invalid source row")
		}
		var matches bool
		var version int
		switch r := row.original.(type) {
		case *models.Spawn2:
			row.id, matches, version = r.ID, r.Zone.String == plan.Zone, int(r.Version)
			if _, err := prepareSpawnCopy(plan.spawnInput(*row), nil); err != nil {
				return zoneEdit{}, err
			}
		case *models.Door:
			r.Item = nil
			row.id, matches, version = r.ID, r.Zone.String == plan.Zone, int(r.Version)
		case *models.Object:
			r.Item, r.Zone = nil, nil
			row.id, matches, version = r.ID, r.Zoneid == uint(plan.ZoneID), int(r.Version)
		case *models.GroundSpawn:
			r.Zone = nil
			row.id, matches, version = int(r.ID), r.Zoneid == uint(plan.ZoneID), int(r.Version)
		case *models.Trap:
			row.id, matches, version = r.ID, r.Zone == plan.Zone, int(r.Version)
		case *models.ZonePoint:
			row.id, matches, version = r.ID, r.Zone.String == plan.Zone, r.Version
			if r.TargetZoneId == 0 {
				return zoneEdit{}, errors.New("Missing zone point destination")
			}
		default:
			return zoneEdit{}, errors.New("Unsupported placement")
		}
		key := fmt.Sprintf("%s/%d", row.Resource, row.id)
		if !matches || (version != -1 && version != int(plan.Version)) || row.id <= 0 || seen[key] {
			return zoneEdit{}, errors.New("Invalid, repeated or out-of-zone source placement")
		}
		seen[key], kinds[row.Resource] = true, true
	}
	if kinds["spawn_2"] {
		edit.readOnly = append(edit.readOnly, "npc_type")
		if plan.Link {
			edit.readOnly = append(edit.readOnly, "spawngroup", "spawnentry")
		} else {
			kinds["spawngroup"], kinds["spawnentry"] = true, true
		}
	}
	for kind := range kinds {
		edit.resources = append(edit.resources, kind)
	}
	sort.Strings(edit.resources)
	edit.apply = plan.apply
	return edit, nil
}

// The client addresses doors by an 8-bit number, not by the database ID.
// Reserve fresh numbers under lock and remap links within the copied set.
func (plan *sceneCopy) numbers(tx *gorm.DB, doors bool) (map[int]int, error) {
	kind, table, column, limit := "zone_point", "zone_points", "number", 65535
	if doors {
		kind, table, column, limit = "door", "doors", "doorid", 255
	}
	var occupied []int
	if err := tx.Table(table).Clauses(lockRow).Where("zone=? AND version IN ?", plan.Zone, []int16{plan.Version, -1}).
		Order("id").Pluck(column, &occupied).Error; err != nil {
		return nil, err
	}
	used := map[int]int{}
	for _, n := range occupied {
		if doors {
			n &= 255
		}
		used[n]++
	}
	numbers, next := map[int]int{}, 1
	for _, row := range plan.Rows {
		if row.Resource != kind {
			continue
		}
		for next <= limit && used[next] != 0 {
			next++
		}
		if next > limit {
			return nil, operationalEditorConflict("No free %s number", kind)
		}
		key := row.id
		if doors {
			key = int(row.original.(*models.Door).Doorid) & 255
			if used[key] > 1 {
				return nil, operationalEditorConflict("Ambiguous door number %d", key)
			}
		}
		numbers[key] = next
		next++
	}
	return numbers, nil
}

func (plan *sceneCopy) apply(tx *gorm.DB) (any, error) {
	var zoneID int
	if err := tx.Raw("SELECT zoneidnumber FROM zone WHERE short_name=? AND version=? LIMIT 1 FOR UPDATE", plan.Zone, plan.Version).
		Scan(&zoneID).Error; err != nil {
		return nil, err
	}
	if zoneID != plan.ZoneID {
		return nil, operationalEditorConflict("Zone changed. Reload the scene.")
	}
	var doors, points map[int]int
	var err error
	for _, row := range plan.Rows {
		if row.Resource == "door" && doors == nil {
			doors, err = plan.numbers(tx, true)
		}
		if row.Resource == "zone_point" && points == nil {
			points, err = plan.numbers(tx, false)
		}
		if err != nil {
			return nil, err
		}
	}
	groups := map[int]models.Spawngroup{}
	result := make([]any, len(plan.Rows))
	for i, row := range plan.Rows {
		if row.Resource == "spawn_2" {
			copyEdit, err := prepareSpawnCopy(plan.spawnInput(row), groups)
			if err != nil {
				return nil, err
			}
			result[i], err = copyEdit.apply(tx)
			if err != nil {
				return nil, err
			}
			continue
		}
		current := editorTable(row.Resource)
		if err := tx.Clauses(lockRow).Take(current, row.id).Error; err != nil {
			return nil, err
		}
		if !reflect.DeepEqual(current, row.original) {
			return nil, operationalEditorConflict("Source %s #%d changed. Reload the scene.", row.Resource, row.id)
		}
		x, y, z, h := *row.Position.X, *row.Position.Y, *row.Position.Z, *row.Position.Heading
		switch r := current.(type) {
		case *models.Door:
			r.ID, r.Version, r.Doorid = 0, plan.Version, int16(doors[int(r.Doorid)&255])
			if r.Triggerdoor != 0 {
				target, ok := doors[int(r.Triggerdoor)]
				if !ok {
					return nil, operationalEditorConflict("Include linked door #%d in this selection", r.Triggerdoor)
				}
				r.Triggerdoor = int16(target)
			}
			r.PosX, r.PosY, r.PosZ, r.Heading = x, y, z, h
		case *models.Object:
			r.ID, r.Version = 0, plan.Version
			r.Xpos, r.Ypos, r.Zpos, r.Heading = x, y, z, h
		case *models.GroundSpawn:
			r.ID, r.Version = 0, plan.Version
			dx, dy := (r.MaxX-r.MinX)/2, (r.MaxY-r.MinY)/2
			r.MinX, r.MaxX, r.MinY, r.MaxY, r.MaxZ, r.Heading = x-dx, x+dx, y-dy, y+dy, z, h
		case *models.Trap:
			r.ID, r.Version = 0, uint16(plan.Version)
			r.X, r.Y, r.Z = int(math.Round(float64(x))), int(math.Round(float64(y))), int(math.Round(float64(z)))
		case *models.ZonePoint:
			r.ID, r.Version, r.Number = 0, int(plan.Version), uint16(points[row.id])
			r.X, r.Y, r.Z, r.Heading = x, y, z, h
		}
		if err := tx.Omit(clause.Associations).Create(current).Error; err != nil {
			return nil, err
		}
		result[i] = current
	}
	return result, nil
}
