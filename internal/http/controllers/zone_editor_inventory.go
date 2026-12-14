package controllers

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"

	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// These tables participate in the inventory transaction only. In particular,
// their composite keys cannot be addressed through the generic row editor.
func transactionTable(resource string) models.Modelable {
	switch resource {
	case "merchantlist":
		return &models.Merchantlist{}
	case "item":
		return &models.Item{}
	case "loottable":
		return &models.Loottable{}
	case "loottable_entry":
		return &models.LoottableEntry{}
	case "lootdrop":
		return &models.Lootdrop{}
	case "lootdrop_entry":
		return &models.LootdropEntry{}
	case "global_loot":
		return &models.GlobalLoot{}
	}
	return editorTable(resource)
}

func inventoryResources(kind string) (writes, reads []string) {
	if kind == "merchant" {
		return []string{"npc_type", "merchantlist"}, []string{"item"}
	}
	return []string{"npc_type", "loottable", "loottable_entry", "lootdrop", "lootdrop_entry"}, []string{"item", "global_loot"}
}

type inventoryItem struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
	Icon int    `json:"icon"`
}

type inventorySnapshot struct {
	NPCID    int                     `json:"npc_id"`
	Name     string                  `json:"name"`
	ListID   uint                    `json:"list_id"`
	Users    int64                   `json:"users"`
	Global   int64                   `json:"global"`
	Table    *models.Loottable       `json:"table,omitempty"`
	Drops    []models.Lootdrop       `json:"drops,omitempty"`
	Links    []models.LoottableEntry `json:"links,omitempty"`
	Shared   map[uint]int            `json:"shared,omitempty"`
	Loot     []models.LootdropEntry  `json:"loot,omitempty"`
	Stock    []models.Merchantlist   `json:"stock,omitempty"`
	Items    map[int]inventoryItem   `json:"items,omitempty"`
	Revision string                  `json:"revision"`
}

func (z *ZoneEditorController) readSceneRecord(c echo.Context) error {
	kind := c.Param("resource")
	if kind != "loot" && kind != "merchant" {
		return z.readPath(c)
	}
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		return c.JSON(http.StatusBadRequest, echo.Map{"error": "Invalid NPC"})
	}
	writes, reads := inventoryResources(kind)
	db, _, problem := z.authorizedDatabase(c, false, append(writes, reads...))
	if problem != nil {
		return c.JSON(problem.Code, echo.Map{"error": problem.Message})
	}
	var snapshot inventorySnapshot
	err = db.Transaction(func(tx *gorm.DB) error {
		return snapshot.load(tx, id, kind, false)
	})
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return c.JSON(http.StatusNotFound, echo.Map{"error": "NPC or assigned list was not found"})
		}
		c.Logger().Errorf("Sage inventory read: %v", err)
		return c.JSON(http.StatusInternalServerError, echo.Map{"error": "Could not read NPC inventory"})
	}
	c.Response().Header().Set("Cache-Control", "no-store")
	return c.JSON(http.StatusOK, snapshot)
}

