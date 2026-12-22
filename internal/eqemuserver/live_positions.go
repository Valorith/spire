package eqemuserver

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"math/rand/v2"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/EQEmuTools/spire/internal/env"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
)

const liveRule = "Zone:EnableSpireLivePositions"
const liveActionRule = "Zone:EnableSpireLiveActions"
const liveBootHeader = "X-Spire-Live-Boot"
const liveServerRuleset = `(SELECT r.ruleset_id FROM rule_sets r JOIN variables g ON g.value = r.name WHERE g.varname = 'RuleSet' LIMIT 1)`

type liveZone struct {
	Zone     uint32 `json:"zone"`
	Version  uint32 `json:"version"`
	Instance uint32 `json:"instance"`
}

func parseLiveZone(c echo.Context) (liveZone, error) {
	zone, zerr := strconv.ParseUint(c.QueryParam("zone"), 10, 32)
	version, verr := strconv.ParseUint(c.QueryParam("version"), 10, 8)
	instance, ierr := strconv.ParseUint(c.QueryParam("instance"), 10, 32)
	if zerr != nil || zone == 0 || verr != nil || ierr != nil {
		return liveZone{}, echo.NewHTTPError(http.StatusBadRequest, "Invalid live zone")
	}
	return liveZone{uint32(zone), uint32(version), uint32(instance)}, nil
}

// Resolve the zone's persisted override before contacting World. An absent
// rule (including servers predating the feature) is always off. The zone's
// in-memory rule is authoritative and may still refuse after a rule change.
func liveRules(ctx context.Context, content, rules *gorm.DB, zone liveZone) (observe, manage bool, err error) {
	if content == nil || rules == nil {
		return false, false, nil
	}
	qctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	var set uint
	if err := content.WithContext(qctx).Table("zone").Select("ruleset").
		Where("zoneidnumber = ? AND version = ?", zone.Zone, zone.Version).Row().Scan(&set); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, false, nil
		}
		return false, false, err
	}
	var values []struct{ RuleName, RuleValue string }
	err = rules.WithContext(qctx).Table("rule_values AS v").
		Select("v.rule_name, v.rule_value").Joins("JOIN rule_sets AS s ON s.ruleset_id = v.ruleset_id").
		Where(`v.rule_name IN ? AND (s.name = 'default' OR s.ruleset_id = COALESCE(
			(SELECT ruleset_id FROM rule_sets WHERE ruleset_id = ?),
			`+liveServerRuleset+`
		))`, []string{liveRule, liveActionRule}, set).
		Order("CASE WHEN s.name = 'default' THEN 0 ELSE 1 END").Find(&values).Error
	if err != nil {
		return false, false, err
	}
	// Read each default first, then override only the rules set by this zone.
	for _, v := range values {
		switch v.RuleName {
		case liveRule:
			observe = liveRuleOn(v.RuleValue)
		case liveActionRule:
			manage = liveRuleOn(v.RuleValue)
		}
	}
	// Live commands act through World, outside the database middleware.
	// A named connection can still address the protected game server.
	return observe, observe && manage && !env.IsHostedReadOnlyModeEnabled(), nil
}

func liveRuleOn(value string) bool {
	// EQEmu saves lowercase booleans and Strings::ToBool is case-sensitive.
	// Require a complete word so malformed values like "not enabled" fail closed.
	switch strings.TrimSpace(value) {
	case "true", "yes", "y", "on", "enable", "enabled":
		return true
	}
	// EQEmu's numeric path accepts nonzero decimal ints without spaces or '+'.
	if strings.HasPrefix(value, "+") {
		return false
	}
	n, err := strconv.ParseInt(value, 10, 32)
	return err == nil && n != 0
}

// A lookup that failed has denied nothing. Answering "disabled" would make
// the editor turn Live off for good after one slow or dropped query.
const liveAccessFailed = "spire-live-access-failed"

func liveDenied(c echo.Context) error {
	if failed, _ := c.Get(liveAccessFailed).(bool); failed {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "Live access could not be checked")
	}
	return c.JSON(http.StatusOK, echo.Map{"status": "disabled"})
}

type liveConnection struct {
	route         liveRoute
	content, game *gorm.DB
	canWrite      bool
}

