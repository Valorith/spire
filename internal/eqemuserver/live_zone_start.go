package eqemuserver

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"mime"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/telnet"
	"github.com/labstack/echo/v4"
)

func sameNormalizedOrigin(origin, scheme, host string) bool {
	u, err := url.Parse(origin)
	if err != nil || !strings.EqualFold(u.Scheme, scheme) || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	defaultPort := func(s, p string) string {
		if p != "" {
			return p
		}
		if strings.EqualFold(s, "https") {
			return "443"
		}
		return "80"
	}
	h, err := url.Parse(scheme + "://" + host)
	if err != nil || h.Host == "" {
		return false
	}
	return strings.EqualFold(u.Hostname(), h.Hostname()) &&
		defaultPort(u.Scheme, u.Port()) == defaultPort(scheme, h.Port())
}

// Browser requests must originate on this Spire origin, including the port.
// Echo also recognizes the HTTPS scheme forwarded by hosted installations.
func liveStartOrigin(c echo.Context) bool {
	r := c.Request()
	if !liveRequestOrigin(c) {
		return false
	}
	sites := r.Header.Values("Sec-Fetch-Site")
	if len(sites) != 0 && (len(sites) != 1 || sites[0] != "same-origin") {
		return false
	}
	origins := r.Header.Values("Origin")
	scheme := c.Scheme()
	return len(origins) == 0 || (len(origins) == 1 && (scheme == "http" || scheme == "https") &&
		sameNormalizedOrigin(origins[0], scheme, r.Host))
}

func parseLiveStart(r io.Reader) (liveZone, bool) {
	var id uint16
	var confirm bool
	// A null value must never stand in for an explicit zero.
	var version, instance *uint16
	ok := decodeLiveObject(r, map[string]any{
		"zone": &id, "confirm": &confirm, "version": &version, "instance": &instance,
	}, true)
	if !ok || id == 0 || !confirm || version == nil || *version != 0 || instance == nil || *instance != 0 {
		return liveZone{}, false
	}
	return liveZone{Zone: uint32(id)}, true
}

// Only an offline base zone on a supporting World has no existing status.
// A worker can be reserved before it has a usable client port.
func (list WorldZoneList) startStatus(zone liveZone) string {
	if !list.spireZoneStart {
		return "disabled"
	}
	return list.baseStatus(zone)
}

func (list WorldZoneList) baseStatus(zone liveZone) string {
	if zone.Zone == 0 || zone.Zone > math.MaxUint16 || zone.Version != 0 || zone.Instance != 0 {
		return "disabled"
	}
	if list.Data == nil || (list.Method != "" && list.Method != "get_zone_list") {
		return "unavailable"
	}
	status := ""
	for i := range list.Data {
		s := &list.Data[i]
		if s.ZoneID != int(zone.Zone) {
			continue
		}
		if s.InstanceID < 0 || s.InstanceID > math.MaxUint16 {
			return "unavailable"
		}
		if s.InstanceID != 0 {
			continue
		}
		if status != "" {
			return "unavailable" // conflicting base workers during a transition
		}
		if s.BootingUp {
			status = "starting"
		} else if _, ok := list.liveZoneAt(i); ok {
			status = "running"
		} else {
			return "unavailable"
		}
	}
	return status
}

func liveZonePostBody(c echo.Context) (io.Reader, error) {
	c.Response().Header().Set("Cache-Control", "no-store, no-transform")
	r := c.Request()
	if r.URL.RawQuery != "" || !liveStartOrigin(c) {
		return nil, c.JSON(http.StatusForbidden, echo.Map{"status": "disabled"})
	}
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" || len(r.Header.Values("Content-Type")) != 1 {
		return nil, c.JSON(http.StatusUnsupportedMediaType, echo.Map{"status": "invalid"})
	}
	return http.MaxBytesReader(c.Response(), r.Body, 512), nil
}

func (a *Controller) liveZoneStart(c echo.Context) error {
	body, err := liveZonePostBody(c)
	if body == nil {
		return err
	}
	reply := func(code int, status string) error {
		return c.JSON(code, echo.Map{"status": status})
	}
	zone, ok := parseLiveStart(body)
	if !ok {
		return reply(http.StatusBadRequest, "invalid")
	}
	release, ok := a.liveLimits.acquire(request.GetUser(c).ID, "zone-start")
	if !ok {
		return reply(http.StatusTooManyRequests, "unavailable")
	}
	defer release()
	route, _, manage := a.liveAccess(c, zone)
	if !manage || route.world == "" {
		return reply(http.StatusOK, "disabled")
	}
	ctx := c.Request().Context()
	snapshot, err := a.discoverLive(ctx, route)
	if err != nil {
		return reply(http.StatusServiceUnavailable, "unavailable")
	}
	if status := snapshot.startStatus(zone); status != "" {
		return reply(http.StatusOK, status)
	}

	// The shared reply can predate a World restart. Verify support on the
	// actual admin socket before sending a mutating command.
	console := a.liveStartConsole(ctx, route)
	defer console.Close()
	defer a.invalidateLiveZone(route)
	list, err := readZoneList(console)
	if err != nil {
		return reply(http.StatusServiceUnavailable, "unavailable")
	}
	if status := list.startStatus(zone); status != "" {
		return reply(http.StatusOK, status)
	}
	// Recheck the operator, connection and saved zone rules after network I/O.
	if current, _, allowed := a.liveAccess(c, zone); !allowed || current != route {
		return reply(http.StatusOK, "disabled")
	}
	return a.dispatchLiveStart(c, console, zone, list.spireZoneControl)
}

