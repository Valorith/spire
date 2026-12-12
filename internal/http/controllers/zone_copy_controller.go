package controllers

import (
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/EQEmuTools/spire/internal/auditlog"
	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/env"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/http/routes"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/permissions"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
)

type ZoneCopyController struct {
	db          *database.Resolver
	permissions *permissions.Service
	audit       *auditlog.UserEvent
}

func NewZoneCopyController(db *database.Resolver, permissions *permissions.Service, audit *auditlog.UserEvent) *ZoneCopyController {
	return &ZoneCopyController{db, permissions, audit}
}

func (z *ZoneCopyController) Routes() []*routes.Route {
	return []*routes.Route{
		routes.RegisterRoute(http.MethodPost, "zone-editor/duplicate", z.duplicate, nil),
	}
}

type zoneCopyRequest struct {
	SourceID  int      `json:"source_id"`
	ZoneID    int      `json:"zoneidnumber"`
	ShortName string   `json:"short_name"`
	LongName  string   `json:"long_name"`
	Tables    []string `json:"tables"`
}

type zoneCopyResult struct {
	Zone   models.Zone      `json:"zone"`
	Counts map[string]int64 `json:"counts"`
}

// Only server-owned identifiers can enter the copy statements. Keep parent
// tables ahead of their dependents and require the underlying CRUD grants.
type zoneCopyTable struct {
	model    models.Modelable
	resource string
	column   string
	version  string
}

var zoneCopyTables = []zoneCopyTable{
	{models.Zone{}, "zone", "zoneidnumber", ""},
	{models.AdventureTemplate{}, "adventure_template", "zone", "zone_version"},
	{models.Door{}, "door", "zone", "version"},
	{models.GlobalLoot{}, "global_loot", "zone", ""},
	{models.SpawnCondition{}, "spawn_condition", "zone", ""},
	{models.SpawnConditionValue{}, "spawn_condition_value", "zone", ""},
	{models.SpawnEvent{}, "spawn_event", "zone", ""},
	{models.Grid{}, "grid", "zoneid", ""},
	{models.GridEntry{}, "grid_entry", "zoneid", ""},
	{models.Spawn2{}, "spawn_2", "zone", "version"},
	{models.Spawngroup{}, "spawngroup", "", ""},
	{models.Spawnentry{}, "spawnentry", "", ""},
	{models.Trap{}, "trap", "zone", "version"},
	{models.ZonePoint{}, "zone_point", "zone", "version"},
	{models.BlockedSpell{}, "blocked_spell", "zoneid", ""},
	{models.CharCreateCombination{}, "char_create_combination", "start_zone", ""},
	{models.CharacterExpModifier{}, "character_exp_modifier", "zone_id", "instance_version"},
	{models.Fishing{}, "fishing", "zoneid", ""},
	{models.Forage{}, "forage", "zoneid", ""},
	{models.Graveyard{}, "graveyard", "zone_id", ""},
	{models.GroundSpawn{}, "ground_spawn", "zoneid", "version"},
	{models.Object{}, "object", "zoneid", "version"},
	{models.QuestGlobal{}, "quest_global", "zoneid", ""},
	{models.ZoneFlag{}, "zone_flag", "zoneID", ""},
}

var zoneCopyName = regexp.MustCompile("^[a-z0-9_]{1,32}$")

func (in *zoneCopyRequest) plan() ([]zoneCopyTable, error) {
	in.ShortName = strings.ToLower(strings.TrimSpace(in.ShortName))
	in.LongName = strings.TrimSpace(in.LongName)
	if in.SourceID <= 0 || in.ZoneID < 1 || in.ZoneID > 65535 || !zoneCopyName.MatchString(in.ShortName) ||
		len(in.LongName) == 0 || utf8.RuneCountInString(in.LongName) > 255 {
		return nil, errors.New("Enter a valid source, zone ID and names")
	}
	selected := map[string]bool{"zone": true}
	for _, name := range in.Tables {
		if selected[name] {
			return nil, errors.New("Duplicate table selection")
		}
		selected[name] = true
	}
	if selected["spawngroup"] && !selected["spawn2"] || selected["spawnentry"] && !selected["spawngroup"] {
		return nil, errors.New("Copying spawn groups and entries requires spawns")
	}
	if selected["spawngroup"] {
		selected["spawnentry"] = true
	}
	if selected["grid_entries"] && !selected["grid"] {
		return nil, errors.New("Waypoints require grids")
	}
	if (selected["spawn_condition_values"] || selected["spawn_events"]) && !selected["spawn_conditions"] {
		return nil, errors.New("Spawn values and events require spawn conditions")
	}
	var plan []zoneCopyTable
	for _, table := range zoneCopyTables {
		if selected[table.model.TableName()] {
			plan = append(plan, table)
		}
	}
	if len(plan) != len(selected) {
		return nil, errors.New("Unknown zone table")
	}
	return plan, nil
}

