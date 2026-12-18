package controllers

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"sort"
	"strconv"
	"strings"

	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
	"github.com/volatiletech/null/v8"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type rowEdit struct {
	Expected     map[string]json.RawMessage `json:"expected"`
	Changes      map[string]json.RawMessage `json:"changes"`
	ExpectedPath []models.GridEntry         `json:"expected_path"`
	Revision     string                     `json:"revision"`
}

// Decode each value using the generated model's own JSON type and database
// column. No user-supplied identifier is passed to GORM, and relationships,
// row IDs and composite keys cannot be updated by this route.
type editorColumn struct {
	name      string
	index     int
	valueType reflect.Type
}

func editorColumns(model models.Modelable) map[string]editorColumn {
	typ := reflect.TypeOf(model).Elem()
	result := make(map[string]editorColumn)
	for i := 0; i < typ.NumField(); i++ {
		field := typ.Field(i)
		name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
		column, _, _ := strings.Cut(field.Tag.Get("gorm"), ";")
		if name != "" && strings.HasPrefix(column, "Column:") {
			result[name] = editorColumn{strings.TrimPrefix(column, "Column:"), i, field.Type}
		}
	}
	return result
}

func (col editorColumn) decode(data json.RawMessage) (any, error) {
	v := reflect.New(col.valueType)
	if bytes.Equal(bytes.TrimSpace(data), []byte("null")) && col.valueType.Kind() != reflect.Struct {
		return nil, errors.New("Null value for a required field")
	}
	if err := json.Unmarshal(data, v.Interface()); err != nil {
		return nil, err
	}
	return v.Elem().Interface(), nil
}

func parseRowEdit(c echo.Context, resource string) (zoneEdit, error) {
	id, err := strconv.Atoi(c.Param("id"))
	model := editorTable(resource)
	var in rowEdit
	if err != nil || id <= 0 || model == nil || resource == "spawnentry" || c.Bind(&in) != nil {
		return zoneEdit{}, errors.New("Invalid editor request")
	}
	return prepareRowEdit(resource, id, in, c.Request().Method == http.MethodDelete)
}

