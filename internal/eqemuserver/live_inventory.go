package eqemuserver

import (
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"unicode"

	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/labstack/echo/v4"
)

type liveInspectRequest struct {
	liveZone
	ID    uint16 `json:"id"`
	Kind  uint8  `json:"kind"`
	Token uint32 `json:"token"`
	Name  string `json:"name"`
}

func (req liveInspectRequest) valid() bool {
	if req.ID == 0 || req.Token == 0 || req.Kind == livePlayerCorpse || req.Kind > livePlayerCorpse {
		return false
	}
	return len(req.Name) <= 128 && strings.TrimSpace(req.Name) != "" &&
		strings.IndexFunc(req.Name, unicode.IsControl) == -1
}

type liveInventoryRequest struct {
	liveZone
	ID                 uint16   `json:"id"`
	Kind               uint8    `json:"kind"`
	Token              uint32   `json:"token"`
	Name               string   `json:"name"`
	Op                 string   `json:"op"`
	Index              *uint32  `json:"index,omitempty"`
	ItemID             uint32   `json:"item_id,omitempty"`
	ExpectedItemID     *uint32  `json:"expected_item_id,omitempty"`
	Charges            *int     `json:"charges,omitempty"`
	Equip              *bool    `json:"equip,omitempty"`
	Attuned            *bool    `json:"attuned,omitempty"`
	Color              *uint32  `json:"color,omitempty"`
	Augments           *[]uint32 `json:"augments,omitempty"`
	SlotID             *int16   `json:"slot_id,omitempty"`
	FromSlot           *int16   `json:"from_slot,omitempty"`
	ToSlot             *int16   `json:"to_slot,omitempty"`
	ExpectedFromItemID *uint32  `json:"expected_from_item_id,omitempty"`
	ExpectedToItemID   *uint32  `json:"expected_to_item_id,omitempty"`
	ForceEmpty         *bool    `json:"force_empty,omitempty"`
	Platinum           *uint32  `json:"platinum,omitempty"`
	Gold               *uint32  `json:"gold,omitempty"`
	Silver             *uint32  `json:"silver,omitempty"`
	Copper             *uint32  `json:"copper,omitempty"`
}

func (req liveInventoryRequest) zoneMethod() string {
	switch req.Kind {
	case livePlayer:
		return "live_inventory_edit"
	case liveNPC, liveNPCCorpse:
		return "live_loot_edit"
	default:
		return ""
	}
}

func validCoinBounds(p, g, s, c *uint32, limit uint32) bool {
	return p != nil && g != nil && s != nil && c != nil &&
		*p <= limit && *g <= limit && *s <= limit && *c <= limit
}

// EQEmu uses signed 16-bit charges and reserves 32767 for unlimited items.
const maxLiveItemCharges = 32766

func (req liveInventoryRequest) valid() bool {
	if req.ID == 0 || req.Token == 0 || len(req.Name) > 128 ||
		strings.TrimSpace(req.Name) == "" || strings.IndexFunc(req.Name, unicode.IsControl) != -1 {
		return false
	}
	if req.Augments != nil && len(*req.Augments) > 6 {
		return false
	}
	finiteCharges := req.Charges != nil && *req.Charges >= 0 && *req.Charges <= maxLiveItemCharges
	switch req.Kind {
	case liveNPC, liveNPCCorpse:
		switch req.Op {
		case "add":
			return req.ItemID > 0 && (req.Charges == nil || finiteCharges)
		case "update":
			return req.Index != nil && req.ItemID > 0 && finiteCharges
		case "remove":
			return req.Index != nil && req.ItemID > 0
		case "clear":
			return req.ItemID == 0 && req.Index == nil
		case "coin":
			return validCoinBounds(req.Platinum, req.Gold, req.Silver, req.Copper, 100000000)
		}
	case livePlayer:
		switch req.Op {
		case "set_item":
			return req.SlotID != nil && *req.SlotID >= 0 && req.ExpectedItemID != nil && req.ItemID > 0 &&
				(req.Charges == nil || finiteCharges)
		case "update_item":
			// An existing unlimited item is read as -1. The zone verifies the
			// source item before allowing that value to be retained.
			return req.SlotID != nil && *req.SlotID >= 0 && req.ExpectedItemID != nil && *req.ExpectedItemID > 0 &&
				(finiteCharges || (req.Charges != nil && *req.Charges == -1))
		case "remove_item":
			return req.SlotID != nil && *req.SlotID >= 0 && req.ExpectedItemID != nil && *req.ExpectedItemID > 0
		case "move_item":
			return req.FromSlot != nil && *req.FromSlot >= 0 && req.ToSlot != nil && *req.ToSlot >= 0 &&
				*req.FromSlot != *req.ToSlot && req.ExpectedFromItemID != nil && *req.ExpectedFromItemID > 0 &&
				req.ExpectedToItemID != nil
		case "set_coin":
			return validCoinBounds(req.Platinum, req.Gold, req.Silver, req.Copper, 2000000000)
		}
	}
	return false
}

func (a *Controller) liveInspect(c echo.Context) error {
	return liveResponse(c, a.handleLiveInspect(c))
}

