package eqemuserver

import (
	"context"
	"errors"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/EQEmuTools/spire/internal/env"
	"github.com/EQEmuTools/spire/internal/eqemuserverconfig"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/telnet"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
)

const liveRule = "Zone:EnableSpireLivePositions"
const liveActionRule = "Zone:EnableSpireLiveActions"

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
func liveRules(ctx context.Context, content, rules *gorm.DB, zone liveZone) (observe, manage bool) {
	if content == nil || rules == nil {
		return false, false
	}
	var set uint
	if err := content.WithContext(ctx).Table("zone").Select("ruleset").
		Where("zoneidnumber = ? AND version = ?", zone.Zone, zone.Version).Row().Scan(&set); err != nil {
		return false, false
	}
	var values []struct{ RuleName, RuleValue string }
	err := rules.WithContext(ctx).Table("rule_values AS v").
		Select("v.rule_name, v.rule_value").Joins("JOIN rule_sets AS s ON s.ruleset_id = v.ruleset_id").
		Where(`v.rule_name IN ? AND (s.name = 'default' OR s.ruleset_id = COALESCE(
			(SELECT ruleset_id FROM rule_sets WHERE ruleset_id = ?),
			(SELECT r.ruleset_id FROM rule_sets r JOIN variables g ON g.value = r.name WHERE g.varname = 'RuleSet' LIMIT 1)
		))`, []string{liveRule, liveActionRule}, set).
		Order("CASE WHEN s.name = 'default' THEN 0 ELSE 1 END").Find(&values).Error
	if err != nil {
		return false, false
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
	return observe, observe && manage
}

func liveRuleOn(value string) bool {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "1", "true", "yes", "y", "on", "enable", "enabled":
		return true
	}
	return false
}

func sameLiveDB(db *eqemuserverconfig.DatabaseConfig, host, port, name string) bool {
	return db != nil && name != "" && db.Db == name && strings.EqualFold(db.Host, host) && db.Port == port
}

