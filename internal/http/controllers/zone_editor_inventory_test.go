package controllers

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
)

func inventoryValue[T any](value T) *T { return &value }

// Two editors (or a retry after a slow response) can submit the same
// revision before either receives a reply. Only one may clone the list.
func saveInventoryConcurrently(t *testing.T, server *echo.Echo, path string, edit inventoryEdit) {
	t.Helper()
	data, err := json.Marshal(edit)
	if err != nil {
		t.Fatal(err)
	}
	const clients = 8
	start := make(chan struct{})
	responses := make(chan int, clients)
	for range clients {
		go func() {
			<-start
			responses <- sendEditorRequest(server, http.MethodPost, path, data).Code
		}()
	}
	close(start)
	counts := map[int]int{}
	for range clients {
		counts[<-responses]++
	}
	if counts[http.StatusOK] != 1 || counts[http.StatusConflict] != clients-1 {
		t.Fatalf("%s concurrent results %v, want one save and %d conflicts", path, counts, clients-1)
	}
}

func TestZoneEditorInventory(t *testing.T) {
	db := zoneTestDatabase(t)
	db.Config.DisableForeignKeyConstraintWhenMigrating = true
	if err := db.Migrator().CreateTable(&models.Loottable{}, &models.LoottableEntry{},
		&models.Lootdrop{}, &models.LootdropEntry{}, &models.Merchantlist{}); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string) {
		t.Helper()
		if err := db.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	check := func(sql string, want int) {
		t.Helper()
		var n int
		if err := db.Raw(sql).Scan(&n).Error; err != nil || n != want {
			t.Fatalf("%s: %d (%v), want %d", sql, n, err, want)
		}
	}
	exec("CREATE TABLE npc_types(id INT PRIMARY KEY, name VARCHAR(64), loottable_id INT, merchant_id INT) ENGINE=InnoDB")
	exec("CREATE TABLE items(id INT PRIMARY KEY, name VARCHAR(64), icon INT) ENGINE=InnoDB")
	exec("CREATE TABLE global_loot(id INT PRIMARY KEY, loottable_id INT, zone VARCHAR(64)) ENGINE=InnoDB")
	exec("ALTER TABLE merchantlist ADD PRIMARY KEY(merchantid, slot), ADD UNIQUE(merchantid, item)")
	exec("ALTER TABLE loottable_entries ADD PRIMARY KEY(loottable_id, lootdrop_id)")
	exec("ALTER TABLE lootdrop_entries ADD PRIMARY KEY(lootdrop_id, item_id)")
	exec("INSERT INTO items VALUES (1,'Bone chips',780),(2,'Robe',880),(3,'Key',901),(4,'Pearl',760)")
	exec("INSERT INTO npc_types VALUES (1,'a_rat',5,1),(2,'an_orc',5,1),(3,'a_mob',0,0),(4,'an_elf',6,0)")
	exec("INSERT INTO loottable(id,name,mincash) VALUES (5,'a_table',12),(6,'other',1)")
	exec("INSERT INTO lootdrop(id,name,min_expansion) VALUES (9,'Bones',3),(10,'Armor',1)")
	exec("INSERT INTO loottable_entries(loottable_id,lootdrop_id,multiplier,probability) VALUES (5,9,2,30),(5,10,2,40),(6,9,1,50)")
	exec("INSERT INTO lootdrop_entries(lootdrop_id,item_id,chance,multiplier,content_flags) VALUES (9,1,20,1,'flag'),(9,3,40,1,'sibling'),(10,2,30,1,NULL)")
	exec("INSERT INTO merchantlist(merchantid,slot,item,level_required,probability,bucket_name) VALUES (1,2,4,30,90,'season'), (1,4,1,5,100,'')")
	server := editorServer(database.NewResolver(database.NewConnections(db, db, nil), nil, nil, nil))
	request := func(method, path string, body any, status int) inventorySnapshot {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		rec := sendEditorRequest(server, method, path, data)
		if rec.Code != status {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, rec.Code, status, rec.Body.String())
		}
		var snapshot inventorySnapshot
		if status == 200 && method == http.MethodGet {
			if err := json.Unmarshal(rec.Body.Bytes(), &snapshot); err != nil || len(snapshot.Revision) != 64 {
				t.Fatalf("bad snapshot: %s", rec.Body.String())
			}
		}
		return snapshot
	}
	read := func(path string) inventorySnapshot { return request("GET", path, nil, 200) }
	loot := read("/loot/1")
	if loot.Users != 2 || loot.Shared[9] != 2 || loot.Items[1].Name != "Bone chips" {
		t.Fatalf("unexpected loot: %+v", loot)
	}
	change := inventoryEdit{NPCID: 1, Revision: loot.Revision, Scope: "npc", Action: "update", ItemID: 1, DropID: 9,
		Chance: inventoryValue[float32](7.25), Charges: inventoryValue[uint16](5),
		Multiplier: inventoryValue[uint8](2), Equip: inventoryValue(true)}
	t.Run("ownership and global scope change with identical counts", func(t *testing.T) {
		shared := change
		shared.Scope = "shared"
		// A different NPC now uses the other table linked to drop 9.
		exec("UPDATE npc_types SET loottable_id=IF(id=3,6,0) WHERE id IN (3,4)")
		request("POST", "/loot", shared, 409)
		exec("UPDATE npc_types SET loottable_id=IF(id=4,6,0) WHERE id IN (3,4)")
		exec("INSERT INTO global_loot VALUES (7,6,'befallen')")
		shared.Revision = read("/loot/1").Revision
		exec("UPDATE global_loot SET zone='butcher' WHERE id=7")
		request("POST", "/loot", shared, 409)
		exec("DELETE FROM global_loot WHERE id=7")
		check("SELECT COUNT(*) FROM lootdrop_entries WHERE lootdrop_id=9 AND item_id=1 AND chance=20", 1)
		stock := inventoryEdit{NPCID: 1, Revision: read("/merchant/1").Revision, Scope: "shared", Action: "remove", Slot: 2, ItemID: 4}
		exec("UPDATE npc_types SET merchant_id=IF(id=3,1,0) WHERE id IN (2,3)")
		request("POST", "/merchant", stock, 409)
		check("SELECT COUNT(*) FROM merchantlist WHERE merchantid=1 AND slot=2", 1)
		exec("UPDATE npc_types SET merchant_id=IF(id=2,1,0) WHERE id IN (2,3)")
	})
	incomplete := change
	incomplete.Equip = nil
	request("POST", "/loot", incomplete, 400)
	incomplete = change
	incomplete.Chance = inventoryValue[float32](101)
	request("POST", "/loot", incomplete, 400)
	saveInventoryConcurrently(t, server, "/loot", change)
	request("POST", "/loot", change, 409)
	check("SELECT COUNT(*) FROM npc_types WHERE id=1 AND loottable_id<>5", 1)
	check("SELECT COUNT(*) FROM lootdrop_entries WHERE lootdrop_id=9 AND item_id=1 AND chance=20", 1)
	check("SELECT COUNT(*) FROM lootdrop_entries WHERE lootdrop_id<>9 AND item_id=1 AND chance=7.25 AND equip_item=1 AND item_charges=5 AND content_flags='flag'", 1)
	check("SELECT COUNT(*) FROM lootdrop_entries WHERE item_id=3 AND content_flags='sibling'", 2)
	check("SELECT COUNT(*) FROM loottable_entries WHERE loottable_id>6 AND lootdrop_id<>9 AND probability=30 AND multiplier=2", 1)
	check("SELECT COUNT(*) FROM loottable_entries WHERE lootdrop_id=10", 2)
	check("SELECT COUNT(*) FROM loottable WHERE mincash=12", 2)
	// The drop, but not the table, still has more than one owner.
	change.NPCID, change.Revision, change.Action, change.ItemID = 2, read("/loot/2").Revision, "remove", 3
	request("POST", "/loot", change, 200)
	check("SELECT COUNT(*) FROM npc_types WHERE id=2 AND loottable_id=5", 1)
	check("SELECT COUNT(*) FROM loottable_entries JOIN lootdrop_entries USING(lootdrop_id) WHERE loottable_id=5 AND item_id=3", 0)
	check("SELECT COUNT(*) FROM loottable_entries JOIN lootdrop_entries USING(lootdrop_id) WHERE loottable_id=6 AND item_id=3", 1)
	change.NPCID, change.Revision, change.Action, change.ItemID, change.DropID = 3, read("/loot/3").Revision, "add", 2, 0
	exec("CREATE TRIGGER reject_item BEFORE INSERT ON lootdrop_entries FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='forced failure'")
	request("POST", "/loot", change, 500)
	exec("DROP TRIGGER reject_item")
	check("SELECT COUNT(*) FROM loottable", 3)
	check("SELECT loottable_id FROM npc_types WHERE id=3", 0)
	request("POST", "/loot", change, 200)
	if after := read("/loot/3"); len(after.Loot) != 1 || after.Loot[0].ItemId != 2 || len(after.Links) != 1 {
		t.Fatalf("bad new drop: %+v", after)
	}
	stock := read("/merchant/1")
	item := inventoryEdit{NPCID: 1, Revision: stock.Revision, Scope: "npc", Action: "add", ItemID: 3,
		Level: inventoryValue[uint8](12), Probability: inventoryValue(75), Faction: inventoryValue[int16](-100)}
	request("POST", "/merchant", item, 400)
	item.AltCost = inventoryValue[uint16](0)
	saveInventoryConcurrently(t, server, "/merchant", item)
	check("SELECT COUNT(*) FROM merchantlist WHERE merchantid=1", 2)
	check("SELECT COUNT(*) FROM merchantlist WHERE merchantid<>1 AND slot=5 AND item=3 AND level_required=12 AND probability=75 AND faction_required=-100", 1)
	check("SELECT COUNT(*) FROM merchantlist WHERE bucket_name='season'", 2)
	item.Revision = read("/merchant/1").Revision
	request("POST", "/merchant", item, 409)
	item.ItemID = 99
	request("POST", "/merchant", item, 409)
	item.ItemID, item.Slot, item.Action, item.Level = 4, 2, "update", inventoryValue[uint8](17)
	request("POST", "/merchant", item, 200)
	check("SELECT COUNT(*) FROM merchantlist WHERE merchantid<>1 AND level_required=17 AND bucket_name='season'", 1)
	item.Revision, item.Action = read("/merchant/1").Revision, "remove"
	request("POST", "/merchant", item, 200)
	check("SELECT COUNT(*) FROM merchantlist WHERE item=4", 1)
	item.NPCID, item.Revision, item.ItemID, item.Action = 3, read("/merchant/3").Revision, 2, "add"
	request("POST", "/merchant", item, 200)
	check("SELECT COUNT(*) FROM merchantlist WHERE merchantid=3 AND slot=1", 1)
	// The same drop is referenced by two tables. Editing both is explicit.
	change = inventoryEdit{NPCID: 2, Revision: read("/loot/2").Revision, Scope: "shared", Action: "update",
		ItemID: 2, DropID: 10, Chance: inventoryValue[float32](0), Charges: inventoryValue[uint16](0),
		Multiplier: inventoryValue[uint8](1), Equip: inventoryValue(false)}
	request("POST", "/loot", change, 200)
	check("SELECT COUNT(*) FROM loottable_entries JOIN lootdrop_entries USING(lootdrop_id) WHERE item_id=2 AND lootdrop_id=10 AND chance=0 AND item_charges=0", 2)
	// A global rule alone is enough to require a private copy. A new
	// reference after the initial read invalidates the old permission scope.
	change.NPCID, change.DropID, change.ItemID, change.Scope = 4, 9, 1, "npc"
	change.Revision = read("/loot/4").Revision
	exec("INSERT INTO global_loot VALUES(1,6,'befallen')")
	request("POST", "/loot", change, 409)
	change.Revision = read("/loot/4").Revision
	request("POST", "/loot", change, 200)
	check("SELECT COUNT(*) FROM npc_types WHERE id=4 AND loottable_id<>6", 1)
	check("SELECT COUNT(*) FROM lootdrop_entries WHERE lootdrop_id=9 AND item_id=1 AND chance=20", 1)
	check("SELECT COUNT(*) FROM global_loot WHERE loottable_id=6", 1)
	// Selecting a shared merchant must leave all its users on that list.
	exec("UPDATE npc_types SET merchant_id=3 WHERE id=4")
	item.Revision, item.Scope, item.Action, item.Slot = read("/merchant/3").Revision, "shared", "update", 1
	item.Probability = inventoryValue(0)
	request("POST", "/merchant", item, 200)
	check("SELECT COUNT(*) FROM npc_types WHERE merchant_id=3", 2)
	check("SELECT COUNT(*) FROM merchantlist WHERE merchantid=3 AND item=2 AND probability=0", 1)
	// Repair a dangling item reference on just one merchant. Replacing
	// keeps the slot and custom filters, even after splitting the list.
	exec("INSERT INTO merchantlist(merchantid,slot,item,bucket_name) VALUES (3,8,99,'festival')")
	item.Revision, item.Action, item.Scope = read("/merchant/3").Revision, "replace", "npc"
	item.ItemID, item.Slot, item.ReplacementID = 99, 8, 2
	request("POST", "/merchant", item, 409)
	item.ReplacementID = 100
	request("POST", "/merchant", item, 409)
	item.ReplacementID = 4
	request("POST", "/merchant", item, 200)
	check("SELECT COUNT(*) FROM merchantlist WHERE merchantid=3 AND slot=8 AND item=99", 1)
	check("SELECT COUNT(*) FROM merchantlist m JOIN npc_types n ON m.merchantid=n.merchant_id WHERE n.id=3 AND slot=8 AND item=4 AND bucket_name='festival'", 1)
	// A loot replacement must stay within the selected drop.
	change.NPCID, change.Revision, change.DropID = 4, read("/loot/4").Revision, read("/loot/4").Links[0].LootdropId
	change.Action, change.ReplacementID = "replace", 3
	request("POST", "/loot", change, 409)
	change.ReplacementID = 4
	request("POST", "/loot", change, 200)
	check("SELECT COUNT(*) FROM lootdrop_entries WHERE item_id=4 AND content_flags='flag'", 1)
	check("SELECT COUNT(*) FROM lootdrop_entries WHERE lootdrop_id=9 AND item_id=1", 1)
	// Preserve unusual rolls only on their original entry, even when
	// changing the charges requires a private copy of a global drop.
	exec("INSERT INTO npc_types VALUES (5,'a_guard',6,0)")
	exec("UPDATE lootdrop_entries SET chance=112.5, multiplier=0, item_charges=1 WHERE lootdrop_id=9 AND item_id=1")
	roll := inventoryEdit{NPCID: 5, Revision: read("/loot/5").Revision, Scope: "npc", Action: "update",
		DropID: 9, ItemID: 1, Chance: inventoryValue[float32](112.5), Multiplier: inventoryValue[uint8](0),
		Charges: inventoryValue[uint16](7), Equip: inventoryValue(true)}
	invalid := roll
	invalid.Chance = inventoryValue[float32](105)
	request("POST", "/loot", invalid, 400)
	invalid = roll
	invalid.ItemID, invalid.Chance = 3, inventoryValue[float32](40)
	request("POST", "/loot", invalid, 400)
	invalid.Action = "add"
	request("POST", "/loot", invalid, 400)
	request("POST", "/loot", roll, 200)
	check("SELECT COUNT(*) FROM lootdrop_entries WHERE lootdrop_id<>9 AND item_id=1 AND chance=112.5 AND multiplier=0 AND item_charges=7 AND equip_item=1", 1)
	check("SELECT COUNT(*) FROM lootdrop_entries WHERE lootdrop_id=9 AND item_id=1 AND chance=112.5 AND multiplier=0 AND item_charges=1", 1)
	for _, resource := range []string{"lootdrop", "loottable", "merchantlist", "item", "lootdrop_entry", "loottable_entry", "global_loot"} {
		request("PATCH", "/"+resource+"/1", echo.Map{"expected": echo.Map{"name": "x"}, "changes": echo.Map{"name": "y"}}, 400)
	}
	t.Run("group loot checks the whole group and isolates other table users", func(t *testing.T) {
		exec("CREATE TABLE spawnentry (spawngroupID INT, npcID INT, PRIMARY KEY(spawngroupID,npcID)) ENGINE=InnoDB")
		exec("INSERT INTO npc_types VALUES (21,'a_rat',5,0),(22,'a_bat',5,0),(23,'a_bug',0,0),(24,'outside',5,0)")
		exec("INSERT INTO spawnentry VALUES (12,21),(12,22),(12,23)")
		edit := inventoryEdit{GroupID: 12, Scope: "group", Action: "add", ItemID: 4,
			Chance: inventoryValue[float32](12.5), Charges: inventoryValue[uint16](3),
			Multiplier: inventoryValue[uint8](2), Equip: inventoryValue(true),
			Revisions: map[int]string{21: read("/loot/21").Revision, 22: read("/loot/22").Revision}}
		request("POST", "/loot", edit, 409)
		edit.Revisions[23] = edit.Revisions[21]
		request("POST", "/loot", edit, 409)
		check("SELECT COUNT(*) FROM npc_types WHERE id IN (21,22,24) AND loottable_id=5", 3)
		edit.Revisions[23] = read("/loot/23").Revision
		request("POST", "/loot", edit, 200)
		request("POST", "/loot", edit, 409)
		check("SELECT COUNT(*) FROM npc_types WHERE id=24 AND loottable_id=5", 1)
		check("SELECT COUNT(DISTINCT loottable_id) FROM npc_types WHERE id IN (21,22) AND loottable_id<>5", 1)
		check("SELECT COUNT(*) FROM npc_types n JOIN loottable_entries l ON n.loottable_id=l.loottable_id JOIN lootdrop_entries d ON d.lootdrop_id=l.lootdrop_id WHERE n.id IN (21,22,23) AND d.item_id=4 AND d.chance=12.5 AND d.item_charges=3 AND d.multiplier=2 AND d.equip_item=1", 3)
	})
}
