package controllers

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var shareGrid = clause.Locking{Strength: "SHARE"}

func pathStorageError(c echo.Context, err error) error {
	c.Logger().Errorf("Sage waypoint revision storage failed: %v", err)
	return c.JSON(http.StatusInternalServerError, echo.Map{
		"code":  "path_revision_unavailable",
		"error": "Check access to spire_sage_path_revisions in the content database.",
	})
}

func checkPathRevision(tx *gorm.DB, zoneID, gridID int, expected string) error {
	revision, err := database.CurrentPathRevision(tx, zoneID, gridID)
	if err != nil {
		return err
	}
	if revision != expected {
		return operationalEditorConflict("The path changed. Reload the grid.")
	}
	return nil
}

// Fetch the token and the rows together. Pairing a stale point list with
// a newer revision from a second request would defeat the identity check.
func (z *ZoneEditorController) readPath(c echo.Context) error {
	id, idErr := strconv.Atoi(c.Param("id"))
	zoneID, zoneErr := strconv.Atoi(c.QueryParam("zoneid"))
	if c.Param("resource") != "grid_entry" || idErr != nil || zoneErr != nil || id <= 0 || zoneID <= 0 {
		return c.JSON(http.StatusBadRequest, echo.Map{"error": "Invalid grid or zone"})
	}
	db, _, problem := z.authorizedDatabase(c, false, []string{"grid", "grid_entry"})
	if problem != nil {
		return c.JSON(problem.Code, echo.Map{"error": problem.Message})
	}
	var grid models.Grid
	// The editor distinguishes an empty grid ([]) from a failed read (null).
	points := []models.GridEntry{}
	var revision string
	err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(shareGrid).Where("id=? AND zoneid=?", id, zoneID).Take(&grid).Error; err != nil {
			return err
		}
		if err := tx.Clauses(shareGrid).Where("gridid=? AND zoneid=?", id, zoneID).Order("number").Find(&points).Error; err != nil {
			return err
		}
		var err error
		revision, err = database.CurrentPathRevision(tx, zoneID, id)
		return err
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return c.JSON(http.StatusNotFound, echo.Map{"code": "grid_not_found", "error": "Grid no longer exists"})
	}
	if errors.Is(err, database.ErrPathRevisionStorage) {
		return pathStorageError(c, err)
	}
	if err != nil {
		c.Logger().Errorf("Sage grid read failed: %v", err)
		return c.JSON(http.StatusInternalServerError, echo.Map{"error": "Could not load grid"})
	}
	c.Response().Header().Set(echo.HeaderCacheControl, "no-store")
	return c.JSON(http.StatusOK, echo.Map{"grid": grid, "points": points, "revision": revision})
}