// Keep the console and game database bound to the same authorized connection.
// Never use a grant on a remote editor connection to open the local zone API.
func (a *Controller) liveAccess(c echo.Context, zone liveZone) (string, *gorm.DB, bool) {
	if !env.IsAppEnvLocal() || !a.serverconfig.Exists() {
		return "", nil, false
	}
	user := request.GetUser(c)
	var conn models.UserServerDatabaseConnection
	if user.ID != 0 {
		conn = a.db.GetUserConnection(user)
		id, ok := request.AuthorizedConnectionID(c)
		if !ok || id != conn.ServerDatabaseConnectionId || (id == 0 && !user.IsAdmin) {
			return "", nil, false
		}
	}
	content := a.db.BoundDatabase(models.Zone{}, user, conn)
	game := a.db.BoundDatabase(models.RuleValue{}, user, conn)
	observe, manage := liveRules(c.Request().Context(), content, game, zone)
	if !observe {
		return "", nil, false
	}

	cfg, err := a.serverconfig.Get()
	if err != nil || cfg.Server.Database == nil {
		return "", nil, false
	}
	if cfg.WebAdmin != nil && cfg.WebAdmin.Launcher != nil {
		switch cfg.WebAdmin.Launcher.DistributedNodeType {
		case LauncherNodeTypeRoot, LauncherNodeTypeLeaf:
			return "", nil, false
		}
	}
	if conn.ServerDatabaseConnectionId != 0 {
		db := conn.ServerDatabaseConnection
		if !sameLiveDB(cfg.Server.Database, db.DbHost, db.DbPort, db.DbName) {
			return "", nil, false
		}
		if db.ContentDbUsername != "" {
			if !sameLiveDB(cfg.Server.ContentDatabase, db.ContentDbHost, db.ContentDbPort, db.ContentDbName) {
				return "", nil, false
			}
		}
	}
	console := cfg.Server.World.Telnet
	request.BindConnection(c, conn)
	return liveAddress(console.IP, console.Port), game, manage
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

// World reports running instance IDs without versions. Check nonzero IDs
// in one query at discovery or stream open, never on position frames.
func liveInstances(db *gorm.DB, list WorldZoneList, zone liveZone, stream bool) (map[uint32]int, error) {
	ports := make(map[uint32]int)
	candidates := make(map[uint32]int)
	var ids []uint32
	for _, s := range list.Data {
		if s.BootingUp || s.ZoneID != int(zone.Zone) || s.InstanceID < 0 || s.InstanceID > 65535 ||
			s.ClientPort < 1 || s.ClientPort > 65535 {
			continue
		}
		id := uint32(s.InstanceID)
		if stream && id != zone.Instance {
			continue
		}
		if id == 0 {
			// EQEmu's Zone constructor uses Database::GetInstanceVersion(0),
			// which returns zero regardless of whether the zone is static.
			if zone.Version == 0 {
				ports[0] = s.ClientPort
			}
			continue
		}
		candidates[id] = s.ClientPort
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
	return a.serveLive(c, nil)
}

func (a *Controller) serveLive(c echo.Context, command *liveActionRequest) error {
	c.Response().Header().Set("Cache-Control", "no-store")
	zone, err := parseLiveZone(c)
	if err != nil {
		return err
	}
	address, game, manage := a.liveAccess(c, zone)
	if address == "" || (command != nil && !manage) {
		return c.JSON(http.StatusOK, echo.Map{"status": "disabled"})
	}
	action := c.QueryParam("action")
	if command != nil {
		action = "stream" // Resolve this exact instance using the stream's authorization checks.
	}
	if action == "check" {
		return c.JSON(http.StatusOK, echo.Map{"status": "enabled"})
	}
	if action != "instances" && action != "stream" {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid live action")
	}
	console := telnet.NewClientWithAddress(a.logger, address)
	list, err := readZoneList(console)
	console.Close()
	if err != nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "World unavailable")
	}
	ctx := c.Request().Context()
	ports, err := liveInstances(game.WithContext(ctx), list, zone, action == "stream")
	if err != nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "Instance list unavailable")
	}
	if action == "instances" {
		ids := make([]uint32, 0, len(ports))
		for id := range ports {
			ids = append(ids, id)
		}
		sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
		return c.JSON(http.StatusOK, echo.Map{"status": "ok", "instances": ids, "actions": manage && liveWriteOrigin(c)})
	}
	port := ports[zone.Instance]
	if port == 0 {
		return echo.NewHTTPError(http.StatusConflict, "Zone unavailable")
	}

	// Stream the shared frames on the authenticated HTTP request. No browser
	// access to server credentials, zone ports, or JWTs in logged URLs.
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "World unavailable")
	}
	source := liveSource{zone, net.JoinHostPort(host, strconv.Itoa(port))}
	if command != nil {
		command.liveZone = zone
		return a.dispatchLiveAction(c, source, *command)
	}
	frames, leave := a.live.join(source, streamLiveZone)
	defer leave()
	res := c.Response()
	res.Header().Set("Content-Type", "application/x-ndjson")
	res.Header().Set("X-Accel-Buffering", "no")
	res.WriteHeader(http.StatusOK)
	res.Flush()
	// Bound the lifetime of a permission check, even on an idle map.
	lease := time.NewTimer(2 * time.Minute)
	defer lease.Stop()
	writer := http.NewResponseController(res.Writer)
	defer writer.SetWriteDeadline(time.Time{})
	for {
		var frame []byte
		renew := false
		select {
		case <-ctx.Done():
			return nil
		case <-lease.C:
			frame = []byte("{\"status\":\"renew\"}\n")
			renew = true
		case data, ok := <-frames:
			if !ok {
				return nil
			}
			frame = data
		}
		if err := writer.SetWriteDeadline(time.Now().Add(4 * time.Second)); err != nil && !errors.Is(err, http.ErrNotSupported) {
			return err
		}
		if _, err := res.Write(frame); err != nil {
			return err
		}
		res.Flush()
		if renew {
			return nil
		}
	}
}
