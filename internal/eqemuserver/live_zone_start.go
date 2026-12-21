package eqemuserver

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"mime"
	"net"
	"net/http"
	"strconv"
	"strings"

	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/telnet"
	"github.com/labstack/echo/v4"
)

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
		strings.EqualFold(origins[0], scheme+"://"+r.Host))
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
	if !list.spireZoneStart || zone.Zone == 0 || zone.Zone > math.MaxUint16 || zone.Version != 0 || zone.Instance != 0 {
		return "disabled"
	}
	if list.Data == nil || (list.Method != "" && list.Method != "get_zone_list") {
		return "unavailable"
	}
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
		if s.BootingUp {
			return "starting"
		}
		if _, ok := list.liveZoneAt(i); ok {
			return "running"
		}
		return "unavailable"
	}
	return ""
}

func (a *Controller) liveZoneStart(c echo.Context) error {
	c.Response().Header().Set("Cache-Control", "no-store, no-transform")
	reply := func(code int, status string) error {
		return c.JSON(code, echo.Map{"status": status})
	}
	r := c.Request()
	if r.URL.RawQuery != "" || !liveStartOrigin(c) {
		return reply(http.StatusForbidden, "disabled")
	}
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" || len(r.Header.Values("Content-Type")) != 1 {
		return reply(http.StatusUnsupportedMediaType, "invalid")
	}
	zone, ok := parseLiveStart(http.MaxBytesReader(c.Response(), r.Body, 512))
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
	ctx := r.Context()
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
	defer a.liveWorld.invalidateStart(route)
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
	return a.dispatchLiveStart(c, console, zone)
}

func (a *Controller) liveStartConsole(ctx context.Context, route liveRoute) *telnet.Client {
	dialed := false
	return telnet.NewClientWithDial(a.logger, func() (net.Conn, error) {
		if dialed {
			return nil, net.ErrClosed // never reconnect between discovery and dispatch
		}
		dialed = true
		return dialLive(ctx, route.world, route.tunnel)
	})
}

func (a *Controller) dispatchLiveStart(c echo.Context, console *telnet.Client, zone liveZone) error {
	event := struct {
		liveZone
		Status string `json:"status"`
	}{zone, "requested"}
	payload, _ := json.Marshal(event)
	if a.userevent == nil {
		return c.JSON(http.StatusServiceUnavailable, echo.Map{"status": "unavailable"})
	}
	id, err := a.userevent.BeginEditorAction(c, "SAGE_LIVE_ZONE_START", string(payload))
	if err != nil || id == 0 {
		return c.JSON(http.StatusServiceUnavailable, echo.Map{"status": "unavailable"})
	}

	// Cancellation is only safe until dispatch. After that, let the bounded
	// console read finish and record its result even if the browser left.
	event.Status = "unavailable"
	if c.Request().Context().Err() == nil {
		target := strconv.FormatUint(uint64(zone.Zone), 10)
		line, err := console.Command(telnet.CommandConfig{Command: "spirezonestart " + target, EnforceJson: true})
		event.Status = "unknown"
		if err == nil {
			event.Status = liveStartReply(line, zone.Zone)
		}
	}
	payload, _ = json.Marshal(event)
	notification, _ := json.Marshal(echo.Map{"event_id": id, "action": "zone_start", "status": event.Status})
	if err := a.userevent.FinishEditorAction(c, id, string(payload), string(notification)); err != nil {
		c.Logger().Errorf("Could not record result for live zone start %d (status=%q)", id, event.Status)
	}
	return c.JSON(http.StatusOK, echo.Map{"status": event.Status})
}

func liveStartReply(line string, target uint32) string {
	if len(line) > 256 || strings.ContainsAny(line, "\r\n") {
		return "unknown"
	}
	var zone uint32
	var status string
	if !decodeLiveObject(strings.NewReader(line), map[string]any{"zone": &zone, "status": &status}, true) || zone != target {
		return "unknown"
	}
	switch status {
	case "starting", "running", "disabled", "locked", "invalid", "no_capacity", "unavailable":
		return status
	}
	return "unknown"
}