func (a *Controller) handleLiveInspect(c echo.Context) error {
	c.Response().Header().Set("Cache-Control", "no-store, no-transform")
	zone, err := parseLiveZone(c)
	if err != nil {
		return err
	}
	id, idErr := strconv.ParseUint(c.QueryParam("id"), 10, 16)
	kind, kindErr := strconv.ParseUint(c.QueryParam("kind"), 10, 8)
	token, tokErr := strconv.ParseUint(c.QueryParam("token"), 10, 32)
	req := liveInspectRequest{
		liveZone: zone,
		ID:       uint16(id),
		Kind:     uint8(kind),
		Token:    uint32(token),
		Name:     c.QueryParam("name"),
	}
	if idErr != nil || kindErr != nil || tokErr != nil || !req.valid() {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid live inspect request")
	}

	release, ok := a.liveLimits.acquire(request.GetUser(c).ID, "inspect")
	if !ok {
		return c.JSON(http.StatusTooManyRequests, echo.Map{"error": "Live request limit reached"})
	}
	defer release()

	route, game, manage := a.liveAccess(c, zone)
	if route.world == "" {
		return c.JSON(http.StatusOK, echo.Map{"status": "disabled"})
	}
	source, active := a.live.source(route, zone)
	if !active {
		return c.JSON(http.StatusOK, echo.Map{"status": "stale"})
	}
	if zone.Instance != 0 {
		var instanceID uint32
		if err := game.WithContext(c.Request().Context()).Table("instance_list").Select("id").
			Where("zone = ? AND version = ? AND id = ?", zone.Zone, zone.Version, zone.Instance).
			Row().Scan(&instanceID); err != nil || instanceID != zone.Instance {
			return c.JSON(http.StatusOK, echo.Map{"status": "stale"})
		}
	}

	a.live.mu.Lock()
	feed := a.live.feeds[source]
	a.live.mu.Unlock()
	if feed == nil {
		return c.JSON(http.StatusOK, echo.Map{"status": "stale"})
	}

	res := feed.call(c.Request().Context(), "live_inspect", req)
	if res.status != "ok" || len(res.data) == 0 {
		return c.JSON(http.StatusOK, echo.Map{"status": res.status})
	}
	if !manage {
		var body map[string]any
		if json.Unmarshal(res.data, &body) == nil {
			body["editable"] = false
			return c.JSON(http.StatusOK, body)
		}
	}
	return c.JSONBlob(http.StatusOK, res.data)
}

func (a *Controller) liveInventory(c echo.Context) error {
	return liveResponse(c, a.handleLiveInventory(c))
}

func (a *Controller) handleLiveInventory(c echo.Context) error {
	c.Response().Header().Set("Cache-Control", "no-store, no-transform")
	if !liveRequestOrigin(c) {
		return echo.NewHTTPError(http.StatusForbidden, "GM actions require a local session or sign-in")
	}
	zone, err := parseLiveZone(c)
	if err != nil {
		return err
	}
	r := c.Request()
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		return echo.NewHTTPError(http.StatusUnsupportedMediaType)
	}
	decoder := json.NewDecoder(http.MaxBytesReader(c.Response(), r.Body, 4096))
	decoder.DisallowUnknownFields()
	var req liveInventoryRequest
	if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid live inventory edit")
	}
	if !req.valid() {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid live inventory edit")
	}

	release, ok := a.liveLimits.acquire(request.GetUser(c).ID, "command")
	if !ok {
		return c.JSON(http.StatusTooManyRequests, echo.Map{"error": "Live request limit reached"})
	}
	defer release()

	route, game, manage := a.liveAccess(c, zone)
	if route.world == "" || !manage {
		return c.JSON(http.StatusOK, echo.Map{"status": "disabled"})
	}
	source, active := a.live.source(route, zone)
	if !active {
		return c.JSON(http.StatusOK, echo.Map{"status": "stale"})
	}
	if zone.Instance != 0 {
		var instanceID uint32
		if err := game.WithContext(c.Request().Context()).Table("instance_list").Select("id").
			Where("zone = ? AND version = ? AND id = ?", zone.Zone, zone.Version, zone.Instance).
			Row().Scan(&instanceID); err != nil || instanceID != zone.Instance {
			return c.JSON(http.StatusOK, echo.Map{"status": "stale"})
		}
	}

	req.liveZone = zone
	a.live.mu.Lock()
	feed := a.live.feeds[source]
	a.live.mu.Unlock()
	if feed == nil {
		return c.JSON(http.StatusOK, echo.Map{"status": "stale"})
	}

	event := struct {
		liveInventoryRequest
		Status string `json:"status"`
	}{req, "requested"}
	payload, err := json.Marshal(event)
	if err != nil || a.userevent == nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "Action audit unavailable")
	}
	auditID, err := a.userevent.BeginEditorAction(c, "SAGE_LIVE_INVENTORY", string(payload))
	if err != nil || auditID == 0 {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "Action audit unavailable")
	}
	res := feed.call(c.Request().Context(), req.zoneMethod(), req)
	event.Status = res.status
	payload, _ = json.Marshal(event)
	notification, _ := json.Marshal(struct {
		EventID uint   `json:"event_id"`
		Action  string `json:"action"`
		Status  string `json:"status"`
	}{auditID, req.zoneMethod() + ":" + req.Op, event.Status})
	if err := a.userevent.FinishEditorAction(c, auditID, string(payload), string(notification)); err != nil {
		c.Logger().Errorf("Could not record result for live inventory action %d (status=%q): %v", auditID, event.Status, err)
	}
	if res.status != "ok" || len(res.data) == 0 {
		return c.JSON(http.StatusOK, echo.Map{"status": res.status})
	}
	return c.JSONBlob(http.StatusOK, res.data)
}
