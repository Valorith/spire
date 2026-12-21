package eqemuserver

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
	"golang.org/x/net/websocket"
)

func TestLiveInspectValidation(t *testing.T) {
	valid := liveInspectRequest{ID: 7, Kind: liveNPC, Token: 42, Name: "a_skeleton00"}
	if !valid.valid() {
		t.Fatal("expected valid NPC inspect request")
	}
	valid.Kind = livePlayer
	if !valid.valid() {
		t.Fatal("expected valid player inspect request")
	}
	valid.Kind = liveNPCCorpse
	if !valid.valid() {
		t.Fatal("expected valid NPC corpse inspect request")
	}
	valid.Kind = livePlayerCorpse
	if valid.valid() {
		t.Fatal("player corpse should not be accepted by live_inspect")
	}
	valid.Kind = liveNPC
	valid.Token = 0
	if valid.valid() {
		t.Fatal("zero token should be rejected")
	}
	valid.Token = 1
	valid.Name = "bad\x00name"
	if valid.valid() {
		t.Fatal("control chars in name should be rejected")
	}
}

func TestLiveInventoryRequestValidation(t *testing.T) {
	u32 := func(v uint32) *uint32 { return &v }
	i16 := func(v int16) *int16 { return &v }
	ip := func(v int) *int { return &v }

	// NPC loot edits
	for _, tc := range []struct {
		name string
		req  liveInventoryRequest
		want bool
	}{
		{"npc add item", liveInventoryRequest{ID: 5, Kind: liveNPC, Token: 9, Name: "Orc", Op: "add", ItemID: 1001, Charges: ip(2)}, true},
		{"npc add zero item", liveInventoryRequest{ID: 5, Kind: liveNPC, Token: 9, Name: "Orc", Op: "add", ItemID: 0}, false},
		{"npc update item", liveInventoryRequest{ID: 5, Kind: liveNPC, Token: 9, Name: "Orc", Op: "update", Index: u32(0), ItemID: 1001, Charges: ip(5)}, true},
		{"npc update missing index", liveInventoryRequest{ID: 5, Kind: liveNPC, Token: 9, Name: "Orc", Op: "update", ItemID: 1001, Charges: ip(5)}, false},
		{"npc remove item", liveInventoryRequest{ID: 5, Kind: liveNPCCorpse, Token: 9, Name: "Orc's corpse", Op: "remove", Index: u32(1), ItemID: 1001}, true},
		{"npc clear", liveInventoryRequest{ID: 5, Kind: liveNPC, Token: 9, Name: "Orc", Op: "clear"}, true},
		{"npc coin", liveInventoryRequest{ID: 5, Kind: liveNPC, Token: 9, Name: "Orc", Op: "coin", Platinum: u32(1), Gold: u32(2), Silver: u32(3), Copper: u32(4)}, true},
		{"npc coin overflow", liveInventoryRequest{ID: 5, Kind: liveNPC, Token: 9, Name: "Orc", Op: "coin", Platinum: u32(100000001), Gold: u32(0), Silver: u32(0), Copper: u32(0)}, false},
		{"pet loot rejected", liveInventoryRequest{ID: 5, Kind: livePet, Token: 9, Name: "Pet", Op: "clear"}, false},
		// Player inventory edits
		{"player set item", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "set_item", SlotID: i16(13), ExpectedItemID: u32(0), ItemID: 5001, Charges: ip(1)}, true},
		{"player set item negative slot", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "set_item", SlotID: i16(-1), ExpectedItemID: u32(0), ItemID: 5001}, false},
		{"player update item", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "update_item", SlotID: i16(251), ExpectedItemID: u32(5001), Charges: ip(10)}, true},
		{"player retain unlimited charges", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "update_item", SlotID: i16(13), ExpectedItemID: u32(5001), Charges: ip(-1)}, true},
		{"player invalid negative charges", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "update_item", SlotID: i16(13), ExpectedItemID: u32(5001), Charges: ip(-2)}, false},
		{"player cannot grant unlimited charges", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "set_item", SlotID: i16(13), ExpectedItemID: u32(0), ItemID: 5001, Charges: ip(-1)}, false},
		{"player cannot post database sentinel", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "update_item", SlotID: i16(13), ExpectedItemID: u32(5001), Charges: ip(32767)}, false},
		{"player remove item", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "remove_item", SlotID: i16(23), ExpectedItemID: u32(17005)}, true},
		{"player move item", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "move_item", FromSlot: i16(251), ToSlot: i16(13), ExpectedFromItemID: u32(5001), ExpectedToItemID: u32(0)}, true},
		{"player move same slot", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "move_item", FromSlot: i16(13), ToSlot: i16(13), ExpectedFromItemID: u32(5001), ExpectedToItemID: u32(0)}, false},
		{"player coin", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "set_coin", Platinum: u32(50), Gold: u32(10), Silver: u32(0), Copper: u32(0)}, true},
		{"too many augments", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "set_item", SlotID: i16(13), ExpectedItemID: u32(0), ItemID: 5001, Augments: &[]uint32{1, 2, 3, 4, 5, 6, 7}}, false},
		{"explicit empty augments", liveInventoryRequest{ID: 3, Kind: livePlayer, Token: 11, Name: "Wylin", Op: "update_item", SlotID: i16(13), ExpectedItemID: u32(5001), Charges: ip(1), Augments: &[]uint32{}}, true},
	} {
		if got := tc.req.valid(); got != tc.want {
			t.Errorf("%s: valid()=%v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestLiveInventoryAugmentsPreservesExplicitEmptyArray(t *testing.T) {
	var withEmpty liveInventoryRequest
	if err := json.Unmarshal([]byte(`{"id":3,"kind":0,"token":11,"name":"Wylin","op":"update_item","slot_id":13,"expected_item_id":5001,"charges":1,"augments":[]}`), &withEmpty); err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(withEmpty)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(encoded), `"augments":[]`) {
		t.Fatalf("expected explicit empty augments array to be preserved, got %s", encoded)
	}

	var omitted liveInventoryRequest
	if err := json.Unmarshal([]byte(`{"id":3,"kind":0,"token":11,"name":"Wylin","op":"update_item","slot_id":13,"expected_item_id":5001,"charges":1}`), &omitted); err != nil {
		t.Fatal(err)
	}
	encoded, err = json.Marshal(omitted)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), `"augments"`) {
		t.Fatalf("expected omitted augments to stay omitted, got %s", encoded)
	}
}