func (z *ZoneCopyController) duplicate(c echo.Context) error {
	var in zoneCopyRequest
	if err := c.Bind(&in); err != nil {
		return c.JSON(http.StatusBadRequest, echo.Map{"error": "Invalid zone copy request"})
	}
	plan, err := in.plan()
	if err != nil {
		return c.JSON(http.StatusBadRequest, echo.Map{"error": err.Error()})
	}
	user := request.GetUser(c)
	var connectionID uint
	if user.ID > 0 {
		conn := z.db.GetUserConnection(user)
		connectionID = conn.ServerDatabaseConnectionId
		for _, table := range plan {
			path := "/api/v1/" + table.resource
			if connectionID > 0 && (!z.permissions.CanAccessRoute(c, user, connectionID, path, false) ||
				!z.permissions.CanAccessRoute(c, user, connectionID, path, true)) {
				return c.JSON(http.StatusForbidden, echo.Map{"error": "Read and write access required for " + table.resource})
			}
			if conn.ServerDatabaseConnection.ContentDbUsername != "" && table.model.Connection() != (models.Zone{}).Connection() {
				return c.JSON(http.StatusConflict, echo.Map{"error": "Cannot copy across database connections. Deselect " + table.model.TableName()})
			}
		}
	}
	if env.IsAppEnvProduction() && connectionID == 0 {
		return c.JSON(http.StatusForbidden, echo.Map{"error": "Select a server connection before copying zones"})
	}
	db := z.db.Get(models.Zone{}, c)
	if db == nil {
		return c.JSON(http.StatusServiceUnavailable, echo.Map{"error": "Zone database unavailable"})
	}
	if user.ID > 0 && z.db.GetUserConnection(user).ServerDatabaseConnectionId != connectionID {
		return c.JSON(http.StatusConflict, echo.Map{"error": "Server connection changed. Reload the zone."})
	}
	result, err := copyZone(db.WithContext(c.Request().Context()), in, plan)
	if err != nil {
		var conflict operationalEditorConflictError
		if errors.As(err, &conflict) {
			return c.JSON(http.StatusConflict, echo.Map{"error": conflict.Error()})
		}
		c.Logger().Errorf("Zone copy failed: %v", err)
		return c.JSON(http.StatusInternalServerError, echo.Map{"error": "Could not duplicate zone"})
	}
	if z.audit != nil && z.db.GetSpireDb() != nil {
		z.audit.LogUserEvent(c, "ZONE_DUPLICATE", fmt.Sprintf("Copied zone row %d to %s (%d), records %v",
			in.SourceID, in.ShortName, in.ZoneID, result.Counts))
	}
	return c.JSON(http.StatusOK, result)
}

type zoneCopyColumn struct {
	Table        string `gorm:"column:table_name"`
	Name         string `gorm:"column:column_name"`
	Extra        string
	Transactions string
}