func (a *Controller) liveStartConsole(ctx context.Context, route liveRoute) *telnet.Client {
	// Telnet debug logging includes the raw reply, which can contain a
	// private boot token. Keep the application's other loggers unchanged.
	log := a.logger
	if log != nil {
		private := *log
		private.SetDebugLevel(0)
		log = &private
	}
	dialed := false
	return telnet.NewClientWithDial(log, func() (net.Conn, error) {
		if dialed {
			return nil, net.ErrClosed // never reconnect between discovery and dispatch
		}
		dialed = true
		return route.dialWorld(ctx)
	})
}

func (a *Controller) dispatchLiveStart(c echo.Context, console *telnet.Client, zone liveZone, tracked bool) error {
	return a.auditLiveZone(c, zone, "start", func() liveZoneReply {
		return issueLiveStart(c.Request().Context(), console, zone, tracked)
	})
}

// A restart has already recorded its own attempt. It uses the same one-shot
// command and acknowledgement check without creating a second audit event.
func issueLiveStart(ctx context.Context, console *telnet.Client, zone liveZone, tracked bool) liveZoneReply {
	command := "spirezonestart " + strconv.FormatUint(uint64(zone.Zone), 10)
	if tracked {
		command += " tracked"
	}
	line, err := console.CommandContext(ctx, telnet.CommandConfig{Command: command, EnforceJson: true})
	if err != nil {
		return liveZoneReply{Status: "unknown"}
	}
	return liveStartReply(line, zone.Zone, tracked)
}

func (a *Controller) invalidateLiveZone(route liveRoute) {
	a.liveWorld.invalidate(route)
	if a.cache != nil {
		a.cache.Delete("zoneserver_list")
		a.cache.Delete("server_stats_response")
	}
}

// Only explicit, validated operator actions reach this point. Keep boot
// tokens and private World/zone addresses out of the audit and webhook.
func (a *Controller) auditLiveZone(c echo.Context, zone liveZone, op string, dispatch func() liveZoneReply) error {
	event := struct {
		liveZone
		Status          string `json:"status"`
		PreviousStopped bool   `json:"previous_stopped,omitempty"`
	}{liveZone: zone, Status: "requested"}
	payload, _ := json.Marshal(event)
	if a.userevent == nil {
		return c.JSON(http.StatusServiceUnavailable, echo.Map{"status": "unavailable"})
	}
	id, err := a.userevent.BeginEditorAction(c, "SAGE_LIVE_ZONE_"+strings.ToUpper(op), string(payload))
	if err != nil || id == 0 {
		return c.JSON(http.StatusServiceUnavailable, echo.Map{"status": "unavailable"})
	}

	// Never replay after dispatch. A departing browser cannot undo a sent
	// command, so finish the bounded read and record its result.
	reply := liveZoneReply{Status: "unavailable"}
	if c.Request().Context().Err() == nil {
		reply = dispatch()
	}
	event.Status = reply.Status
	event.PreviousStopped = reply.PreviousStopped
	payload, _ = json.Marshal(event)
	summary := echo.Map{"event_id": id, "action": "zone_" + op, "status": event.Status}
	if reply.PreviousStopped {
		summary["previous_stopped"] = true
	}
	notification, _ := json.Marshal(summary)
	if err := a.userevent.FinishEditorAction(c, id, string(payload), string(notification)); err != nil {
		c.Logger().Errorf("Could not record result for live zone %s %d (status=%q)", op, id, event.Status)
	}
	return c.JSON(http.StatusOK, reply)
}

func liveStartReply(line string, target uint32, tracked bool) liveZoneReply {
	unknown := liveZoneReply{Status: "unknown"}
	if len(line) > 256 || strings.ContainsAny(line, "\r\n") {
		return unknown
	}
	var zone uint32
	var reply liveZoneReply
	seen := decodeLiveFields(strings.NewReader(line), map[string]any{
		"zone": &zone, "status": &reply.Status, "token": &reply.Token,
	}, true)
	if seen == nil || !seen["zone"] || zone != target {
		return unknown
	}
	// "starting" alone may describe someone else's existing reservation.
	// Only World can identify a new boot dispatched by this tracked command.
	if seen["token"] && (!tracked || reply.Status != "starting" || !validLiveBootToken(reply.Token)) {
		return unknown
	}
	switch reply.Status {
	case "starting", "running", "disabled", "locked", "invalid", "no_capacity", "unavailable":
		return reply
	}
	return unknown
}