func TestLiveLootChargeBounds(t *testing.T) {
	for _, kind := range []uint8{liveNPC, liveNPCCorpse} {
		for _, op := range []string{"add", "update"} {
			req := liveInventoryRequest{ID: 5, Kind: kind, Token: 9, Name: "Orc", Op: op, ItemID: 1001}
			if op == "update" {
				req.Index = new(uint32)
			}
			if req.valid() != (op == "add") {
				t.Errorf("kind %d %s: only add may omit charges", kind, op)
			}
			for _, tc := range []struct {
				charges int
				want    bool
			}{
				{-1, false}, {0, true}, {32766, true}, {32767, false}, {32768, false}, {65535, false},
			} {
				req.Charges = &tc.charges
				if got := req.valid(); got != tc.want {
					t.Errorf("kind %d %s charges %d: valid()=%v, want %v", kind, op, tc.charges, got, tc.want)
				}
			}
		}
	}
}

func TestLiveInventoryRejectsInvalidHTTPRequests(t *testing.T) {
	e := echo.New()
	for _, body := range []string{
		`{"id":1,"kind":1,"token":2,"name":"Orc","op":"add","item_id":0}`,
		`{"id":1,"kind":1,"token":2,"name":"Orc","op":"add","item_id":1001,"charges":65535}`,
		`{"id":1,"kind":3,"token":2,"name":"Orc","op":"update","index":0,"item_id":1001,"charges":32767}`,
		`{"id":1,"kind":0,"token":2,"name":"Wylin","op":"move_item","from_slot":1,"to_slot":1,"expected_from_item_id":10,"expected_to_item_id":0}`,
		`{"id":1,"kind":1,"token":2,"name":"Orc","op":"clear","extra":true}`,
	} {
		r := httptest.NewRequest(http.MethodPost, "http://localhost/?zone=4&version=0&instance=0", strings.NewReader(body))
		r.RemoteAddr = "127.0.0.1:4450"
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		if err := (&Controller{}).liveInventory(e.NewContext(r, w)); err != nil || w.Code != http.StatusBadRequest {
			t.Errorf("invalid inventory body %s returned %d (%v)", body, w.Code, err)
		}
	}
}

func TestLiveFeedCallRelaysInspectAndEditPayloads(t *testing.T) {
	server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
		defer conn.Close()
		var login any
		if websocket.JSON.Receive(conn, &login) != nil {
			return
		}
		websocket.Message.Send(conn, `{"method":"login","data":{"status":"Ok"}}`)
		var req struct {
			Method string
			Params json.RawMessage
		}
		for websocket.JSON.Receive(conn, &req) == nil {
			switch req.Method {
			case "get_live_positions":
				websocket.Message.Send(conn, `{"method":"get_live_positions","data":{"status":"ok","full":true,"seq":1,"rows":"[]","removed":[]}}`)
			case "live_inspect":
				websocket.Message.Send(conn, `{"method":"live_inspect","data":{"status":"ok","kind":1,"editable":true,"coin":{"platinum":2,"gold":0,"silver":0,"copper":0},"items":[{"index":0,"item_id":1001,"name":"Cloth Cap","icon":523,"charges":1}]}}`)
			case "live_loot_edit":
				websocket.Message.Send(conn, `{"method":"live_loot_edit","data":{"status":"ok","kind":1,"editable":true,"coin":{"platinum":5,"gold":0,"silver":0,"copper":0},"items":[]}}`)
			default:
				t.Errorf("unexpected method %s", req.Method)
				return
			}
		}
	}))
	defer server.Close()

	var hub liveHub
	source := liveSource{liveZone: liveZone{4, 0, 0}, address: server.Listener.Addr().String()}
	frames, leave := hub.join(source, false, streamLiveZone)
	defer leave()
	select {
	case <-frames:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for initial live snapshot")
	}
	hub.mu.Lock()
	feed := hub.feeds[source]
	hub.mu.Unlock()

	inspectRes := feed.call(context.Background(), "live_inspect", liveInspectRequest{
		liveZone: liveZone{4, 0, 0}, ID: 7, Kind: liveNPC, Token: 99, Name: "a_skeleton00",
	})
	if inspectRes.status != "ok" || !strings.Contains(string(inspectRes.data), `"Cloth Cap"`) {
		t.Fatalf("unexpected inspect response: %+v (%s)", inspectRes.status, string(inspectRes.data))
	}

	p, g, s, c := uint32(5), uint32(0), uint32(0), uint32(0)
	editRes := feed.call(context.Background(), "live_loot_edit", liveInventoryRequest{
		liveZone: liveZone{4, 0, 0}, ID: 7, Kind: liveNPC, Token: 99, Name: "a_skeleton00", Op: "coin",
		Platinum: &p, Gold: &g, Silver: &s, Copper: &c,
	})
	if editRes.status != "ok" || !strings.Contains(string(editRes.data), `"platinum":5`) {
		t.Fatalf("unexpected edit response: %+v (%s)", editRes.status, string(editRes.data))
	}
}
