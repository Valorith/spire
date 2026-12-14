package controllers

import (
	"errors"
	"math"

	"github.com/EQEmuTools/spire/internal/models"
	"gorm.io/gorm"
)

// Source is the previous waypoint number. Omission means an inserted point.
// Keep retained records in place, including any custom columns on this server.
type drawWaypoint struct {
	Source *int              `json:"source"`
	Point  *models.GridEntry `json:"point"`
}

func (in pathEdit) validateDrawing() error {
	if len(in.Drawing) < 1 || len(in.Drawing) > 512 || len(in.Expected) > 512 {
		return errors.New("Draw between 1 and 512 waypoints")
	}
	cursor := 0
	for _, node := range in.Drawing {
		p := node.Point
		if p == nil || p.Pause < 0 || p.Pause > math.MaxInt32 || p.Heading < -1 || p.Heading > 512 ||
			p.Centerpoint < 0 || p.Centerpoint > 1 {
			return errors.New("Invalid waypoint values")
		}
		if node.Source == nil {
			continue
		}
		for cursor < len(in.Expected) && in.Expected[cursor].Number < *node.Source {
			cursor++
		}
		if cursor == len(in.Expected) || in.Expected[cursor].Number != *node.Source {
			return errors.New("Waypoint sources must follow the original path")
		}
		cursor++
	}
	return nil
}

func (in pathEdit) saveDrawing(tx *gorm.DB, saved []models.GridEntry) error {
	retained := make(map[int]bool)
	start := 1
	if len(saved) > 0 && saved[0].Number == 0 {
		start = 0
	}
	for _, node := range in.Drawing {
		if node.Source != nil {
			retained[*node.Source] = true
		}
	}
	scope := func(number int) *gorm.DB {
		return tx.Model(&models.GridEntry{}).Where("gridid=? AND zoneid=? AND number=?", in.GridID, in.ZoneID, number)
	}
	previous := make(map[int]models.GridEntry)
	for _, old := range saved {
		if retained[old.Number] {
			previous[old.Number] = old
			continue
		}
		if err := scope(old.Number).Delete(&models.GridEntry{}).Error; err != nil {
			return err
		}
	}
	structural := len(retained) != len(saved) || len(retained) != len(in.Drawing)
	// Move decreasing numbers from the start, increasing ones from the end.
	// The ordered source constraint guarantees each composite key is vacant.
	var later []drawWaypoint
	var added []models.GridEntry
	update := func(node drawWaypoint) error {
		p := node.Point
		if *p == previous[*node.Source] {
			return nil
		}
		return scope(*node.Source).UpdateColumns(map[string]any{
			"number": p.Number, "x": p.X, "y": p.Y, "z": p.Z, "heading": p.Heading, "pause": p.Pause, "centerpoint": p.Centerpoint,
		}).Error
	}
	for i, node := range in.Drawing {
		p := node.Point
		p.Gridid, p.Zoneid, p.Number = in.GridID, in.ZoneID, start+i
		if node.Source == nil {
			added = append(added, *p)
			continue
		}
		if !structural {
			p.Number = *node.Source
		}
		if p.Number > *node.Source {
			later = append(later, node)
			continue
		}
		if err := update(node); err != nil {
			return err
		}
	}
	for i := len(later) - 1; i >= 0; i-- {
		if err := update(later[i]); err != nil {
			return err
		}
	}
	if len(added) != 0 {
		return tx.Create(&added).Error
	}
	return nil
}
