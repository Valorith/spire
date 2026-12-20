package eqemuserver

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"mime"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/labstack/echo/v4"
)

type liveCallResult struct {
	status string
	data   json.RawMessage
}

// Keep these wire values in sync with Spire::Kind in zone/live_positions.h.
const (
	livePlayer uint8 = iota
	liveNPC
	livePet
	liveNPCCorpse
	livePlayerCorpse
)

type liveActionRequest struct {
	liveZone
	ID       uint16              `json:"id"`
	Kind     uint8               `json:"kind"`
	Token    uint32              `json:"token"`
	Name     string              `json:"name"`
	Action   string              `json:"action"`
	Position map[string]*float64 `json:"position,omitempty"`
	PlayFeet map[string]*float64 `json:"play_feet,omitempty"`
	Reason   string              `json:"reason,omitempty"`
}

type liveCommand struct {
	ctx     context.Context // cancellation applies only until dispatch
	method  string          // defaults to "live_action"
	request any
	reply   chan string
	result  chan liveCallResult
}

// Reserve a complete socket round trip within the four seconds budgeted
// for queueing and execution. The two audit writes have separate deadlines.
const liveCommandBudget = 4 * time.Second

func validLivePoint(point map[string]*float64) bool {
	for _, axis := range []string{"x", "y", "z"} {
		if v := point[axis]; v == nil || math.IsNaN(*v) || math.Abs(*v) > 100000 {
			return false
		}
	}
	return len(point) == 3
}

func (cmd liveActionRequest) valid() bool {
	// Play sends feet in EQ axes. Never accept a Teleport destination
	// from an older client for a player summon, or either for a corpse return.
	summonPlayer := cmd.Action == "summon" && cmd.Kind == livePlayer
	if cmd.ID == 0 || cmd.Token == 0 || cmd.Kind > livePlayerCorpse || len(cmd.Name) > 128 ||
		strings.TrimSpace(cmd.Name) == "" || strings.IndexFunc(cmd.Name, unicode.IsControl) != -1 ||
		(cmd.Position != nil && cmd.Action != "move") || (cmd.PlayFeet != nil && !summonPlayer) ||
		(cmd.Action != "ban" && cmd.Reason != "") {
		return false
	}
	switch cmd.Action {
	case "move":
		return validLivePoint(cmd.Position)
	case "heal":
		return cmd.Kind <= livePet
	case "kill":
		return cmd.Kind <= liveNPC
	case "depop":
		return cmd.Kind == liveNPC
	case "kick":
		return cmd.Kind == livePlayer
	case "ban":
		return cmd.Kind == livePlayer && cmd.Reason != "" && len(cmd.Reason) <= 200 && strings.IndexFunc(cmd.Reason, unicode.IsControl) == -1
	case "remove":
		return cmd.Kind == liveNPCCorpse
	case "summon":
		return cmd.Kind == livePlayerCorpse || (summonPlayer && validLivePoint(cmd.PlayFeet))
	case "restore":
		return cmd.Kind == livePlayerCorpse
	}
	return false
}

// Anonymous local mode has no bearer credential. Only permit direct
// loopback requests, including the browser origin and Host.
func liveRequestOrigin(c echo.Context) bool {
	r := c.Request()
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		return false
	}
	if request.GetUser(c).ID != 0 {
		return true // The dedicated write grant is enforced by permissions middleware.
	}
	return request.DirectLoopback(r)
}

func (a *Controller) liveAction(c echo.Context) error {
	return liveResponse(c, a.handleLiveAction(c))
}