// Bind discovery, streams and writes to the same authorized game installation.
// Each caller still needs to check the persisted rules for the zones it uses.
func (a *Controller) authorizeLive(c echo.Context, atlas bool) *liveConnection {
	user := request.GetUser(c)
	if c.QueryParam("jwt") != "" || !liveRequestOrigin(c) || (user.ID == 0 && !env.IsAppEnvLocal()) {
		return nil
	}
	// Deny writes before opening the game pools, even if the middleware
	// cached an older grant or the operator owns a named connection.
	write := c.Request().Method == http.MethodPost
	if write && env.IsHostedReadOnlyModeEnabled() {
		return nil
	}
	var conn models.UserServerDatabaseConnection
	canWrite := true
	if user.ID != 0 {
		conn = a.db.GetUserConnection(user)
		id, ok := request.AuthorizedConnectionID(c)
		if !ok || id != conn.ServerDatabaseConnectionId || (id == 0 && !user.IsAdmin) {
			return nil
		}
	}
	route, hosted := hostedLiveRoute(user.ID, conn.ServerDatabaseConnectionId)
	if hosted {
		if route.world == "" {
			return nil
		}
	} else if !env.IsAppEnvLocal() || a.serverconfig == nil || !a.serverconfig.Exists() {
		return nil
	} else {
		route.world = a.localLiveWorld(conn)
		if route.world == "" {
			return nil
		}
	}
	if user.ID != 0 {
		grants := liveGrants(c.Request().Context(), a.db.GetSpireDb(), user.ID, conn, hosted)
		if grants.failed {
			c.Set(liveAccessFailed, true)
		}
		if !grants.read || (atlas && !grants.atlas) || (write && !grants.write) {
			return nil
		}
		canWrite = grants.write
	}
	content := a.db.BoundDatabase(models.Zone{}, user, conn)
	game := a.db.BoundDatabase(models.RuleValue{}, user, conn)
	if content == nil || game == nil || (conn.ServerDatabaseConnectionId != 0 && !matchesLivePools(game, content, conn)) {
		return nil
	}
	request.BindConnection(c, conn)
	return &liveConnection{route: route, content: content, game: game, canWrite: canWrite}
}

func (a *Controller) liveAccess(c echo.Context, zone liveZone) (liveRoute, *gorm.DB, bool) {
	conn := a.authorizeLive(c, false)
	if conn == nil {
		return liveRoute{}, nil, false
	}
	observe, manage, err := liveRules(c.Request().Context(), conn.content, conn.game, zone)
	if err != nil {
		c.Set(liveAccessFailed, true)
	}
	if !observe {
		return liveRoute{}, nil, false
	}
	return conn.route, conn.game, manage && conn.canWrite
}

func (a *Controller) localLiveWorld(conn models.UserServerDatabaseConnection) string {
	cfg, err := a.serverconfig.Get()
	if err != nil || cfg.Server.Database == nil {
		return ""
	}
	if cfg.WebAdmin != nil && cfg.WebAdmin.Launcher != nil {
		switch cfg.WebAdmin.Launcher.DistributedNodeType {
		case LauncherNodeTypeRoot, LauncherNodeTypeLeaf:
			return ""
		}
	}
	if !a.matchesLiveDatabases(cfg.Server.Database, cfg.Server.ContentDatabase, conn) {
		return ""
	}
	console := cfg.Server.World.Telnet
	return liveAddress(console.IP, console.Port)
}

func liveAddress(host, port string) string {
	switch strings.ToLower(host) {
	case "", "localhost", "0.0.0.0":
		host = "127.0.0.1"
	default:
		ip := net.ParseIP(host)
		if ip == nil || ip.To4() == nil || !ip.IsLoopback() {
			return ""
		}
		host = ip.To4().String()
	}
	if port == "" {
		port = "9000"
	}
	n, err := strconv.ParseUint(port, 10, 16)
	if err != nil || n == 0 {
		return ""
	}
	return net.JoinHostPort(host, port)
}

// World supplies only the port. Resolve it on the already authorized host
// and tunnel, never via a client address in the request or in a World row.
func (route liveRoute) zoneSource(zone liveZone, port int) (liveSource, bool) {
	host, _, err := net.SplitHostPort(route.world)
	if err != nil {
		return liveSource{}, false
	}
	addr := liveAddress(host, strconv.Itoa(port))
	return liveSource{liveZone: zone, address: addr, liveRoute: route}, addr != ""
}

// Use the same running servers for the atlas and individual Live views.
// World doesn't supply a version, so nonzero instances still need a lookup.
func (list WorldZoneList) liveZoneAt(i int) (liveZone, bool) {
	s := &list.Data[i]
	if s.BootingUp || s.ZoneID <= 0 || uint64(s.ZoneID) > math.MaxUint32 ||
		s.InstanceID < 0 || s.InstanceID > math.MaxUint16 || s.ClientPort < 1 || s.ClientPort > math.MaxUint16 {
		return liveZone{}, false
	}
	return liveZone{Zone: uint32(s.ZoneID), Instance: uint32(s.InstanceID)}, true
}

