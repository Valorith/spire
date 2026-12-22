package eqemuserver

import (
	"context"
	"math"
	"net/http"
	"sort"
	"time"

	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
)

type liveAtlasRule struct {
	RulesetID           uint
	IsDefault, IsActive bool
	RuleName, RuleValue string
}

type liveAtlasZone struct {
	Zone, Version uint32
	Ruleset       uint
}

// The content and rules databases can be separate. Resolve all overrides in
// one game query and match them to configured zone versions in one content
// query, before even consulting the shared World cache.
func (conn *liveConnection) atlasZones(ctx context.Context) (map[liveZone]bool, error) {
	var rules []liveAtlasRule
	err := conn.game.WithContext(ctx).Table("rule_sets").
		Select(`rule_sets.ruleset_id, rule_sets.name = 'default' AS is_default,
			COALESCE(rule_sets.ruleset_id = `+liveServerRuleset+`, 0) AS is_active, v.rule_name, v.rule_value`).
		Joins("LEFT JOIN rule_values AS v ON v.ruleset_id = rule_sets.ruleset_id AND v.rule_name = ?", liveRule).
		Order("is_default DESC").Find(&rules).Error
	if err != nil {
		return nil, err
	}
	// A known set with no override inherits the default. Only an unknown
	// zone ruleset falls back to the server's selected RuleSet.
	bySet := make(map[uint]bool, len(rules))
	var base, fallback, anyEnabled bool
	for _, r := range rules {
		on := base
		if r.RuleName == liveRule {
			on = liveRuleOn(r.RuleValue)
		}
		if r.IsDefault {
			base = on
		}
		if r.IsDefault || r.IsActive {
			fallback = on
		}
		bySet[r.RulesetID] = on
		anyEnabled = anyEnabled || on
	}
	if !anyEnabled {
		return nil, nil
	}

	var zones []liveAtlasZone
	err = conn.content.WithContext(ctx).Table("zone").Select("zoneidnumber AS zone, version, ruleset").
		Where("zoneidnumber BETWEEN 1 AND 4294967295 AND version BETWEEN 0 AND 255 AND ruleset >= 0").
		Find(&zones).Error
	if err != nil {
		return nil, err
	}
	enabled := make(map[liveZone]bool)
	for _, z := range zones {
		on, known := bySet[z.Ruleset]
		if !known {
			on = fallback
		}
		key := liveZone{Zone: z.Zone, Version: z.Version}
		// A conflicting configuration must not expose the zone.
		previous, seen := enabled[key]
		enabled[key] = on && (!seen || previous)
	}
	for key, on := range enabled {
		if !on {
			delete(enabled, key)
		}
	}
	return enabled, nil
}

type liveAtlasCount struct {
	liveZone
	Players int `json:"players"`
}

type liveAtlasInstance struct {
	Key                 liveZone `gorm:"embedded"`
	StartTime, Duration uint32
	NeverExpires        uint8
	CheckedAt           int64
}

func (i liveAtlasInstance) current(started, now time.Time) bool {
	// EQEmu recycles IDs and stores whole seconds. Even a start in the
	// same second as discovery could be a replacement. Bound the cutoff
	// by both Spire and the game DB clock, subtracting the entire elapsed
	// interval (including cache age and SQL latency) from the latter.
	if started.IsZero() || now.Before(started) || i.StartTime == 0 {
		return false
	}
	dbStart := time.Unix(i.CheckedAt, 0).Add(-now.Sub(started))
	if int64(i.StartTime) >= min(started.Unix(), dbStart.Unix()) {
		return false
	}
	// Match Database::CheckInstanceExpired, including its widened sum.
	return i.NeverExpires == 1 || (i.NeverExpires == 0 &&
		int64(i.StartTime)+int64(i.Duration) > max(now.Unix(), i.CheckedAt))
}

// World provides counts per running zone and instance, but no version.
// Resolve nonzero instances together on every request. The ID, zone and
// lifetime must cover the original snapshot before applying version rules.
func liveAtlasCounts(game *gorm.DB, list liveWorldSnapshot, enabled map[liveZone]bool) ([]liveAtlasCount, error) {
	players := make(map[liveZone]int)
	var ids []uint32
	var running []liveZone
	for i := range list.Data {
		key, ok := list.liveZoneAt(i)
		if !ok {
			continue
		}
		n := list.Data[i].NumberPlayers
		// A replacement may be empty while the old process still reports
		// players. Either order is ambiguous during a zone restart.
		if _, duplicate := players[key]; duplicate || n <= 0 || n > math.MaxUint16 {
			players[key] = 0
			continue
		}
		players[key] = n
		if key.Instance == 0 {
			running = append(running, key) // Base zones always run version zero.
		} else {
			ids = append(ids, key.Instance)
		}
	}
	if len(ids) > 0 {
		var instances []liveAtlasInstance
		if err := game.Table("instance_list").
			Select("id AS instance, zone, version, start_time, duration, never_expires, UNIX_TIMESTAMP() AS checked_at").
			Where("id IN ? AND zone BETWEEN 1 AND 4294967295 AND version BETWEEN 0 AND 255", ids).
			Find(&instances).Error; err != nil {
			return nil, err
		}
		now := time.Now()
		for _, i := range instances {
			if i.current(list.started, now) {
				running = append(running, i.Key)
			}
		}
	}
	counts := make([]liveAtlasCount, 0, len(running))
	for _, z := range running {
		n := players[liveZone{Zone: z.Zone, Instance: z.Instance}]
		if n > 0 && enabled[liveZone{Zone: z.Zone, Version: z.Version}] {
			counts = append(counts, liveAtlasCount{liveZone: z, Players: n})
		}
	}
	sort.Slice(counts, func(i, j int) bool {
		a, b := counts[i], counts[j]
		if a.Zone != b.Zone {
			return a.Zone < b.Zone
		}
		if a.Version != b.Version {
			return a.Version < b.Version
		}
		return a.Instance < b.Instance
	})
	return counts, nil
}

func (a *Controller) liveAtlas(c echo.Context) error {
	// World counts hidden GMs and offline traders. Even get_client_list full
	// lacks the zone's IsVisibleClient state. Require independent read access
	// to these same totals via eqemuserver/zone-list before any discovery.
	conn := a.authorizeLive(c, true)
	if conn == nil {
		return liveDenied(c)
	}
	ctx := c.Request().Context()
	enabled, err := conn.atlasZones(ctx)
	if err != nil {
		c.Set(liveAccessFailed, true)
		return liveDenied(c)
	}
	if len(enabled) == 0 {
		return c.JSON(http.StatusOK, echo.Map{"status": "disabled"})
	}
	list, err := a.discoverLive(ctx, conn.route)
	if err != nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "World unavailable")
	}
	counts, err := liveAtlasCounts(conn.game.WithContext(ctx), list, enabled)
	if err != nil {
		return echo.NewHTTPError(http.StatusServiceUnavailable, "Instance list unavailable")
	}
	return c.JSON(http.StatusOK, echo.Map{"status": "enabled", "zones": counts})
}