func copyZone(db *gorm.DB, in zoneCopyRequest, plan []zoneCopyTable) (zoneCopyResult, error) {
	result := zoneCopyResult{Counts: map[string]int64{}}
	err := db.Transaction(func(tx *gorm.DB) error {
		names := make([]string, 0, len(plan))
		for _, table := range plan {
			names = append(names, table.model.TableName())
		}
		// Copy actual columns, including custom content, but never generated
		// values or global auto-increment IDs. Refuse non-transactional tables
		// before the first write, even on older EQEmu schemas.
		var columns []zoneCopyColumn
		err := tx.Raw(`SELECT c.table_name AS table_name, c.column_name AS column_name,
            c.extra AS extra, e.transactions AS transactions
            FROM information_schema.columns c
            JOIN information_schema.tables t ON t.table_schema=c.table_schema AND t.table_name=c.table_name
            JOIN information_schema.engines e ON e.engine=t.engine
            WHERE c.table_schema=DATABASE() AND c.table_name IN ?
            ORDER BY c.ordinal_position`, names).Scan(&columns).Error
		if err != nil {
			return err
		}
		byTable := map[string][]string{}
		for _, col := range columns {
			if col.Transactions != "YES" {
				return operationalEditorConflict("%s does not support transactions", col.Table)
			}
			extra := strings.ToLower(col.Extra)
			if strings.Contains(extra, "virtual generated") || strings.Contains(extra, "stored generated") ||
				(strings.Contains(extra, "auto_increment") && col.Table != "grid" && col.Table != "spawn_conditions" && col.Table != "spawn_condition_values") {
				continue
			}
			byTable[col.Table] = append(byTable[col.Table], col.Name)
		}
		for _, name := range names {
			if len(byTable[name]) == 0 {
				return operationalEditorConflict("Table %s is unavailable", name)
			}
		}
		var source models.Zone
		row := tx.Raw("SELECT * FROM zone WHERE id = ? FOR UPDATE", in.SourceID).Scan(&source)
		if row.Error != nil {
			return row.Error
		}
		if row.RowsAffected != 1 || source.ShortName.String == "" || source.Zoneidnumber < 1 {
			return operationalEditorConflict("The source zone is unavailable")
		}
		var taken []int
		if err := tx.Raw("SELECT id FROM zone WHERE zoneidnumber = ? OR short_name = ? LIMIT 1 FOR UPDATE",
			in.ZoneID, in.ShortName).Scan(&taken).Error; err != nil {
			return err
		}
		if len(taken) != 0 {
			return operationalEditorConflict("Zone ID or short name is already in use")
		}
		for _, table := range plan {
			name := table.model.TableName()
			if name == "spawngroup" {
				if err := copySpawnGroups(tx, byTable, in, result.Counts); err != nil {
					return err
				}
				continue
			}
			if name == "spawnentry" {
				continue // Copied with its group.
			}
			count, err := copyZoneRows(tx, table, byTable, source, in)
			if err != nil {
				return err
			}
			result.Counts[name] = count
		}
		if result.Counts["graveyard"] > 0 && source.GraveyardId > 0 {
			// A zone can use another zone's graveyard. Only remap local ones.
			if err := tx.Exec(`UPDATE zone z JOIN graveyard src ON src.id = z.graveyard_id AND src.zone_id = ?
                    JOIN graveyard dst ON dst.zone_id = z.zoneidnumber AND dst.x = src.x AND dst.y = src.y
                    AND dst.z = src.z AND dst.heading = src.heading
                    SET z.graveyard_id = dst.id WHERE z.zoneidnumber = ?`, source.Zoneidnumber, in.ZoneID).Error; err != nil {
				return err
			}
		}
		return tx.Where("zoneidnumber = ? AND short_name = ?", in.ZoneID, in.ShortName).First(&result.Zone).Error
	})
	if err != nil {
		return zoneCopyResult{}, err
	}
	return result, nil
}

func copyIdentifier(name string) string {
	return "`" + strings.ReplaceAll(name, "`", "``") + "`"
}

// Use the newly copied spawns as the exact set of groups to clone. Group
// limits and chances then stay independent, with a single new group shared
// by all points that shared one in the source. NPC definitions remain global.
func copySpawnGroups(tx *gorm.DB, columns map[string][]string, in zoneCopyRequest, counts map[string]int64) error {
	const used = "(SELECT DISTINCT spawngroupID FROM spawn2 WHERE zone = ? AND spawngroupID > 0)"
	var expected int64
	if err := tx.Raw("SELECT COUNT(*) FROM "+used+" ids", in.ShortName).Scan(&expected).Error; err != nil {
		return err
	}
	counts["spawngroup"], counts["spawnentry"] = 0, 0
	if expected == 0 {
		return nil
	}

	// Names fit the 50-character column even with a 32-character short
	// name, a 5-digit zone ID and a 10-digit unsigned source group ID.
	prefix := fmt.Sprintf("%s_%d_", in.ShortName, in.ZoneID)
	const match = " JOIN spawngroup dst ON dst.name = CONCAT(?, ids.spawngroupID)"
	var existing int
	if err := tx.Raw("SELECT COUNT(*) FROM "+used+" ids"+match, in.ShortName, prefix).Scan(&existing).Error; err != nil {
		return err
	}
	if existing > 0 {
		return operationalEditorConflict("Destination spawn group names are in use")
	}

	for _, table := range []string{"spawngroup", "spawnentry"} {
		var targets, values []string
		var args []any
		for _, field := range columns[table] {
			column := copyIdentifier(field)
			targets = append(targets, column)
			switch {
			case table == "spawngroup" && strings.EqualFold(field, "name"):
				values = append(values, "CONCAT(?, src.id)")
				args = append(args, prefix)
			case table == "spawnentry" && strings.EqualFold(field, "spawngroupID"):
				values = append(values, "dst.id")
			default:
				values = append(values, "src."+column)
			}
		}
		args = append(args, in.ShortName)
		join := " JOIN " + used + " ids ON ids.spawngroupID = src."
		if table == "spawngroup" {
			join += "id"
		} else {
			join += "spawngroupID" + match
			args = append(args, prefix)
		}
		quoted := copyIdentifier(table)
		stmt := "INSERT INTO " + quoted + " (" + strings.Join(targets, ",") + ") SELECT " +
			strings.Join(values, ",") + " FROM " + quoted + " src" + join
		result := tx.Exec(stmt, args...)
		if result.Error != nil {
			return fmt.Errorf("copying %s: %w", table, result.Error)
		}
		counts[table] = result.RowsAffected
		if table == "spawngroup" && result.RowsAffected != expected {
			return operationalEditorConflict("A source spawn group is missing")
		}
	}
	remap := tx.Exec("UPDATE spawn2 ids"+match+" SET ids.spawngroupID = dst.id WHERE ids.zone = ? AND ids.spawngroupID > 0",
		prefix, in.ShortName)
	if remap.Error != nil {
		return remap.Error
	}
	var unmapped int
	if err := tx.Raw("SELECT COUNT(*) FROM spawn2 s LEFT JOIN spawngroup g ON g.id=s.spawngroupID "+
		"WHERE s.zone=? AND s.spawngroupID>0 AND (g.id IS NULL OR LEFT(g.name, CHAR_LENGTH(?)) <> ?)",
		in.ShortName, prefix, prefix).Scan(&unmapped).Error; err != nil {
		return err
	}
	if unmapped != 0 {
		return operationalEditorConflict("Could not remap all copied spawn groups")
	}
	return nil
}

