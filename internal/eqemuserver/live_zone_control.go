package eqemuserver

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/telnet"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"golang.org/x/net/websocket"
)

type liveZoneControlRequest struct {
	liveZone
	Op    string `json:"op"`
	Token string `json:"token,omitempty"`
}

func (req liveZoneControlRequest) unloads() bool {
	return req.Op == "stop" || req.Op == "restart"
}

func validLiveBootToken(token string) bool {
	id, err := uuid.Parse(token)
	return err == nil && id != uuid.Nil && id.String() == token
}

func parseLiveZoneControl(r io.Reader) (liveZoneControlRequest, bool) {
	var req liveZoneControlRequest
	var zone uint16
	var version, instance *uint16
	var confirm bool
	seen := decodeLiveFields(r, map[string]any{
		"zone": &zone, "version": &version, "instance": &instance,
		"op": &req.Op, "token": &req.Token, "confirm": &confirm,
	}, true)
	if seen == nil || zone == 0 || version == nil || *version != 0 || instance == nil || *instance != 0 {
		return liveZoneControlRequest{}, false
	}
	req.Zone = uint32(zone)
	switch req.Op {
	case "status":
		return req, !seen["token"] && !seen["confirm"]
	case "keep":
		return req, validLiveBootToken(req.Token) && !seen["confirm"]
	case "hold", "stop", "restart":
		return req, validLiveBootToken(req.Token) && confirm
	}
	return liveZoneControlRequest{}, false
}

type liveZoneReply struct {
	Status   string `json:"status"`
	Token    string `json:"token,omitempty"`
	Active   *bool  `json:"active,omitempty"`
	Occupied *bool  `json:"occupied,omitempty"`
	Static   *bool  `json:"static,omitempty"`
	// Set locally only when the first half of a restart succeeded but
	// World did not confirm that a replacement is starting or running.
	PreviousStopped bool `json:"previous_stopped,omitempty"`
}

// Return an unload request ID separately from the browser reply. Until the
// zone confirms the outcome, it is unknown and has no public boot token.
func (req liveZoneControlRequest) response(data json.RawMessage) (liveZoneReply, string) {
	unknown := liveZoneReply{Status: "unknown"}
	var reply liveZoneReply
	seen := decodeLiveFields(bytes.NewReader(data), map[string]any{
		"status": &reply.Status, "token": &reply.Token, "active": &reply.Active,
		"occupied": &reply.Occupied, "static": &reply.Static,
	}, true)
	if seen == nil {
		return unknown, ""
	}
	if reply.Status == "pending" && req.unloads() && len(seen) == 2 && validLiveBootToken(reply.Token) {
		return unknown, reply.Token
	}
	// A normal status reply requires all three booleans, including false.
	if reply.Status == "ok" {
		if req.unloads() || !validLiveBootToken(reply.Token) ||
			reply.Active == nil || reply.Occupied == nil || reply.Static == nil ||
			(req.Op != "status" && (reply.Token != req.Token || !*reply.Active || *reply.Static)) {
			return unknown, ""
		}
		return reply, ""
	}
	if len(seen) != 1 {
		return unknown, ""
	}
	switch reply.Status {
	case "stopped":
		if req.unloads() {
			return reply, ""
		}
	case "stale", "occupied", "static", "disabled", "inactive", "unavailable", "invalid", "unknown", "no_capacity", "locked":
		return reply, ""
	}
	return unknown, ""
}

type liveBaseWorker struct {
	port             int // zero only when the base has no reservation
	occupied, static bool
}

// Bypass the shared discovery cache for every control request. A miss on a
// valid list means offline. Missing, duplicate or null safety fields cannot
// establish that a worker is an empty, dynamic base.
func (req liveZoneControlRequest) readBase(console *telnet.Client) (liveBaseWorker, string) {
	var list WorldZoneList
	var rows []json.RawMessage
	if list.read(console, &rows) != nil || rows == nil || (list.Method != "" && list.Method != "get_zone_list") {
		return liveBaseWorker{}, "unavailable"
	}
	if !list.spireZoneControl || (req.Op == "restart" && !list.spireZoneStart) {
		return liveBaseWorker{}, "disabled"
	}
	var base liveBaseWorker
	for _, row := range rows {
		var zone *uint32
		var instance, port, players *uint16
		var booting, static *bool
		if !decodeLiveObject(bytes.NewReader(row), map[string]any{
			"zone_id": &zone, "instance_id": &instance, "client_port": &port,
			"booting_up": &booting, "number_players": &players, "is_static_zone": &static,
		}, false) || zone == nil {
			return liveBaseWorker{}, "unavailable"
		}
		if *zone != req.Zone {
			continue
		}
		if instance == nil {
			return liveBaseWorker{}, "unavailable"
		}
		if *instance != 0 {
			continue
		}
		if booting != nil && *booting {
			return liveBaseWorker{}, "stale"
		}
		if base.port != 0 || port == nil || *port == 0 || booting == nil || players == nil || static == nil {
			return liveBaseWorker{}, "unavailable"
		}
		base = liveBaseWorker{port: int(*port), occupied: *players != 0, static: *static}
	}
	if req.Op != "status" && base.static {
		return liveBaseWorker{}, "static"
	}
	if req.unloads() && base.occupied {
		return liveBaseWorker{}, "occupied"
	}
	return base, ""
}