// Pair the rows with their membership in a single snapshot. The digest is
// recalculated from locked database rows before any copy, removal or edit.
func (s *inventorySnapshot) load(tx *gorm.DB, id int, kind string, lock bool) error {
	query := func() *gorm.DB {
		if lock {
			return tx.Clauses(lockRow)
		}
		return tx
	}
	var npc models.NpcType
	if err := query().Select("id, name, loottable_id, merchant_id").Where("id = ?", id).Take(&npc).Error; err != nil {
		return err
	}
	s.NPCID, s.Name = id, npc.Name
	s.ListID = npc.LoottableId
	column := "loottable_id"
	if kind == "merchant" {
		s.ListID, column = npc.MerchantId, "merchant_id"
	}
	// Counts alone cannot identify a shared edit's scope. Hash the owners,
	// global rules and links in a stable order, without exposing them in the
	// response. A drop may also affect owners of other loot tables.
	var owners []struct {
		ID     int
		ListID uint
	}
	var rules []models.GlobalLoot
	var usage []models.LoottableEntry
	if s.ListID != 0 {
		listIDs := []uint{s.ListID}
		if kind == "merchant" {
			if err := query().Where("merchantid = ?", s.ListID).Order("slot").Find(&s.Stock).Error; err != nil {
				return err
			}
		} else {
			s.Table = &models.Loottable{}
			if err := query().Where("id = ?", s.ListID).Take(s.Table).Error; err != nil {
				return err
			}
			if err := query().Where("loottable_id = ?", s.ListID).Order("lootdrop_id").Find(&s.Links).Error; err != nil {
				return err
			}
			if len(s.Links) > 0 {
				ids := make([]uint, 0, len(s.Links))
				for _, link := range s.Links {
					ids = append(ids, link.LootdropId)
				}
				if err := query().Where("id IN ?", ids).Order("id").Find(&s.Drops).Error; err != nil {
					return err
				}
				if err := query().Where("lootdrop_id IN ?", ids).Order("lootdrop_id, item_id").Find(&s.Loot).Error; err != nil {
					return err
				}
				if err := query().Select("loottable_id, lootdrop_id").Where("lootdrop_id IN ?", ids).
					Order("loottable_id, lootdrop_id").Find(&usage).Error; err != nil {
					return err
				}
				s.Shared = make(map[uint]int)
				for _, link := range usage {
					s.Shared[link.LootdropId]++
					if link.LoottableId != s.ListID && link.LoottableId != listIDs[len(listIDs)-1] {
						listIDs = append(listIDs, link.LoottableId)
					}
				}
			}
		}
		references := func() *gorm.DB {
			if lock {
				return tx.Clauses(shareGrid)
			}
			return tx
		}
		if err := references().Model(&models.NpcType{}).Select("id, "+column+" AS list_id").
			Where(column+" IN ?", listIDs).Order("id").Find(&owners).Error; err != nil {
			return err
		}
		for _, owner := range owners {
			if owner.ListID == s.ListID {
				s.Users++
			}
		}
		if kind == "loot" {
			if err := references().Where("loottable_id IN ?", listIDs).Order("id").Find(&rules).Error; err != nil {
				return err
			}
			for _, rule := range rules {
				if uint(rule.LoottableId) == s.ListID {
					s.Global++
				}
			}
		}
	}
	hash := sha256.New()
	encoder := json.NewEncoder(hash)
	for _, part := range []any{s, owners, rules, usage} {
		if err := encoder.Encode(part); err != nil {
			return err
		}
	}
	s.Revision = hex.EncodeToString(hash.Sum(nil))
	if lock {
		return nil
	}
	// Icons and display names are presentation data, not part of the write.
	ids := make([]int, 0, len(s.Loot)+len(s.Stock))
	for _, row := range s.Loot {
		ids = append(ids, row.ItemId)
	}
	for _, row := range s.Stock {
		ids = append(ids, row.Item)
	}
	if len(ids) > 0 {
		var items []inventoryItem
		if err := tx.Table("items").Select("id, name, icon").Where("id IN ?", ids).Find(&items).Error; err != nil {
			return err
		}
		s.Items = make(map[int]inventoryItem, len(items))
		for _, item := range items {
			s.Items[item.ID] = item
		}
	}
	return nil
}

type inventoryEdit struct {
	GroupID       int            `json:"group_id,omitempty"`
	Revisions     map[int]string `json:"revisions,omitempty"`
	NPCID         int            `json:"npc_id"`
	Revision      string         `json:"revision"`
	Scope         string         `json:"scope"`
	Action        string         `json:"action"`
	ItemID        int            `json:"item_id"`
	ReplacementID int            `json:"replacement_id"`
	Slot          uint           `json:"slot"`
	DropID        uint           `json:"drop_id"`
	Chance        *float32       `json:"chance"`
	Charges       *uint16        `json:"charges"`
	Equip         *bool          `json:"equip"`
	Multiplier    *uint8         `json:"multiplier"`
	Probability   *int           `json:"probability"`
	Level         *uint8         `json:"level"`
	Faction       *int16         `json:"faction"`
	AltCost       *uint16        `json:"alt_cost"`
}

var errInvalidInventoryEdit = errors.New("Invalid inventory edit")

// Zero is a legitimate chance, cost, or charge count. A missing or null
// field must never silently turn a partial request into a zero-value save.
func (in inventoryEdit) validFields(kind string) bool {
	if in.Action == "remove" {
		return true
	}
	if kind == "loot" {
		return in.Chance != nil && *in.Chance >= 0 && in.Charges != nil &&
			in.Equip != nil && in.Multiplier != nil && (in.Action != "add" || in.validLootRoll(nil))
	}
	return in.Probability != nil && *in.Probability >= 0 && *in.Probability <= 100 &&
		in.Level != nil && in.Faction != nil && in.AltCost != nil
}