// Check nonzero IDs in one query at discovery or stream open, never on position frames.
func liveInstances(db *gorm.DB, list WorldZoneList, zone liveZone, stream bool) (map[uint32]int, error) {
	ports := make(map[uint32]int)
	candidates := make(map[uint32]int)
	var ids []uint32
	for i := range list.Data {
		running, ok := list.liveZoneAt(i)
		if !ok || running.Zone != zone.Zone || (stream && running.Instance != zone.Instance) {
			continue
		}
		id, port := running.Instance, list.Data[i].ClientPort
		if id == 0 {
			// EQEmu's Zone constructor uses Database::GetInstanceVersion(0),
			// which returns zero regardless of whether the zone is static.
			if zone.Version == 0 {
				ports[0] = port
			}
			continue
		}
		candidates[id] = port
		ids = append(ids, id)
	}
	if len(ids) > 0 {
		var matches []uint32
		if err := db.Table("instance_list").Where("zone = ? AND version = ? AND id IN ?", zone.Zone, zone.Version, ids).
			Pluck("id", &matches).Error; err != nil {
			return nil, err
		}
		for _, id := range matches {
			ports[id] = candidates[id]
		}
	}
	return ports, nil
}

func (a *Controller) livePositions(c echo.Context) error {
	return liveResponse(c, a.serveLive(c, nil))
}

// Spire's global error handler otherwise rewrites 400/409/503 to 422.
func liveResponse(c echo.Context, err error) error {
	if c.Response().Committed {
		return nil
	}
	if rejection, ok := err.(*echo.HTTPError); ok {
		return c.JSON(rejection.Code, echo.Map{"error": rejection.Message})
	}
	return err
}