func (a *Controller) handleLiveAction(c echo.Context) error {
	if !liveRequestOrigin(c) {
		return echo.NewHTTPError(http.StatusForbidden, "GM actions require a local session or sign-in")
	}
	r := c.Request()
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		return echo.NewHTTPError(http.StatusUnsupportedMediaType)
	}
	decoder := json.NewDecoder(http.MaxBytesReader(c.Response(), r.Body, 2048))
	decoder.DisallowUnknownFields()
	var cmd liveActionRequest
	if decoder.Decode(&cmd) != nil || decoder.Decode(new(any)) != io.EOF {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid live action")
	}
	cmd.Reason = strings.TrimSpace(cmd.Reason)
	if !cmd.valid() {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid live action")
	}
	return a.serveLive(c, &cmd)
}

func (a *Controller) dispatchLiveAction(c echo.Context, source liveSource, cmd liveActionRequest) error {
	a.live.mu.Lock()
	feed := a.live.feeds[source]
	a.live.mu.Unlock()
	if feed == nil {
		return c.JSON(http.StatusOK, echo.Map{"status": "stale"})
	}

	// Persist the attempt before handing anything to the zone. The ban
	// reason belongs in the account record, outside audit webhooks.
	event := struct {
		liveActionRequest
		Status string `json:"status"`
	}{cmd, "requested"}
	event.Reason = ""
	payload, err := json.Marshal(event)
	if err != nil || a.userevent == nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "Action audit unavailable")
	}
	id, err := a.userevent.BeginEditorAction(c, "SAGE_LIVE_ACTION", string(payload))
	if err != nil || id == 0 {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "Action audit unavailable")
	}
	event.Status = feed.act(c.Request().Context(), cmd)
	payload, _ = json.Marshal(event)
	// Keep names, identifiers, zone, instance and destinations in Spire.
	// The event ID lets an operator look up the full record locally.
	notification, _ := json.Marshal(struct {
		EventID uint   `json:"event_id"`
		Action  string `json:"action"`
		Status  string `json:"status"`
	}{id, cmd.Action, event.Status})
	if err := a.userevent.FinishEditorAction(c, id, string(payload), string(notification)); err != nil {
		c.Logger().Errorf("Could not record result for live action %d (status=%q): %v", id, event.Status, err)
	}
	return c.JSON(http.StatusOK, echo.Map{"status": event.Status})
}

func (f *liveFeed) act(ctx context.Context, request liveActionRequest) string {
	deadline := time.Now().Add(liveCommandBudget)
	ctx, cancel := context.WithDeadline(ctx, deadline.Add(-liveZoneCallTimeout))
	defer cancel()
	if ctx.Err() != nil {
		return "queue_busy"
	}
	cmd := liveCommand{ctx: ctx, method: "live_action", request: request, reply: make(chan string, 1)}
	select {
	case <-ctx.Done():
		return "queue_busy"
	case <-f.done:
		return "stale"
	case f.commands <- cmd:
	}
	// The socket owner now owes exactly one result, even if the POST or
	// the last viewer goes away. Never replay an unacknowledged action.
	select {
	case status := <-cmd.reply:
		return status
	case <-time.After(time.Until(deadline)):
		// Prefer an already delivered result if both became ready.
		select {
		case status := <-cmd.reply:
			return status
		default:
			return "unknown"
		}
	}
}

func (f *liveFeed) call(ctx context.Context, method string, request any) liveCallResult {
	deadline := time.Now().Add(liveCommandBudget)
	ctx, cancel := context.WithDeadline(ctx, deadline.Add(-liveZoneCallTimeout))
	defer cancel()
	if ctx.Err() != nil {
		return liveCallResult{status: "queue_busy"}
	}
	cmd := liveCommand{ctx: ctx, method: method, request: request, result: make(chan liveCallResult, 1)}
	select {
	case <-ctx.Done():
		return liveCallResult{status: "queue_busy"}
	case <-f.done:
		return liveCallResult{status: "stale"}
	case f.commands <- cmd:
	}
	select {
	case res := <-cmd.result:
		return res
	case <-time.After(time.Until(deadline)):
		select {
		case res := <-cmd.result:
			return res
		default:
			return liveCallResult{status: "unknown"}
		}
	}
}
