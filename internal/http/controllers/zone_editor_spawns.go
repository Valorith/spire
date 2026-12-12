package controllers

import (
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func parseSpawnCreation(c echo.Context) (zoneEdit, error) {
	var in struct {
		Name  string        `json:"name"`
		NPCID int           `json:"npc_id"`
		Spawn models.Spawn2 `json:"spawn"`
	}
	if c.Bind(&in) != nil || strings.TrimSpace(in.Name) == "" || len(in.Name) > 64 || in.NPCID <= 0 ||
		in.Spawn.ID != 0 || in.Spawn.Pathgrid != 0 || in.Spawn.Zone.String == "" {
		return zoneEdit{}, errors.New("Invalid spawn")
	}
	return zoneEdit{
		resources: []string{"spawngroup", "spawn_2", "spawnentry"}, readOnly: []string{"zone", "npc_type"},
		description: fmt.Sprintf("Created spawn for NPC %d in %s, group %s", in.NPCID, in.Spawn.Zone.String, in.Name),
		apply: func(tx *gorm.DB) (any, error) {
			// A shared spawn (-1) needs any version. Otherwise protect the
			// selected version against a rename or delete until commit.
			var zoneID int
			if err := tx.Raw("SELECT id FROM zone WHERE short_name=? AND (version=? OR ?=-1) ORDER BY id LIMIT 1 LOCK IN SHARE MODE",
				in.Spawn.Zone.String, in.Spawn.Version, in.Spawn.Version).Scan(&zoneID).Error; err != nil {
				return nil, err
			}
			if zoneID == 0 {
				return nil, operationalEditorConflict("Zone no longer exists. Reload the zone.")
			}
			if err := requireNPC(tx, in.NPCID); err != nil {
				return nil, err
			}
			group := models.Spawngroup{Name: in.Name}
			if err := tx.Omit(clause.Associations).Create(&group).Error; err != nil {
				return nil, err
			}
			spawn := in.Spawn
			spawn.SpawngroupID = group.ID
			spawn.Spawnentries, spawn.Spawngroup = nil, nil
			if err := tx.Omit(clause.Associations).Create(&spawn).Error; err != nil {
				return nil, err
			}
			entry := models.Spawnentry{SpawngroupID: group.ID, NpcID: in.NPCID, Chance: 100, ConditionValueFilter: 1, MinExpansion: -1, MaxExpansion: -1}
			if err := tx.Omit(clause.Associations).Create(&entry).Error; err != nil {
				return nil, err
			}
			return spawn, nil
		},
	}, nil
}

func requireNPC(tx *gorm.DB, id int) error {
	var found int
	if err := tx.Raw("SELECT id FROM npc_types WHERE id=? FOR UPDATE", id).Scan(&found).Error; err != nil {
		return err
	}
	if found != id {
		return operationalEditorConflict("NPC %d no longer exists", id)
	}
	return nil
}

type spawnEntryEdit struct {
	GroupID  int                 `json:"group_id"`
	Expected []models.Spawnentry `json:"expected"`
	Entries  []models.Spawnentry `json:"entries"`
}

// Compare only the saved columns, never eager-loaded NPC or group data.
func entryMap(groupID int, rows []models.Spawnentry) (map[int]models.Spawnentry, error) {
	result := make(map[int]models.Spawnentry, len(rows))
	for _, row := range rows {
		if _, present := result[row.NpcID]; present || row.NpcID <= 0 || row.SpawngroupID != groupID {
			return nil, errors.New("Invalid or duplicate spawn entry")
		}
		row.Spawngroup, row.NpcType = nil, nil
		result[row.NpcID] = row
	}
	return result, nil
}

func parseEntryEdit(c echo.Context) (zoneEdit, error) {
	var in spawnEntryEdit
	if c.Bind(&in) != nil || in.GroupID <= 0 || in.Expected == nil {
		return zoneEdit{}, errors.New("Missing spawn group or original entries")
	}
	original, err := entryMap(in.GroupID, in.Expected)
	if err != nil {
		return zoneEdit{}, err
	}
	next, err := entryMap(in.GroupID, in.Entries)
	if err != nil {
		return zoneEdit{}, err
	}
	hasWeight := false
	var added []int
	for id, row := range next {
		if row.Chance < 0 || row.ConditionValueFilter < 0 || row.ConditionValueFilter > 65535 ||
			row.MinTime < 0 || row.MinTime > 24 || row.MaxTime < 0 || row.MaxTime > 24 ||
			row.MinExpansion < -1 || row.MaxExpansion < -1 || (row.MaxExpansion >= 0 && row.MinExpansion > row.MaxExpansion) {
			return zoneEdit{}, errors.New("Invalid entry weight, time, condition or expansion")
		}
		if _, ok := original[id]; !ok {
			added = append(added, id)
		}
		hasWeight = hasWeight || row.Chance > 0
	}
	if !hasWeight {
		return zoneEdit{}, errors.New("A spawn group needs a positive entry weight")
	}
	readOnly := []string{"spawngroup"}
	if len(added) > 0 {
		readOnly = append(readOnly, "npc_type")
		sort.Ints(added)
	}
	return zoneEdit{
		resources: []string{"spawnentry"}, readOnly: readOnly, description: fmt.Sprintf("Edited entries in spawn group %d", in.GroupID),
		apply: func(tx *gorm.DB) (any, error) {
			// Lock shared NPCs in the same order as spawn creation and before
			// taking any entry range locks, even for an empty group.
			for _, id := range added {
				if err := requireNPC(tx, id); err != nil {
					return nil, err
				}
			}
			var group models.Spawngroup
			if err := tx.Clauses(lockRow).Select("id").Take(&group, in.GroupID).Error; err != nil {
				return nil, err
			}
			var saved []models.Spawnentry
			if err := tx.Clauses(lockRow).Where("spawngroupID=?", in.GroupID).Order("npcID").Find(&saved).Error; err != nil {
				return nil, err
			}
			if len(saved) != len(original) {
				return nil, operationalEditorConflict("Spawn entries changed. Reload the zone.")
			}
			for _, row := range saved {
				if original[row.NpcID] != row {
					return nil, operationalEditorConflict("Spawn entries changed. Reload the zone.")
				}
			}
			for _, change := range in.Entries {
				row := next[change.NpcID]
				previous, ok := original[row.NpcID]
				if !ok {
					if err := tx.Omit(clause.Associations).Create(&row).Error; err != nil {
						return nil, err
					}
				} else if previous != row {
					err := tx.Model(&models.Spawnentry{}).Where("spawngroupID=? AND npcID=?", in.GroupID, row.NpcID).
						Select("chance", "condition_value_filter", "min_time", "max_time", "min_expansion", "max_expansion", "content_flags", "content_flags_disabled").
						UpdateColumns(&row).Error
					if err != nil {
						return nil, err
					}
				}
			}
			for _, row := range saved {
				if _, keep := next[row.NpcID]; !keep {
					if err := tx.Where("spawngroupID=? AND npcID=?", in.GroupID, row.NpcID).Delete(&models.Spawnentry{}).Error; err != nil {
						return nil, err
					}
				}
			}
			return echo.Map{"group_id": in.GroupID}, nil
		},
	}, nil
}