func (a *Controller) serveLive(c echo.Context, command *liveActionRequest) error {
	c.Response().Header().Set("Cache-Control", "no-store, no-transform")
	boots := c.Request().Header.Values(liveBootHeader)
	c.Request().Header.Del(liveBootHeader)
	action := c.QueryParam("action")
	if command != nil {
		action = "command"
	} else if action != "check" && action != "instances" && action != "stream" && action != "atlas" {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid live action")
	}
	var zone liveZone
	if action != "atlas" {
		var err error
		zone, err = parseLiveZone(c)
		if err != nil {
			return err
		}
	}
	release, ok := a.liveLimits.acquire(request.GetUser(c).ID, action)
	if !ok {
		return c.JSON(http.StatusTooManyRequests, echo.Map{"error": "Live request limit reached"})
	}
	defer release()
	if action == "atlas" {
		return a.liveAtlas(c)
	}
	route, game, manage := a.liveAccess(c, zone)
	if route.world == "" || (command != nil && !manage) {
		return liveDenied(c)
	}
	if action == "check" {
		return c.JSON(http.StatusOK, echo.Map{"status": "enabled"})
	}
	ctx := c.Request().Context()
	if command != nil {
		source, active := a.live.source(route, zone)
		if !active {
			return c.JSON(http.StatusOK, echo.Map{"status": "stale"})
		}
		if zone.Instance != 0 {
			var id uint32
			if err := game.WithContext(ctx).Table("instance_list").Select("id").
				Where("zone = ? AND version = ? AND id = ?", zone.Zone, zone.Version, zone.Instance).
				Row().Scan(&id); err != nil || id != zone.Instance {
				return c.JSON(http.StatusOK, echo.Map{"status": "stale"})
			}
		}
		command.liveZone = zone
		return a.dispatchLiveAction(c, source, *command)
	}
	// Only an authorized base stream may renew Play. A malformed binding
	// must never turn into a legacy unbound renewal.
	play := action == "stream" && manage && zone.Instance == 0 && zone.Version == 0 && c.QueryParam("play") == "1" && liveStartOrigin(c)
	var boot string
	if play && len(boots) != 0 {
		if len(boots) != 1 || !validLiveBootToken(boots[0]) {
			return c.JSON(http.StatusBadRequest, liveZoneReply{Status: "invalid"})
		}
		boot = boots[0]
	}
	snapshot, err := a.discoverLive(ctx, route)
	if err != nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "World unavailable")
	}
	ports, err := liveInstances(game.WithContext(ctx), snapshot.WorldZoneList, zone, action == "stream")
	if err != nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "Instance list unavailable")
	}
	if action == "instances" {
		ids := make([]uint32, 0, len(ports))
		for id := range ports {
			ids = append(ids, id)
		}
		sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
		reply := echo.Map{"status": "ok", "instances": ids, "actions": manage}
		if manage && (snapshot.spireZoneStart || snapshot.spireZoneControl) && liveStartOrigin(c) {
			switch snapshot.baseStatus(zone) {
			case "":
				if snapshot.spireZoneStart {
					reply["can_start"] = true
				}
			case "starting":
				reply["starting"] = true
			case "running":
				if snapshot.spireZoneControl {
					reply["can_control"] = true
				}
			}
		}
		return c.JSON(http.StatusOK, reply)
	}
	port := ports[zone.Instance]
	if port == 0 {
		return echo.NewHTTPError(http.StatusConflict, "Zone unavailable")
	}

	// Stream the shared frames on the authenticated HTTP request. No browser
	// access to server credentials, zone ports, or JWTs in logged URLs.
	source, ok := route.zoneSource(zone, port)
	if !ok {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "World unavailable")
	}
	frames, leave, stale := a.live.joinViewer(source, play, boot, streamLiveZone)
	if stale {
		return c.JSON(http.StatusConflict, liveZoneReply{Status: "stale"})
	}
	if frames == nil {
		return c.JSON(http.StatusTooManyRequests, echo.Map{"error": "Live viewer limit reached"})
	}
	defer leave()
	res := c.Response()
	res.Header().Set("Content-Type", "application/x-ndjson")
	res.Header().Set("X-Accel-Buffering", "no")
	// Permissions belong to the viewer, not the shared stream.
	res.Header().Set("X-Spire-Live-Actions", strconv.FormatBool(manage))
	res.Header().Add("Access-Control-Expose-Headers", "X-Spire-Live-Actions")
	if err := flushLive(res, nil); err != nil {
		return err
	}
	// Bound the lifetime of a permission check, even on an idle map.
	lease := time.NewTimer(2*time.Minute - rand.N(15*time.Second))
	defer lease.Stop()
	// Recheck only the explicit Play holder. A successful check needs no
	// reconnect, extra World request or full zone snapshot.
	var playCheck <-chan time.Time
	// The lookup can take seconds on a busy database. Frames keep flowing
	// meanwhile, and only one lookup uses the request at a time.
	type recheck struct{ allowed, failed bool }
	checked := make(chan recheck, 1)
	checking := false
	defer func() {
		if checking {
			<-checked
		}
	}()
	if play {
		playCheck = time.After(livePlayRecheck)
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-lease.C:
			a.live.keepForRenewal(source, frames)
			return renewLive(res, leave, release)
		case <-playCheck:
			playCheck, checking = nil, true
			go func() {
				c.Set(liveAccessFailed, false)
				current, _, allowed := a.liveAccess(c, zone)
				failed, _ := c.Get(liveAccessFailed).(bool)
				checked <- recheck{allowed && current == route, failed}
			}()
		case result := <-checked:
			checking = false
			if result.failed {
				// The grant lapses on its own unless a later lookup confirms it.
				playCheck = time.After(time.Second)
				continue
			}
			if !result.allowed || !a.live.extendPlay(source, frames) {
				return renewLive(res, leave, release)
			}
			playCheck = time.After(livePlayRecheck)
		case data, ok := <-frames:
			if !ok {
				return nil
			}
			if err := flushLive(res, data); err != nil {
				return err
			}
		}
	}
}

func renewLive(res *echo.Response, leave, release func()) error {
	// The browser can reconnect as soon as it sees the renewal frame,
	// before the handler returns. Both deferred cleanups are idempotent.
	leave()
	release()
	return flushLive(res, []byte("{\"status\":\"renew\"}\n"))
}

// Only bound active writes. An armed HTTP/2 deadline can otherwise reset
// a healthy stream between frames while a remote zone handles a command.
func flushLive(res *echo.Response, frame []byte) error {
	writer := http.NewResponseController(res.Writer)
	if err := writer.SetWriteDeadline(time.Now().Add(4 * time.Second)); err == nil {
		defer writer.SetWriteDeadline(time.Time{})
	} else if !errors.Is(err, http.ErrNotSupported) {
		return err
	}
	if frame == nil {
		res.WriteHeader(http.StatusOK)
	} else if _, err := res.Write(frame); err != nil {
		return err
	}
	return writer.Flush()
}