// An error, lost acknowledgement or mismatched method must never trigger
// a reconnect or a replay of the original command.
func liveControlCall(conn *websocket.Conn, method string, params any) json.RawMessage {
	msg := struct {
		Method string `json:"method"`
		Params any    `json:"params"`
	}{method, params}
	var raw, echoed string
	if websocket.JSON.Send(conn, msg) != nil || websocket.Message.Receive(conn, &raw) != nil {
		return nil
	}
	var data, failure json.RawMessage
	if !decodeLiveObject(strings.NewReader(raw), map[string]any{
		"method": &echoed, "data": &data, "error": &failure,
	}, false) || echoed != method || len(failure) != 0 {
		return nil
	}
	return data
}

func liveControlDeadline(ctx context.Context) time.Time {
	limit := time.Now().Add(liveZoneCallTimeout)
	if deadline, ok := ctx.Deadline(); ok && deadline.Before(limit) {
		return deadline
	}
	return limit
}

func (req liveZoneControlRequest) dispatch(ctx context.Context, conn *websocket.Conn) liveZoneReply {
	params := req
	if params.Op == "restart" {
		params.Op = "stop"
	}
	if conn.SetDeadline(liveControlDeadline(ctx)) != nil || ctx.Err() != nil {
		return liveZoneReply{Status: "unavailable"}
	}
	reply, pending := req.response(liveControlCall(conn, "live_zone_control", params))
	if pending == "" {
		return reply
	}

	// The zone is checking incoming players with World. Only read the
	// outcome of this one stop on the original socket, even after a browser
	// disconnect. Keep both the overall deadline and per-call timeout.
	deadline, _ := ctx.Deadline()
	poll, cancel := context.WithDeadline(context.WithoutCancel(ctx), deadline)
	defer cancel()
	params.Op, params.Token = "result", pending
	for _, delay := range []time.Duration{25, 50, 100, 200, 350, 500, 700, 800} {
		select {
		case <-poll.Done():
			return liveZoneReply{Status: "unknown"}
		case <-time.After(delay * time.Millisecond):
		}
		if poll.Err() != nil || conn.SetDeadline(liveControlDeadline(poll)) != nil {
			break
		}
		result, next := req.response(liveControlCall(conn, "live_zone_control", params))
		if next == "" {
			return result
		}
		if next != pending {
			break
		}
	}
	return liveZoneReply{Status: "unknown"}
}

// Use a short-lived socket independent of any existing position stream.
// Control must work even when no map or Play view is subscribed.
func (source liveSource) openControl(ctx context.Context) (*websocket.Conn, func()) {
	config, socket, err := source.dialZone(ctx)
	if err != nil {
		return nil, nil
	}
	if socket.SetDeadline(liveControlDeadline(ctx)) != nil || ctx.Err() != nil {
		socket.Close()
		return nil, nil
	}
	conn, err := websocket.NewClient(config, socket)
	if err != nil {
		socket.Close()
		return nil, nil
	}
	closeSocket := sync.OnceFunc(func() {
		closeLiveZone(conn)
		socket.Close()
	})
	conn.MaxPayloadBytes = 4096
	login := liveControlCall(conn, "login", []string{"admin", ""})
	var result string
	if !decodeLiveObject(bytes.NewReader(login), map[string]any{"status": &result}, false) || result != "Ok" {
		closeSocket()
		return nil, nil
	}
	return conn, closeSocket
}

