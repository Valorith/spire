package controllers

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/EQEmuTools/spire/internal/auditlog"
	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/env"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/http/routes"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/permissions"
	"github.com/go-sql-driver/mysql"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type ZoneEditorController struct {
	db          *database.Resolver
	permissions *permissions.Service
	audit       *auditlog.UserEvent
	removed     spawnArchive
}

func NewZoneEditorController(db *database.Resolver, permissions *permissions.Service, audit *auditlog.UserEvent) *ZoneEditorController {
	return &ZoneEditorController{db: db, permissions: permissions, audit: audit}
}

func (z *ZoneEditorController) Routes() []*routes.Route {
	return []*routes.Route{
		routes.RegisterRoute(http.MethodPost, "zone-editor/duplicate", z.duplicate, nil),
		routes.RegisterRoute(http.MethodGet, "sage-edit/:resource/:id", z.readSceneRecord, nil),
		routes.RegisterRoute(http.MethodPatch, "sage-edit/:resource/:id", z.mutate, nil),
		routes.RegisterRoute(http.MethodDelete, "sage-edit/:resource/:id", z.mutate, nil),
		routes.RegisterRoute(http.MethodPost, "sage-edit/:resource", z.mutate, nil),
	}
}

// Use a single connection snapshot for the route, every table, the transaction
// and the audit event. An active-connection change must never redirect a write.
func (z *ZoneEditorController) authorizedDatabase(c echo.Context, duplicate bool, readOnly []string, resources ...string) (*gorm.DB, models.UserServerDatabaseConnection, *echo.HTTPError) {
	user := request.GetUser(c)
	var conn models.UserServerDatabaseConnection
	if user.ID > 0 {
		conn = z.db.GetUserConnection(user)
	}
	id := conn.ServerDatabaseConnectionId
	if authorized, ok := request.AuthorizedConnectionID(c); ok && authorized != id {
		return nil, conn, echo.NewHTTPError(http.StatusConflict, "Server connection changed. Reload the zone.")
	}
	if id == 0 && env.IsAppEnvProduction() {
		return nil, conn, echo.NewHTTPError(http.StatusForbidden, "Select a server connection before editing zones")
	}
	if id > 0 {
		if duplicate && !z.permissions.CanAccessRoute(c, user, id, "/api/v1/zone-editor/duplicate", true) {
			return nil, conn, echo.NewHTTPError(http.StatusForbidden, "Zone duplication access required")
		}
		for _, resource := range readOnly {
			if !z.permissions.CanAccessRoute(c, user, id, "/api/v1/"+resource, false) {
				return nil, conn, echo.NewHTTPError(http.StatusForbidden, "Read access required for "+resource)
			}
		}
		for _, resource := range resources {
			path := "/api/v1/" + resource
			if !z.permissions.CanAccessRoute(c, user, id, path, false) || !z.permissions.CanAccessRoute(c, user, id, path, true) {
				return nil, conn, echo.NewHTTPError(http.StatusForbidden, "Read and write access required for "+resource)
			}
		}
	}
	db := z.db.BoundDatabase(models.Zone{}, user, conn)
	if db == nil {
		return nil, conn, echo.NewHTTPError(http.StatusServiceUnavailable, "Zone database unavailable")
	}
	return db.WithContext(c.Request().Context()), conn, nil
}

type zoneEdit struct {
	restoreToken   string
	resources      []string
	readOnly       []string
	apply          func(*gorm.DB) (any, error)
	structuralPath bool
	description    string
}

var lockRow = clause.Locking{Strength: "UPDATE"}

func editorTable(resource string) models.Modelable {
	switch resource {
	case "spawn_2":
		return &models.Spawn2{}
	case "spawngroup":
		return &models.Spawngroup{}
	case "spawnentry":
		return &models.Spawnentry{}
	case "npc_type":
		return &models.NpcType{}
	case "grid":
		return &models.Grid{}
	case "grid_entry":
		return &models.GridEntry{}
	case "object":
		return &models.Object{}
	case "trap":
		return &models.Trap{}
	case "ground_spawn":
		return &models.GroundSpawn{}
	case "zone_point":
		return &models.ZonePoint{}
	case "zone":
		return &models.Zone{}
	case "door":
		return &models.Door{}
	}
	return nil
}

