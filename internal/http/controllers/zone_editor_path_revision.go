package controllers

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"

	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// All readers and writers lock the content grid before consulting Spire's
// revision. This also serializes separate Spire processes sharing the DB.
type pathRevisions struct {
	store      *gorm.DB
	connection uint
}

func (z *ZoneEditorController) pathRevisions(db, tx *gorm.DB, connection uint) pathRevisions {
	store := z.db.GetSpireDb()
	if store != nil {
		if store.ConnPool == db.ConnPool {
			// Local mode can share a single connection pool. Use the content
			// transaction so a rollback restores the revision as well.
			store = tx
		} else {
			store = store.WithContext(tx.Statement.Context)
		}
	}
	return pathRevisions{store, connection}
}

var shareGrid = clause.Locking{Strength: "SHARE"}

func (r pathRevisions) current(zoneID, gridID int) (string, error) {
	if r.store == nil {
		return "", errors.New("Spire path revision store unavailable")
	}
	var row database.SagePathRevision
	result := r.store.Clauses(shareGrid).Where("connection_id=? AND zone_id=? AND grid_id=?", r.connection, zoneID, gridID).Limit(1).Find(&row)
	if result.Error != nil {
		return "", result.Error
	}
	if result.RowsAffected == 0 {
		// An existing EQEmu grid may never have been edited through Sage.
		// Reading it should not require a write.
		return fmt.Sprintf("initial-%d-%d-%d", r.connection, zoneID, gridID), nil
	}
	return row.Revision, nil
}

func (r pathRevisions) check(zoneID, gridID int, expected string) error {
	revision, err := r.current(zoneID, gridID)
	if err != nil {
		return err
	}
	if revision != expected {
		return operationalEditorConflict("The path changed. Reload the grid.")
	}
	return nil
}

// Advance only after all structural operations succeed, before releasing
// the grid lock. For remote content an aborted commit may invalidate an
// extra snapshot. A failed revision write always aborts the content edit.
func (r pathRevisions) advance(zoneID, gridID int) (string, error) {
	if r.store == nil {
		return "", errors.New("Spire path revision store unavailable")
	}
	token, err := uuid.NewRandom()
	if err != nil {
		return "", err
	}
	row := database.SagePathRevision{ConnectionID: r.connection, ZoneID: zoneID, GridID: gridID, Revision: token.String()}
	err = r.store.Clauses(clause.OnConflict{DoUpdates: clause.AssignmentColumns([]string{"revision"})}).Create(&row).Error
	return row.Revision, err
}

// Fetch the token and the rows together. Pairing a stale point list with
// a newer revision from a second request would defeat the identity check.
func (z *ZoneEditorController) readPath(c echo.Context) error {
	id, idErr := strconv.Atoi(c.Param("id"))
	zoneID, zoneErr := strconv.Atoi(c.QueryParam("zoneid"))
	if c.Param("resource") != "grid_entry" || idErr != nil || zoneErr != nil || id <= 0 || zoneID <= 0 {
		return c.JSON(http.StatusBadRequest, echo.Map{"error": "Invalid grid or zone"})
	}
	db, conn, problem := z.authorizedDatabase(c, false, []string{"grid", "grid_entry"})
	if problem != nil {
		return c.JSON(problem.Code, echo.Map{"error": problem.Message})
	}
	var grid models.Grid
	var points []models.GridEntry
	var revision string
	err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(shareGrid).Where("id=? AND zoneid=?", id, zoneID).Take(&grid).Error; err != nil {
			return err
		}
		if err := tx.Clauses(shareGrid).Where("gridid=? AND zoneid=?", id, zoneID).Order("number").Find(&points).Error; err != nil {
			return err
		}
		var err error
		revision, err = z.pathRevisions(db, tx, conn.ServerDatabaseConnectionId).current(zoneID, id)
		return err
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return c.JSON(http.StatusNotFound, echo.Map{"error": "Grid no longer exists"})
	}
	if err != nil {
		c.Logger().Errorf("Sage grid read failed: %v", err)
		return c.JSON(http.StatusInternalServerError, echo.Map{"error": "Could not load grid"})
	}
	c.Response().Header().Set(echo.HeaderCacheControl, "no-store")
	return c.JSON(http.StatusOK, echo.Map{"grid": grid, "points": points, "revision": revision})
}