// Some existing drops have chances above 100 or a zero multiplier. Keep
// either value when editing other fields, but never introduce it on a row.
func (in inventoryEdit) validLootRoll(row *models.LootdropEntry) bool {
	return (*in.Chance <= 100 || (row != nil && *in.Chance == row.Chance)) &&
		(*in.Multiplier > 0 || (row != nil && row.Multiplier == 0))
}

func parseInventoryEdit(c echo.Context, kind string) (zoneEdit, error) {
	var in inventoryEdit
	if c.Bind(&in) != nil || in.ItemID <= 0 || !in.validFields(kind) {
		return zoneEdit{}, errInvalidInventoryEdit
	}
	if in.Scope == "group" {
		if kind != "loot" || in.Action != "add" || in.GroupID <= 0 || len(in.Revisions) == 0 ||
			in.DropID != 0 || in.NPCID != 0 || in.ReplacementID != 0 {
			return zoneEdit{}, errInvalidInventoryEdit
		}
		for id, revision := range in.Revisions {
			if id <= 0 || len(revision) != sha256.Size*2 {
				return zoneEdit{}, errInvalidInventoryEdit
			}
		}
		writes, reads := inventoryResources(kind)
		return zoneEdit{
			resources: writes, readOnly: append(reads, "spawnentry"),
			description: fmt.Sprintf("add loot item %d to spawn group %d", in.ItemID, in.GroupID),
			apply:       in.addGroupLoot,
		}, nil
	}
	if in.NPCID <= 0 || len(in.Revision) != sha256.Size*2 || in.GroupID != 0 || len(in.Revisions) != 0 ||
		(in.Scope != "npc" && in.Scope != "shared") ||
		(in.Action != "add" && in.Action != "update" && in.Action != "remove" && in.Action != "replace") ||
		(in.Action == "replace" && (in.ReplacementID <= 0 || in.ReplacementID == in.ItemID)) ||
		(in.Action != "replace" && in.ReplacementID != 0) ||
		(kind == "loot" && in.Action != "add" && in.DropID == 0) {
		return zoneEdit{}, errInvalidInventoryEdit
	}
	writes, reads := inventoryResources(kind)
	description := fmt.Sprintf("%s %s item %d for NPC %d (%s)", in.Action, kind, in.ItemID, in.NPCID, in.Scope)
	if in.Action == "replace" {
		description += fmt.Sprintf(" with item %d", in.ReplacementID)
	}
	return zoneEdit{
		resources: writes, readOnly: reads,
		description: description,
		apply: func(tx *gorm.DB) (any, error) {
			var s inventorySnapshot
			if err := s.load(tx, in.NPCID, kind, true); err != nil {
				return nil, err
			}
			if s.Revision != in.Revision {
				return nil, operationalEditorConflict("Inventory changed. Reload before editing.")
			}
			if in.Action == "add" || in.Action == "replace" {
				itemID := in.ItemID
				if in.Action == "replace" {
					itemID = in.ReplacementID
				}
				if err := checkInventoryItem(tx, itemID); err != nil {
					return nil, err
				}
			}
			if kind == "merchant" {
				return in.editStock(tx, &s)
			}
			return in.editLoot(tx, &s)
		},
	}, nil
}

func checkInventoryItem(tx *gorm.DB, id int) error {
	var item models.Item
	err := tx.Clauses(shareGrid).Select("id").Where("id = ?", id).Take(&item).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return operationalEditorConflict("Item no longer exists.")
	}
	return err
}

// Lock and validate every recipient before the first write. Editing one
// owner's table can itself change the revisions of the remaining owners.
func (in inventoryEdit) addGroupLoot(tx *gorm.DB) (any, error) {
	var ids []int
	if err := tx.Model(&models.Spawnentry{}).Clauses(shareGrid).Where("spawngroupID = ?", in.GroupID).
		Order("npcID").Pluck("npcID", &ids).Error; err != nil {
		return nil, err
	}
	if len(ids) != len(in.Revisions) {
		return nil, operationalEditorConflict("Spawn group changed. Reload the zone.")
	}
	snapshots := make([]inventorySnapshot, len(ids))
	owners := make(map[uint]int64)
	for i, id := range ids {
		s := &snapshots[i]
		if err := s.load(tx, id, "loot", true); err != nil {
			return nil, err
		}
		if s.Revision != in.Revisions[id] {
			return nil, operationalEditorConflict("Loot or spawn group changed. Reload before editing.")
		}
		owners[s.ListID]++
	}
	if err := checkInventoryItem(tx, in.ItemID); err != nil {
		return nil, err
	}
	lists := make(map[int]uint)
	edited := make(map[uint]uint)
	for i, id := range ids {
		s := &snapshots[i]
		// Preserve sharing within the selected group, never with outside
		// owners or global loot. Unassigned NPCs get independent lists.
		if list, ok := edited[s.ListID]; ok {
			if list != s.ListID {
				if err := assignNPCList(tx, id, "loottable_id", list); err != nil {
					return nil, err
				}
			}
			lists[id] = list
			continue
		}
		in.NPCID, in.Scope = id, "npc"
		if s.ListID != 0 && s.Users == owners[s.ListID] && s.Global == 0 {
			in.Scope = "shared"
		}
		result, err := in.editLoot(tx, s)
		if err != nil {
			return nil, err
		}
		lists[id] = result.ListID
		if s.ListID != 0 {
			edited[s.ListID] = lists[id]
		}
	}
	return echo.Map{"list_ids": lists}, nil
}

