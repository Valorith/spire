package controllers

import (
	"errors"
	"fmt"
	"reflect"
	"sort"
	"strings"
	"unicode"

	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func parseSpawnCreation(c echo.Context) (zoneEdit, error) {
	var in struct {
		Name         string        `json:"name"`
		NPCID        int           `json:"npc_id"`
		Spawn        models.Spawn2 `json:"spawn"`
		NPCName      string        `json:"npc_name"`
		TemplateName string        `json:"template_name"`
		NPCSize      *float32      `json:"npc_size"`
	}
	if c.Bind(&in) != nil || strings.TrimSpace(in.Name) == "" || len(in.Name) > 64 || in.NPCID <= 0 ||
		in.Spawn.ID != 0 || in.Spawn.Pathgrid != 0 || in.Spawn.Zone.String == "" {
		return zoneEdit{}, errors.New("Invalid spawn")
	}
	template := c.Param("resource") == "spawn_template"
	// Size belongs to npc_types. A placement must never resize all the
	// existing spawns that share the selected NPC.
	if in.NPCSize != nil && (!template || *in.NPCSize <= 0) {
		return zoneEdit{}, errors.New("Invalid size for NPC copy")
	}
	writes := []string{"spawngroup", "spawn_2", "spawnentry"}
	reads := []string{"zone"}
	description := fmt.Sprintf("Created spawn for NPC %d in %s, group %s", in.NPCID, in.Spawn.Zone.String, in.Name)
	if template {
		if in.TemplateName == "" || strings.IndexFunc(in.NPCName, unicode.IsControl) >= 0 {
			return zoneEdit{}, errors.New("Invalid NPC template or name")
		}
		in.NPCName = strings.Join(strings.Fields(in.NPCName), "_")
		if len(in.NPCName) > 64 || strings.Trim(in.NPCName, "_#0123456789") == "" {
			return zoneEdit{}, errors.New("Invalid NPC name")
		}
		writes = append(writes, "npc_type")
		description = fmt.Sprintf("Created NPC %s from template %d in %s, group %s", in.NPCName, in.NPCID, in.Spawn.Zone.String, in.Name)
	} else {
		reads = append(reads, "npc_type")
	}
	return zoneEdit{
		resources: writes, readOnly: reads, description: description,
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
			npcID := in.NPCID
			var npc *models.NpcType
			if template {
				var err error
				npc, err = createNPCFromTemplate(tx, in.NPCID, in.TemplateName, in.NPCName, in.NPCSize)
				if err != nil {
					return nil, err
				}
				npcID = npc.ID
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
			entry := models.Spawnentry{SpawngroupID: group.ID, NpcID: npcID, Chance: 100, ConditionValueFilter: 1, MinExpansion: -1, MaxExpansion: -1}
			if err := tx.Omit(clause.Associations).Create(&entry).Error; err != nil {
				return nil, err
			}
			if template {
				entry.NpcType = npc
				spawn.Spawnentries = []models.Spawnentry{entry}
			}
			return spawn, nil
		},
	}, nil
}

// Copy the locked row, including server-specific fields. The database assigns
// the ID. Loot and merchant lists stay linked until edited for this NPC.
func createNPCFromTemplate(tx *gorm.DB, id int, expected, name string, size *float32) (*models.NpcType, error) {
	columns, err := copyableColumns(tx, []string{"npc_types"})
	if err != nil {
		return nil, err
	}
	targets, values := []string{"name"}, []string{"?"}
	args := []any{name}
	for _, field := range columns["npc_types"] {
		switch strings.ToLower(field) {
		case "name":
			continue
		case "id":
			return nil, operationalEditorConflict("NPC IDs must support automatic allocation.")
		}
		quoted := copyIdentifier(field)
		targets = append(targets, quoted)
		if size != nil && strings.EqualFold(field, "size") {
			values = append(values, "?")
			args = append(args, *size)
		} else {
			values = append(values, quoted)
		}
	}
	stmt := "INSERT INTO npc_types (" + strings.Join(targets, ",") + ") SELECT " +
		strings.Join(values, ",") + " FROM npc_types WHERE id = ? AND BINARY name = ?"
	insert := tx.Exec(stmt, append(args, id, expected)...)
	if insert.Error != nil {
		return nil, insert.Error
	}
	if insert.RowsAffected != 1 {
		return nil, operationalEditorConflict("NPC template changed. Select it again.")
	}
	var created models.NpcType
	if err := tx.Where("id = LAST_INSERT_ID()").Take(&created).Error; err != nil {
		return nil, err
	}
	if created.ID <= 0 || created.ID == id || created.Name != name || (size != nil && created.Size != *size) {
		return nil, operationalEditorConflict("Could not confirm the new NPC.")
	}
	return &created, nil
}

// Copy an existing point, never a caller-supplied list of group settings.
// Keep instance-specific filters and timers but leave assigned patrols behind.
type copyPosition struct {
	X, Y, Z, Heading *float32
}

type spawnCopyInput struct {
	Source   models.Spawn2 `json:"source"`
	Position *copyPosition `json:"position"`
	Version  int16         `json:"version"`
	Mode     string        `json:"mode"`
	Name     string        `json:"name"`
}

func parseSpawnCopy(c echo.Context) (zoneEdit, error) {
	var in spawnCopyInput
	if c.Bind(&in) != nil {
		return zoneEdit{}, errors.New("Invalid spawn copy")
	}
	return prepareSpawnCopy(in, nil)
}

func prepareSpawnCopy(in spawnCopyInput, copies map[int]models.Spawngroup) (zoneEdit, error) {
	if in.Source.ID <= 0 || in.Source.SpawngroupID <= 0 || in.Source.Zone.String == "" ||
		(in.Source.Version != -1 && in.Version != in.Source.Version) || in.Position == nil ||
		in.Position.X == nil || in.Position.Y == nil || in.Position.Z == nil || in.Position.Heading == nil ||
		*in.Position.Heading < 0 || *in.Position.Heading > 512 ||
		(in.Mode != "link" && in.Mode != "copy") || (in.Mode == "copy" && (strings.TrimSpace(in.Name) == "" || len(in.Name) > 64)) {
		return zoneEdit{}, errors.New("Invalid spawn copy")
	}
	expected, err := entryMap(in.Source.SpawngroupID, in.Source.Spawnentries)
	if err != nil || len(expected) == 0 {
		return zoneEdit{}, errors.New("Missing or invalid source entries")
	}
	expectedGroup := in.Source.Spawngroup
	if expectedGroup != nil {
		expectedGroup.Spawn2 = nil
	}
	in.Source.Spawngroup, in.Source.Spawnentries = nil, nil
	edit := zoneEdit{resources: []string{"spawn_2"}, readOnly: []string{"zone", "npc_type"},
		description: fmt.Sprintf("Duplicated spawn %d in %s (%s group)", in.Source.ID, in.Source.Zone.String, in.Mode)}
	if in.Mode == "link" {
		edit.readOnly = append(edit.readOnly, "spawngroup", "spawnentry")
	} else {
		edit.resources = append(edit.resources, "spawngroup", "spawnentry")
	}
	edit.apply = func(tx *gorm.DB) (any, error) {
		var zoneID int
		if err := tx.Raw("SELECT id FROM zone WHERE short_name=? AND version=? LIMIT 1 LOCK IN SHARE MODE",
			in.Source.Zone.String, in.Version).Scan(&zoneID).Error; err != nil {
			return nil, err
		}
		if zoneID == 0 {
			return nil, operationalEditorConflict("Zone no longer exists")
		}
		ids := make([]int, 0, len(expected))
		for id := range expected {
			ids = append(ids, id)
		}
		sort.Ints(ids)
		for _, id := range ids {
			if err := requireNPC(tx, id); err != nil {
				return nil, err
			}
		}
		var source models.Spawn2
		if err := tx.Clauses(lockRow).Take(&source, in.Source.ID).Error; err != nil {
			return nil, err
		}
		if !reflect.DeepEqual(source, in.Source) {
			return nil, operationalEditorConflict("Source spawn changed. Reload the zone.")
		}
		var group models.Spawngroup
		if err := tx.Clauses(lockRow).Take(&group, source.SpawngroupID).Error; err != nil {
			return nil, err
		}
		if expectedGroup != nil && !reflect.DeepEqual(group, *expectedGroup) {
			return nil, operationalEditorConflict("Source group changed. Reload the zone.")
		}
		var entries []models.Spawnentry
		if err := tx.Clauses(lockRow).Where("spawngroupID=?", group.ID).Order("npcID").Find(&entries).Error; err != nil {
			return nil, err
		}
		actual, err := entryMap(group.ID, entries)
		if err != nil || !reflect.DeepEqual(actual, expected) {
			return nil, operationalEditorConflict("Source group changed. Reload the zone.")
		}
		p := in.Position
		if copy, exists := copies[group.ID]; exists {
			group = copy
			for i := range entries {
				entries[i].SpawngroupID = group.ID
			}
		} else if in.Mode == "copy" {
			group.ID, group.Name = 0, in.Name
			if group.MaxX > group.MinX && group.MaxY > group.MinY {
				dx, dy := *p.X-source.X, *p.Y-source.Y
				group.MinX, group.MaxX = group.MinX+dx, group.MaxX+dx
				group.MinY, group.MaxY = group.MinY+dy, group.MaxY+dy
			}
			if err := tx.Omit(clause.Associations).Create(&group).Error; err != nil {
				return nil, err
			}
			for i := range entries {
				entries[i].SpawngroupID = group.ID
			}
			if err := tx.Omit(clause.Associations).Create(&entries).Error; err != nil {
				return nil, err
			}
			if copies != nil {
				copies[source.SpawngroupID] = group
			}
		}
		source.ID, source.SpawngroupID, source.Version, source.Pathgrid = 0, group.ID, in.Version, 0
		source.X, source.Y, source.Z, source.Heading = *p.X, *p.Y, *p.Z, *p.Heading
		if err := tx.Omit(clause.Associations).Create(&source).Error; err != nil {
			return nil, err
		}
		source.Spawngroup, source.Spawnentries = &group, entries
		return source, nil
	}
	return edit, nil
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