func (z *ZoneEditorController) mutate(c echo.Context) error {
	edit, err := parseZoneEdit(c)
	if err != nil {
		return c.JSON(http.StatusBadRequest, echo.Map{"error": err.Error()})
	}
	db, conn, problem := z.authorizedDatabase(c, false, edit.readOnly, edit.resources...)
	if problem != nil {
		return c.JSON(problem.Code, echo.Map{"error": problem.Message})
	}
	owner := spawnOwner{request.GetUser(c).ID, conn.ServerDatabaseConnectionId}
	committed := false
	if edit.restoreToken != "" {
		row, ok := z.removed.take(owner, edit.restoreToken)
		if !ok {
			return c.JSON(http.StatusConflict, echo.Map{"error": "Spawn restore expired. Reload the zone."})
		}
		edit.description = fmt.Sprintf("Restored spawn #%d in %s", row.ID, row.Zone.String)
		edit.apply = restoreSpawn(row)
		defer func() { z.removed.release(edit.restoreToken, committed) }()
	}
	if edit.structuralPath {
		if err := database.PreparePathRevisions(db); err != nil {
			return pathStorageError(c, err)
		}
	}
	var result any
	apply := func(tx *gorm.DB) error {
		tables := make([]string, 0, len(edit.resources)+len(edit.readOnly))
		for _, resource := range append(edit.resources, edit.readOnly...) {
			model := transactionTable(resource)
			if model == nil || model.Connection() != (models.Zone{}).Connection() {
				return operationalEditorConflict("Unsupported editor table %s", resource)
			}
			tables = append(tables, model.TableName())
		}
		if edit.structuralPath {
			tables = append(tables, (database.SagePathRevision{}).TableName())
		}
		// Older installations can have MyISAM tables. Fail before writing to
		// one, since a row lock or a rollback would not protect the edit.
		var supported int
		if err := tx.Raw(`SELECT COUNT(*) FROM information_schema.tables t
            JOIN information_schema.engines e ON e.engine=t.engine
            WHERE t.table_schema=DATABASE() AND t.table_name IN ? AND e.transactions='YES'`, tables).Scan(&supported).Error; err != nil {
			return err
		}
		if supported != len(tables) {
			return operationalEditorConflict("Editing requires transactional tables: %s", strings.Join(tables, ", "))
		}
		var editErr error
		result, editErr = edit.apply(tx)
		return editErr
	}
	// Two different empty groups may occupy the same InnoDB index gap.
	// Retry only a confirmed deadlock rollback, with fresh locks and all
	// snapshot checks. A lost commit response must never replay the edit.
	for attempt := 1; ; attempt++ {
		err = db.Transaction(apply)
		var deadlock *mysql.MySQLError
		if !errors.As(err, &deadlock) || deadlock.Number != 1213 {
			break
		}
		if attempt >= 3 || c.Request().Context().Err() != nil {
			return c.JSON(http.StatusConflict, echo.Map{"error": "Another edit is in progress. Reload and retry."})
		}
	}
	if err != nil {
		var conflict operationalEditorConflictError
		var mysqlErr *mysql.MySQLError
		switch {
		case errors.Is(err, database.ErrPathRevisionStorage):
			return pathStorageError(c, err)
		case errors.Is(err, errInvalidInventoryEdit):
			return c.JSON(http.StatusBadRequest, echo.Map{"error": err.Error()})
		case errors.As(err, &conflict):
			return c.JSON(http.StatusConflict, echo.Map{"error": conflict.Error()})
		case errors.Is(err, gorm.ErrRecordNotFound):
			return c.JSON(http.StatusConflict, echo.Map{"error": "Record no longer exists"})
		case errors.As(err, &mysqlErr) && mysqlErr.Number == 1062:
			return c.JSON(http.StatusConflict, echo.Map{"error": "The record already exists"})
		default:
			c.Logger().Errorf("Sage edit failed: %v", err)
			return c.JSON(http.StatusInternalServerError, echo.Map{"error": "Could not save the zone edit"})
		}
	}
	committed = true
	if deleted, ok := result.(deletedSpawn); ok {
		result = echo.Map{"id": deleted.ID, "restore": z.removed.add(owner, models.Spawn2(deleted))}
	}
	if z.audit != nil {
		z.audit.LogBoundEvent(c, conn, "ZONE_EDIT", edit.description)
	}
	return c.JSON(http.StatusOK, result)
}

func parseZoneEdit(c echo.Context) (zoneEdit, error) {
	resource := c.Param("resource")
	if c.Request().Method == http.MethodPatch || c.Request().Method == http.MethodDelete {
		return parseRowEdit(c, resource)
	}
	switch resource {
	case "spawn_restore":
		var in struct {
			Token string `json:"token"`
		}
		if c.Bind(&in) != nil || in.Token == "" {
			return zoneEdit{}, errors.New("Missing spawn restore token")
		}
		return zoneEdit{resources: []string{"spawn_2"}, readOnly: []string{"zone", "spawngroup", "spawnentry", "npc_type", "grid"}, restoreToken: in.Token}, nil
	case "scene_layout":
		return parseSceneLayout(c)
	case "scene_copy":
		return parseSceneCopy(c)
	case "loot", "merchant":
		return parseInventoryEdit(c, resource)
	case "spawn_2", "spawn_template":
		return parseSpawnCreation(c)
	case "spawn_copy":
		return parseSpawnCopy(c)
	case "spawnentry":
		return parseEntryEdit(c)
	case "grid_entry":
		return parsePathEdit(c)
	case "zone_point":
		return parseZonePointCreation(c)
	}
	return zoneEdit{}, fmt.Errorf("Unsupported zone operation")
}