func assignNPCList(tx *gorm.DB, npcID int, column string, id uint) error {
	return tx.Model(&models.NpcType{}).Where("id = ?", npcID).UpdateColumn(column, id).Error
}

func (in inventoryEdit) editStock(tx *gorm.DB, s *inventorySnapshot) (any, error) {
	var slot uint
	found := false
	for _, row := range s.Stock {
		if row.Slot >= slot {
			slot = row.Slot + 1
		}
		if (in.Action == "add" && row.Item == in.ItemID) || (in.Action == "replace" && row.Item == in.ReplacementID) {
			return nil, operationalEditorConflict("This merchant already sells that item.")
		}
		if row.Item == in.ItemID && row.Slot == in.Slot {
			found = true
		}
	}
	if !found && in.Action != "add" {
		return nil, operationalEditorConflict("Merchant slot no longer exists.")
	}
	listID := s.ListID
	if listID == 0 || (s.Users > 1 && in.Scope == "npc") {
		// There is no merchant table or auto-increment counter. Prefer the
		// NPC ID and reserve the chosen key before inserting the new stock.
		listID = uint(in.NPCID)
		var used int64
		if err := tx.Clauses(shareGrid).Model(&models.NpcType{}).Where("merchant_id = ?", listID).Count(&used).Error; err != nil {
			return nil, err
		}
		var existing []models.Merchantlist
		if err := tx.Clauses(lockRow).Where("merchantid = ?", listID).Find(&existing).Error; err != nil {
			return nil, err
		}
		if used > 0 || len(existing) > 0 {
			if err := tx.Raw(`SELECT 1 + GREATEST(COALESCE((SELECT MAX(merchantid) FROM merchantlist),0),
                COALESCE((SELECT MAX(merchant_id) FROM npc_types),0))`).Scan(&listID).Error; err != nil {
				return nil, err
			}
			if err := tx.Clauses(lockRow).Where("merchantid = ?", listID).Find(&existing).Error; err != nil {
				return nil, err
			}
			if err := tx.Clauses(shareGrid).Model(&models.NpcType{}).Where("merchant_id = ?", listID).Count(&used).Error; err != nil {
				return nil, err
			}
			if used > 0 || len(existing) != 0 || listID > 2147483647 {
				return nil, operationalEditorConflict("Could not allocate a new stock list.")
			}
		}
		if err := assignNPCList(tx, in.NPCID, "merchant_id", listID); err != nil {
			return nil, err
		}
		if len(s.Stock) > 0 {
			for i := range s.Stock {
				s.Stock[i].Merchantid = int(listID)
			}
			if err := tx.Omit(clause.Associations).CreateInBatches(&s.Stock, 250).Error; err != nil {
				return nil, err
			}
		}
	}
	values := map[string]any{"probability": in.Probability, "level_required": in.Level,
		"faction_required": in.Faction, "alt_currency_cost": in.AltCost}
	row := tx.Model(&models.Merchantlist{}).Where("merchantid=? AND slot=? AND item=?", listID, in.Slot, in.ItemID)
	var err error
	switch in.Action {
	case "add":
		if slot == 0 {
			slot = 1
		}
		values["merchantid"], values["slot"], values["item"] = listID, slot, in.ItemID
		values["classes_required"], values["max_status"] = 65535, 255
		values["min_expansion"], values["max_expansion"] = -1, -1
		err = tx.Table("merchantlist").Create(values).Error
	case "update", "replace":
		if in.Action == "replace" {
			values["item"] = in.ReplacementID
		}
		err = row.UpdateColumns(values).Error
	case "remove":
		err = row.Delete(&models.Merchantlist{}).Error
	}
	return echo.Map{"list_id": listID}, err
}