func prepareRowEdit(resource string, id int, in rowEdit, remove bool) (zoneEdit, error) {
	columns := editorColumns(editorTable(resource))
	if remove {
		switch resource {
		case "spawn_2", "door", "object", "trap", "ground_spawn", "zone_point":
		default:
			return zoneEdit{}, errors.New("Unsupported editor deletion")
		}
		// Deletion consumes the entire row. Guard every persisted column,
		// including values that are hidden in the current editor.
		if len(in.Expected) != len(columns) || len(in.Changes) != 0 {
			return zoneEdit{}, errors.New("Deletion requires the complete original record")
		}
	} else if len(in.Changes) == 0 {
		return zoneEdit{}, errors.New("Missing changes")
	}
	expected := map[string]any{}
	for key, raw := range in.Expected {
		col, ok := columns[key]
		if !ok {
			return zoneEdit{}, fmt.Errorf("Unknown expected field %q", key)
		}
		value, err := col.decode(raw)
		if err != nil {
			return zoneEdit{}, fmt.Errorf("Invalid previous value for %s", key)
		}
		expected[key] = value
	}
	keyFields := map[string]any{"id": id}
	if resource == "grid" || resource == "grid_entry" {
		zoneID, ok := expected["zoneid"].(int)
		if !ok || zoneID <= 0 {
			return zoneEdit{}, errors.New("Missing grid zone")
		}
		keyFields["zoneid"] = zoneID
		if resource == "grid_entry" {
			number, ok := expected["number"].(int)
			if !ok || len(in.ExpectedPath) == 0 || in.Revision == "" {
				return zoneEdit{}, errors.New("Missing waypoint number, original path or revision")
			}
			keyFields = map[string]any{"zoneid": zoneID, "gridid": id, "number": number}
		}
	}
	changes := map[string]any{}
	var fields []string
	for key, raw := range in.Changes {
		col, ok := columns[key]
		_, protected := keyFields[key]
		if !ok || protected || in.Expected[key] == nil {
			return zoneEdit{}, fmt.Errorf("Invalid or unguarded change to %q", key)
		}
		value, err := col.decode(raw)
		if err != nil {
			return zoneEdit{}, fmt.Errorf("Invalid new value for %s", key)
		}
		changes[col.name] = value
		fields = append(fields, key)
	}
	var readOnly []string
	if resource == "grid_entry" {
		readOnly = []string{"grid"}
	}
	gridID, linking := changes["pathgrid"].(int)
	if linking {
		if gridID < 0 || resource != "spawn_2" || in.Changes["zone"] != nil {
			return zoneEdit{}, errors.New("Invalid grid link")
		}
		if gridID > 0 {
			readOnly = []string{"zone", "grid"}
		}
	}
	if resource == "zone_point" && changes["target_zone_id"] == uint(0) {
		return zoneEdit{}, errors.New("Missing destination zone")
	}
	checkNumber := resource == "zone_point" && (in.Changes["number"] != nil || in.Changes["version"] != nil || in.Changes["zone"] != nil)
	if checkNumber {
		readOnly = []string{"zone"}
	}
	sort.Strings(fields)
	model := editorTable(resource)
	description := fmt.Sprintf("Updated %s %v fields %s", model.TableName(), keyFields, strings.Join(fields, ", "))
	if remove {
		description = fmt.Sprintf("Deleted %s %v", model.TableName(), keyFields)
	}
	return zoneEdit{
		resources: []string{resource}, readOnly: readOnly, description: description,
		apply: func(tx *gorm.DB) (any, error) {
			model := editorTable(resource)
			query := func() *gorm.DB { return tx.Table(model.TableName()).Where(keyFields) }
			if resource == "grid_entry" {
				zoneID, number := keyFields["zoneid"].(int), keyFields["number"].(int)
				if err := tx.Clauses(lockRow).Where("id=? AND zoneid=?", id, zoneID).Take(&models.Grid{}).Error; err != nil {
					return nil, err
				}
				if err := checkPathRevision(tx, zoneID, id, in.Revision); err != nil {
					return nil, err
				}
				if _, err := lockPath(tx, id, zoneID, in.ExpectedPath, &number); err != nil {
					return nil, err
				}
			}
			var source null.String
			if checkNumber {
				// Discover the source without locking the point first. Check it
				// again once both the zone locks and the row lock are ours.
				var known bool
				source, known = expected["zone"].(null.String)
				if !known {
					var original models.ZonePoint
					if err := query().Select("zone").Take(&original).Error; err != nil {
						return nil, err
					}
					source = original.Zone
				}
				destination := source.String
				if target, moving := changes["zone"].(null.String); moving {
					destination = target.String
				}
				if err := lockPointZones(tx, source.String, destination); err != nil {
					return nil, err
				}
			}
			if err := query().Clauses(lockRow).Take(model).Error; err != nil {
				return nil, err
			}
			row := reflect.ValueOf(model).Elem()
			for key, want := range expected {
				if !reflect.DeepEqual(row.Field(columns[key].index).Interface(), want) {
					return nil, operationalEditorConflict("The value of %s changed. Reload the record.", key)
				}
			}
			if remove {
				deleted := query().Delete(model)
				if deleted.Error != nil {
					return nil, deleted.Error
				}
				if deleted.RowsAffected != 1 {
					return nil, operationalEditorConflict("Record no longer exists")
				}
				if spawn, ok := model.(*models.Spawn2); ok {
					return deletedSpawn(*spawn), nil
				}
				return echo.Map{"id": id}, nil
			}
			// The picker may have loaded a grid that was removed before the
			// link was saved. A matching ID in another zone is not that grid.
			if spawn, ok := model.(*models.Spawn2); ok && gridID > 0 {
				var found int
				if err := tx.Raw(`SELECT g.id FROM grid g JOIN zone z ON z.zoneidnumber=g.zoneid
					WHERE z.short_name=? AND g.id=? LIMIT 1 FOR UPDATE`, spawn.Zone.String, gridID).Scan(&found).Error; err != nil {
					return nil, err
				}
				if found != gridID {
					return nil, operationalEditorConflict("Grid no longer exists in this zone")
				}
			}
			if point, ok := model.(*models.ZonePoint); ok && checkNumber {
				if point.Zone != source {
					return nil, operationalEditorConflict("The source zone changed. Reload the record.")
				}
				proposed := *point
				for key := range in.Changes {
					col := columns[key]
					reflect.ValueOf(&proposed).Elem().Field(col.index).Set(reflect.ValueOf(changes[col.name]))
				}
				if err := checkPointNumber(tx, &proposed); err != nil {
					return nil, err
				}
			}
			if err := query().UpdateColumns(changes).Error; err != nil {
				return nil, err
			}
			// A zero affected-row count can mean the value was already set.
			// Return the row that actually exists, including DB rounding.
			saved := editorTable(resource)
			if err := query().Clauses(lockRow).Take(saved).Error; err != nil {
				return nil, err
			}
			return saved, nil
		},
	}, nil
}

