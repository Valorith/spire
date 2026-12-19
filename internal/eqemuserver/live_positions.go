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
func liveRuleEnabled(ctx context.Context, content, rules *gorm.DB, zone liveZone) bool {
	if content == nil || rules == nil {
		return false
	}
	var set uint
	if err := content.WithContext(ctx).Table("zone").Select("ruleset").
		Where("zoneidnumber = ? AND version = ?", zone.Zone, zone.Version).Row().Scan(&set); err != nil {
		return false
	}
	var value string
	err := rules.WithContext(ctx).Table("rule_values AS v").
		Select("v.rule_value").Joins("JOIN rule_sets AS s ON s.ruleset_id = v.ruleset_id").
		Where(`v.rule_name = ? AND (s.name = 'default' OR s.ruleset_id = COALESCE(
			(SELECT ruleset_id FROM rule_sets WHERE ruleset_id = ?),
			(SELECT r.ruleset_id FROM rule_sets r JOIN variables g ON g.value = r.name WHERE g.varname = 'RuleSet' LIMIT 1)
		))`, liveRule, set).
		Order("CASE WHEN s.name = 'default' THEN 1 ELSE 0 END").Limit(1).Row().Scan(&value)
	if err != nil {
		return false
	}
	return liveRuleOn(value)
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

// Never use a grant on a remote editor connection to open the local zone API.
func (a *Controller) liveConsole(c echo.Context, zone liveZone) string {
	if !env.IsAppEnvLocal() || !a.serverconfig.Exists() {
		return ""
	}
	user := request.GetUser(c)
	var conn models.UserServerDatabaseConnection
	if user.ID != 0 {
		conn = a.db.GetUserConnection(user)
		id, ok := request.AuthorizedConnectionID(c)
		if !ok || id != conn.ServerDatabaseConnectionId || (id == 0 && !user.IsAdmin) {
			return ""
		}
	}
	content := a.db.BoundDatabase(models.Zone{}, user, conn)
	rules := a.db.BoundDatabase(models.RuleValue{}, user, conn)
	if !liveRuleEnabled(c.Request().Context(), content, rules, zone) {
		return ""
	}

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
	if conn.ServerDatabaseConnectionId != 0 {
		db := conn.ServerDatabaseConnection
		if !sameLiveDB(cfg.Server.Database, db.DbHost, db.DbPort, db.DbName) {
			return ""
		}
		if db.ContentDbUsername != "" {
			if !sameLiveDB(cfg.Server.ContentDatabase, db.ContentDbHost, db.ContentDbPort, db.ContentDbName) {
				return ""
			}
		}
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

func liveInstances(list WorldZoneList, zone uint32) map[uint32]int {
	ports := make(map[uint32]int)
	for _, s := range list.Data {
		if s.BootingUp || s.ZoneID != int(zone) || s.InstanceID < 0 || s.ClientPort < 1 || s.ClientPort > 65535 {
			continue
		}
		ports[uint32(s.InstanceID)] = s.ClientPort
	}
	return ports
}

func (a *Controller) livePositions(c echo.Context) error {
	c.Response().Header().Set("Cache-Control", "no-store")
	zone, err := parseLiveZone(c)
	if err != nil {
		return err
	}
	address := a.liveConsole(c, zone)
	if address == "" {
		return c.JSON(http.StatusOK, echo.Map{"status": "disabled"})
	}
	if c.QueryParam("action") == "check" {
		return c.JSON(http.StatusOK, echo.Map{"status": "enabled"})
	}
	if c.QueryParam("action") != "instances" && c.QueryParam("action") != "stream" {
		return echo.NewHTTPError(http.StatusBadRequest, "Invalid live action")
	}
	console := telnet.NewClientWithAddress(a.logger, address)
	list, err := readZoneList(console)
	console.Close()
	if err != nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "World unavailable")
	}
	ports := liveInstances(list, zone.Zone)
	if c.QueryParam("action") == "instances" {
		ids := make([]uint32, 0, len(ports))
		for id := range ports {
			ids = append(ids, id)
		}
		sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
		return c.JSON(http.StatusOK, echo.Map{"status": "ok", "instances": ids})
	}
	port := ports[zone.Instance]
	if port == 0 {
		return echo.NewHTTPError(http.StatusConflict, "Zone unavailable")
	}

	// Stream the shared frames on the authenticated HTTP request. No browser
	// access to server credentials, zone ports, or JWTs in logged URLs.
	ctx := c.Request().Context()
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "World unavailable")
	}
	frames, leave := a.live.join(liveSource{zone, net.JoinHostPort(host, strconv.Itoa(port))}, streamLiveZone)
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