func copyZoneRows(tx *gorm.DB, table zoneCopyTable, columns map[string][]string, source models.Zone, in zoneCopyRequest) (int64, error) {
	name := table.model.TableName()
	quotedTable := copyIdentifier(name)
	var from, to any = source.Zoneidnumber, in.ZoneID
	filter := copyIdentifier(table.column) + " = ?"
	if name == "global_loot" {
		// EQEmu matches numeric zone IDs separated by pipes. A new loot row
		// should apply only to the copy, never to the other zones in that list.
		filter = "LOCATE(CONCAT('|', ?, '|'), CONCAT('|', zone, '|')) > 0"
	} else if table.column == "zone" {
		from, to = source.ShortName.String, in.ShortName
	}
	if name == "zone" {
		filter, from = "id = ?", source.ID
	} else {
		var taken int
		if err := tx.Raw("SELECT EXISTS (SELECT 1 FROM "+quotedTable+" WHERE "+filter+")", to).Scan(&taken).Error; err != nil {
			return 0, err
		}
		if taken != 0 {
			return 0, operationalEditorConflict("Destination already has records in %s", name)
		}
	}
	var targets, values []string
	var args []any
	for _, field := range columns[name] {
		quoted := copyIdentifier(field)
		targets = append(targets, quoted)
		switch {
		case strings.EqualFold(field, table.column):
			values, args = append(values, "?"), append(args, to)
		case name == "zone" && field == "short_name":
			values, args = append(values, "?"), append(args, in.ShortName)
		case name == "zone" && field == "long_name":
			values, args = append(values, "?"), append(args, in.LongName)
		case name == "zone" && (field == "file_name" || field == "map_file_name"):
			values = append(values, "COALESCE(NULLIF("+quoted+", ''), short_name)")
		case name == "doors" && field == "dest_zone":
			values = append(values, "IF("+quoted+" = ?, ?, "+quoted+")")
			args = append(args, source.ShortName.String, in.ShortName)
		case name == "zone_points" && field == "target_zone_id",
			name == "adventure_template" && (field == "zone_in_zone_id" || field == "graveyard_zone_id"):
			// Preserve links to external zones. Only redirect self-references.
			values = append(values, "IF("+quoted+" = ?, ?, "+quoted+")")
			args = append(args, source.Zoneidnumber, in.ZoneID)
		case name == "spawn2" && field == "_condition" && columns["spawn_conditions"] == nil:
			values = append(values, "0")
		case name == "spawn2" && field == "pathgrid" && columns["grid"] == nil:
			values = append(values, "0")
		default:
			values = append(values, quoted)
		}
	}
	args = append(args, from)
	if name == "spawn_condition_values" {
		// Live instance IDs belong to the original zone.
		filter += " AND instance_id = 0"
	}
	if table.version != "" {
		if name == "traps" {
			filter += " AND " + copyIdentifier(table.version) + " = ?"
		} else {
			filter += " AND " + copyIdentifier(table.version) + " IN (?, -1)"
		}
		args = append(args, source.Version)
	}
	stmt := "INSERT INTO " + quotedTable + " (" + strings.Join(targets, ",") + ") SELECT " +
		strings.Join(values, ",") + " FROM " + quotedTable + " WHERE " + filter
	inserted := tx.Exec(stmt, args...)
	if inserted.Error != nil {
		return 0, fmt.Errorf("copying %s: %w", name, inserted.Error)
	}
	return inserted.RowsAffected, nil
}