type lootEditResult struct {
	ListID uint `json:"list_id"`
	DropID uint `json:"drop_id"`
}

func (in inventoryEdit) editLoot(tx *gorm.DB, s *inventorySnapshot) (*lootEditResult, error) {
	var source *models.Lootdrop
	for i := range s.Drops {
		if s.Drops[i].ID == in.DropID {
			source = &s.Drops[i]
		}
	}
	if source == nil && in.DropID != 0 {
		return nil, operationalEditorConflict("Loot drop is no longer linked.")
	}
	var entries []models.LootdropEntry
	found := false
	for _, row := range s.Loot {
		if row.LootdropId != in.DropID {
			continue
		}
		entries = append(entries, row)
		if in.Action == "replace" && row.ItemId == in.ReplacementID {
			return nil, operationalEditorConflict("Item already belongs to this drop.")
		}
		if row.ItemId == in.ItemID {
			if in.Action != "remove" && !in.validLootRoll(&row) {
				return nil, errInvalidInventoryEdit
			}
			found = true
		}
	}
	if found && in.Action == "add" {
		return nil, operationalEditorConflict("Item already belongs to this drop.")
	}
	if !found && in.Action != "add" {
		return nil, operationalEditorConflict("Loot item no longer exists.")
	}
	listID := s.ListID
	clone := in.Scope == "npc" && (s.Users > 1 || s.Global > 0)
	if listID == 0 || clone {
		table := models.Loottable{MinExpansion: -1, MaxExpansion: -1}
		if s.Table != nil {
			table = *s.Table
		}
		table.ID, table.Name = 0, fmt.Sprintf("%s (#%d)", s.Name, in.NPCID)
		if err := tx.Omit(clause.Associations).Create(&table).Error; err != nil {
			return nil, err
		}
		listID = table.ID
		if err := assignNPCList(tx, in.NPCID, "loottable_id", listID); err != nil {
			return nil, err
		}
		for i := range s.Links {
			s.Links[i].LoottableId = listID
		}
		if len(s.Links) > 0 {
			if err := tx.Omit(clause.Associations).Create(&s.Links).Error; err != nil {
				return nil, err
			}
		}
	}
	dropID := in.DropID
	// Keep unchanged drops linked. Copy only the one being edited, including
	// its filters, sibling entries, and the table's existing roll settings.
	if source == nil || clone || (in.Scope == "npc" && s.Shared[dropID] > 1) {
		drop := models.Lootdrop{MinExpansion: -1, MaxExpansion: -1}
		if source != nil {
			drop = *source
		}
		drop.ID, drop.Name = 0, fmt.Sprintf("%s (#%d)", s.Name, in.NPCID)
		if err := tx.Omit(clause.Associations).Create(&drop).Error; err != nil {
			return nil, err
		}
		dropID = drop.ID
		if source == nil {
			link := models.LoottableEntry{LoottableId: listID, LootdropId: dropID, Probability: 100, Multiplier: 1}
			if err := tx.Omit(clause.Associations).Create(&link).Error; err != nil {
				return nil, err
			}
		} else {
			if err := tx.Model(&models.LoottableEntry{}).Where("loottable_id=? AND lootdrop_id=?", listID, in.DropID).
				UpdateColumn("lootdrop_id", dropID).Error; err != nil {
				return nil, err
			}
			for i := range entries {
				entries[i].LootdropId = dropID
			}
			if len(entries) > 0 {
				if err := tx.Omit(clause.Associations).CreateInBatches(&entries, 250).Error; err != nil {
					return nil, err
				}
			}
		}
	}
	values := map[string]any{"chance": in.Chance, "multiplier": in.Multiplier, "item_charges": in.Charges, "equip_item": in.Equip}
	row := tx.Model(&models.LootdropEntry{}).Where("lootdrop_id=? AND item_id=?", dropID, in.ItemID)
	var err error
	switch in.Action {
	case "add":
		values["lootdrop_id"], values["item_id"] = dropID, in.ItemID
		values["min_expansion"], values["max_expansion"] = -1, -1
		err = tx.Table("lootdrop_entries").Create(values).Error
	case "update", "replace":
		if in.Action == "replace" {
			values["item_id"] = in.ReplacementID
		}
		err = row.UpdateColumns(values).Error
	case "remove":
		err = row.Delete(&models.LootdropEntry{}).Error
	}
	return &lootEditResult{ListID: listID, DropID: dropID}, err
}