// Creation and renumbering always lock the source zones before any points.
// Opposing moves between zones must acquire the same locks in the same order.
func lockPointZones(tx *gorm.DB, source, destination string) error {
	// Resolve names using the table's collation. Case variants may refer
	// to the same zone or to distinct zones. Lock by the actual primary
	// keys, then recheck each name to catch a concurrent rename or delete.
	type zoneKey struct {
		id   int
		name string
	}
	// Only an explicit move may repair an orphan. Creation and number
	// changes still require the point's proposed zone to exist.
	zones := []string{destination}
	if source != "" && source != destination {
		zones = append(zones, source)
	}
	keys := make([]zoneKey, 0, len(zones))
	for _, zone := range zones {
		key := zoneKey{name: zone}
		if err := tx.Raw("SELECT id FROM zone WHERE short_name=? ORDER BY id LIMIT 1", zone).Scan(&key.id).Error; err != nil {
			return err
		}
		if key.id != 0 {
			keys = append(keys, key)
		} else if zone == destination {
			return operationalEditorConflict("Zone no longer exists")
		}
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i].id < keys[j].id })
	for _, key := range keys {
		var locked int
		if err := tx.Raw("SELECT id FROM zone WHERE id=? AND short_name=? FOR UPDATE", key.id, key.name).Scan(&locked).Error; err != nil {
			return err
		}
		if locked != key.id {
			return operationalEditorConflict("Zone no longer exists")
		}
	}
	return nil
}

// All-version points overlap every instance version of their source zone.
func checkPointNumber(tx *gorm.DB, point *models.ZonePoint) error {
	var duplicate int
	if err := tx.Raw("SELECT id FROM zone_points WHERE zone=? AND number=? AND id<>? AND (version=? OR version=-1 OR ?=-1) LIMIT 1 FOR UPDATE",
		point.Zone.String, point.Number, point.ID, point.Version, point.Version).Scan(&duplicate).Error; err != nil {
		return err
	}
	if duplicate > 0 {
		return operationalEditorConflict("Zone point number is already in use")
	}
	return nil
}

func parseZonePointCreation(c echo.Context) (zoneEdit, error) {
	var draft models.ZonePoint
	if c.Bind(&draft) != nil || draft.ID != 0 || draft.Zone.String == "" || draft.TargetZoneId == 0 {
		return zoneEdit{}, errors.New("Invalid zone point")
	}
	return zoneEdit{resources: []string{"zone_point"}, readOnly: []string{"zone"}, description: fmt.Sprintf("Created zone point %s #%d", draft.Zone.String, draft.Number),
		apply: func(tx *gorm.DB) (any, error) {
			point := draft
			if err := lockPointZones(tx, "", point.Zone.String); err != nil {
				return nil, err
			}
			if err := checkPointNumber(tx, &point); err != nil {
				return nil, err
			}
			err := tx.Omit(clause.Associations).Create(&point).Error
			return point, err
		}}, nil
}