func (a *Controller) liveZoneControl(c echo.Context) error {
	body, err := liveZonePostBody(c)
	if body == nil {
		return err
	}
	req, ok := parseLiveZoneControl(body)
	if !ok {
		return c.JSON(http.StatusBadRequest, liveZoneReply{Status: "invalid"})
	}
	budget := "zone-control"
	if req.Op == "status" || req.Op == "keep" {
		budget = "zone-" + req.Op
	}
	release, ok := a.liveLimits.acquire(request.GetUser(c).ID, budget)
	if !ok {
		return c.JSON(http.StatusTooManyRequests, liveZoneReply{Status: "unavailable"})
	}
	defer release()
	r := c.Request()
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	c.SetRequest(r.WithContext(ctx))
	defer c.SetRequest(r)
	route, _, manage := a.liveAccess(c, req.liveZone)
	if !manage || route.world == "" {
		return c.JSON(http.StatusOK, liveZoneReply{Status: "disabled"})
	}

	console := a.liveStartConsole(ctx, route)
	defer console.Close()
	base, status := req.readBase(console)
	if req.Op != "restart" {
		console.Close()
	}
	if status != "" {
		return c.JSON(http.StatusOK, liveZoneReply{Status: status})
	}
	if base.port == 0 {
		return c.JSON(http.StatusOK, liveZoneReply{Status: "stale"})
	}
	source, ok := route.zoneSource(req.liveZone, base.port)
	if !ok {
		return c.JSON(http.StatusServiceUnavailable, liveZoneReply{Status: "unavailable"})
	}
	conn, closeSocket := source.openControl(ctx)
	if conn == nil {
		return c.JSON(http.StatusServiceUnavailable, liveZoneReply{Status: "unavailable"})
	}
	defer closeSocket()
	// Recheck grants, saved rules and the selected installation after I/O.
	if current, _, allowed := a.liveAccess(c, req.liveZone); !allowed || current != route {
		return c.JSON(http.StatusOK, liveZoneReply{Status: "disabled"})
	}

	dispatch := func() liveZoneReply {
		reply := req.dispatch(ctx, conn)
		if reply.Status == "ok" {
			// Include players World knows about as well as incoming clients
			// and transfers visible only to the zone.
			*reply.Occupied = *reply.Occupied || base.occupied
			*reply.Static = *reply.Static || base.static
		}
		if req.unloads() && (reply.Status == "stopped" || reply.Status == "unknown") {
			a.invalidateLiveZone(route)
			a.live.retireZone(route, req.liveZone)
			if req.Op == "restart" && reply.Status == "stopped" {
				closeSocket()
				defer a.invalidateLiveZone(route)
				reply = a.restartLiveZone(c, console, route, req, base.port)
				reply.PreviousStopped = reply.Status != "starting" && reply.Status != "running"
			}
		}
		return reply
	}
	if req.Op == "status" || req.Op == "keep" {
		return c.JSON(http.StatusOK, dispatch())
	}
	return a.auditLiveZone(c, req.liveZone, req.Op, dispatch)
}

// A confirmed restart is one operator action. Once stop is acknowledged,
// finish it within the original deadline even if the browser disconnected.
// Only discovery is polled. Neither mutation is ever retried.
func (a *Controller) restartLiveZone(c echo.Context, console *telnet.Client, route liveRoute, req liveZoneControlRequest, port int) liveZoneReply {
	r := c.Request()
	deadline, _ := r.Context().Deadline()
	ctx, cancel := context.WithDeadline(context.WithoutCancel(r.Context()), deadline)
	defer cancel()
	c.SetRequest(r.WithContext(ctx))
	defer c.SetRequest(r)
	for _, delay := range []time.Duration{0, 100, 200, 350, 500, 750} {
		select {
		case <-ctx.Done():
			return liveZoneReply{Status: "unavailable"}
		case <-time.After(delay * time.Millisecond):
		}
		base, status := req.readBase(console)
		if status != "" {
			return liveZoneReply{Status: status}
		}
		if base.port == port {
			continue // World still has the old reservation.
		}
		if base.port != 0 {
			return liveZoneReply{Status: "stale"} // Another worker has already claimed the base.
		}
		if current, _, allowed := a.liveAccess(c, req.liveZone); !allowed || current != route {
			return liveZoneReply{Status: "disabled"}
		}
		if ctx.Err() != nil {
			return liveZoneReply{Status: "unavailable"}
		}
		// readBase rechecked both capabilities on this same console.
		reply := issueLiveStart(ctx, console, req.liveZone, true)
		if reply.Token == req.Token {
			return liveZoneReply{Status: "unknown"} // The old boot cannot own its replacement.
		}
		return reply
	}
	return liveZoneReply{Status: "unavailable"}
}
