package controllers

import (
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"

	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
)

// A mixed selection is one edit. Restrict the batch route to placement
// fields. Structural changes (including path links) have separate operations.
var layoutFields = map[string]string{
	"spawn_2":      "x y z heading respawntime variance",
	"npc_type":     "size",
	"door":         "pos_x pos_y pos_z heading size incline close_timer_ms disable_timer opentype triggerdoor triggertype dest_zone dest_instance dest_x dest_y dest_z dest_heading",
	"object":       "xpos ypos zpos heading size size_percentage incline",
	"ground_spawn": "min_x max_x min_y max_y max_z heading respawn_timer max_allowed",
	"trap":         "x y z radius maxzdiff chance",
	"zone_point":   "x y z heading width height",
}

type layoutRow struct {
	Resource string `json:"resource"`
	ID       int    `json:"id"`
	rowEdit
}

func parseSceneLayout(c echo.Context) (zoneEdit, error) {
	var in struct {
		Rows []layoutRow `json:"rows"`
	}
	if c.Bind(&in) != nil || len(in.Rows) == 0 || len(in.Rows) > 128 {
		return zoneEdit{}, errors.New("Expected between 1 and 128 layout changes")
	}
	resources := map[string]bool{}
	order := make([]int, len(in.Rows))
	parts := make([]zoneEdit, len(in.Rows))
	for i, row := range in.Rows {
		fields, ok := layoutFields[row.Resource]
		if !ok || row.ID <= 0 {
			return zoneEdit{}, errors.New("Invalid layout record")
		}
		for field := range row.Changes {
			if !slices.Contains(strings.Fields(fields), field) {
				return zoneEdit{}, fmt.Errorf("Invalid layout field %q", field)
			}
		}
		edit, err := prepareRowEdit(row.Resource, row.ID, row.rowEdit, false)
		if err != nil {
			return zoneEdit{}, err
		}
		parts[i], order[i] = edit, i
		resources[row.Resource] = true
	}
	// Acquire locks in a consistent order. Preserve the user's order in
	// the response so refreshed rows match their previews, including undo.
	sort.Slice(order, func(i, j int) bool {
		a, b := in.Rows[order[i]], in.Rows[order[j]]
		if a.Resource != b.Resource {
			return a.Resource < b.Resource
		}
		return a.ID < b.ID
	})
	var summary []string
	for i, idx := range order {
		row := in.Rows[idx]
		if i > 0 {
			prev := in.Rows[order[i-1]]
			if row.Resource == prev.Resource && row.ID == prev.ID {
				return zoneEdit{}, errors.New("Repeated layout record")
			}
		}
		summary = append(summary, fmt.Sprintf("%s #%d", row.Resource, row.ID))
	}
	edit := zoneEdit{readOnly: []string{"zone"}, description: "Layout " + strings.Join(summary, ", ")}
	for resource := range resources {
		edit.resources = append(edit.resources, resource)
	}
	sort.Strings(edit.resources)
	edit.apply = func(tx *gorm.DB) (any, error) {
		result := make([]any, len(parts))
		for _, i := range order {
			var err error
			result[i], err = parts[i].apply(tx)
			if err != nil {
				return nil, err
			}
		}
		return result, nil
	}
	return edit, nil
}
