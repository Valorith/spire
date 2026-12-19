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
	"strings"
	"time"
	"unicode"

	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/labstack/echo/v4"
)

type liveActionRequest struct {
	liveZone
	ID       uint16              `json:"id"`
	Kind     uint8               `json:"kind"`
	Token    uint32              `json:"token"`
	Name     string              `json:"name"`
	Action   string              `json:"action"`
	Position map[string]*float64 `json:"position,omitempty"`
	Reason   string              `json:"reason,omitempty"`
}

type liveCommand struct {
	ctx     context.Context
	request liveActionRequest
	reply   chan string
}

func (cmd liveActionRequest) valid() bool {
	move := cmd.Action == "move" || (cmd.Action == "summon" && cmd.Kind == 0)
	if cmd.ID == 0 || cmd.Token == 0 || cmd.Kind > 4 || len(cmd.Name) > 128 ||
		strings.TrimSpace(cmd.Name) == "" || strings.IndexFunc(cmd.Name, unicode.IsControl) != -1 ||
		(!move && cmd.Position != nil) || (cmd.Action != "ban" && cmd.Reason != "") {
		return false
	}
	if move {
		for _, axis := range []string{"x", "y", "z"} {
			if v := cmd.Position[axis]; v == nil || math.IsNaN(*v) || math.Abs(*v) > 100000 {
				return false
			}
		}
		return len(cmd.Position) == 3
	}
	switch cmd.Action {
	case "heal":
		return cmd.Kind <= 2
	case "kill":
		return cmd.Kind <= 1
	case "depop":
		return cmd.Kind == 1
	case "kick":
		return cmd.Kind == 0
	case "ban":
		return cmd.Kind == 0 && cmd.Reason != "" && len(cmd.Reason) <= 200 && strings.IndexFunc(cmd.Reason, unicode.IsControl) == -1
	case "remove":
		return cmd.Kind == 3
	case "summon", "restore":
		return cmd.Kind == 4
	}
	return false
}

// Anonymous local mode has no bearer credential. Restrict GM writes to the
// loopback app, including the browser origin and Host behind a local proxy.
func liveWriteOrigin(c echo.Context) bool {
	r := c.Request()
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		return false
	}
	if request.GetUser(c).ID != 0 {
		return true // The dedicated write grant is enforced by permissions middleware.
	}
	local := func(host string) bool {
		return strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
	}
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || !net.ParseIP(peer).IsLoopback() || !local((&url.URL{Host: r.Host}).Hostname()) {
		return false
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		u, err := url.Parse(origin)
		return err == nil && (u.Scheme == "http" || u.Scheme == "https") && local(u.Hostname())
	}
	return true
}

func (a *Controller) liveAction(c echo.Context) error {
	// Spire's global error handler maps all returned errors to 422. Preserve
	// explicit pre-dispatch rejections for the operator who sent the action.
	err := a.handleLiveAction(c)
	if rejection, ok := err.(*echo.HTTPError); ok && !c.Response().Committed {
		return c.JSON(rejection.Code, echo.Map{"error": rejection.Message})
	}
	return err
}

func (a *Controller) handleLiveAction(c echo.Context) error {
	if !liveWriteOrigin(c) {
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
	if err := a.userevent.FinishEditorAction(c, id, string(payload)); err != nil {
		c.Logger().Errorf("Could not record result for live action %d: %v", id, err)
	}
	return c.JSON(http.StatusOK, echo.Map{"status": event.Status})
}

func (f *liveFeed) act(ctx context.Context, request liveActionRequest) string {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	cmd := liveCommand{ctx, request, make(chan string, 1)}
	select {
	case <-ctx.Done():
		return "busy"
	case <-f.done:
		return "stale"
	case f.commands <- cmd:
	}
	select {
	case status := <-cmd.reply:
		return status
	case <-ctx.Done():
		return "unknown"
	case <-f.done:
		return "unknown"
	}
}
