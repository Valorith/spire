package controllers

import (
	"net/http"
	"sync"
	"time"

	"github.com/EQEmuTools/spire/internal/auditlog"
	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/http/routes"
	"github.com/labstack/echo/v4"
	"github.com/labstack/echo/v4/middleware"
	"gorm.io/gorm"
)

const (
	achievementEditorGraphBodyLimit  = "2MiB"
	achievementEditorUpdateBodyLimit = "128KiB"
	achievementEditorDefaultLimit    = 40
	achievementEditorMaximumLimit    = 200
	achievementEditorMaximumPage     = 100000
	achievementEditorLookupLimit     = 100
)

// AchievementEditorController owns both the content-authoring API and the
// separately permissioned character-state administration API. Keeping them in
// one controller lets the two surfaces share the exact same schema diagnostics
// and metadata without ever joining the content and character databases.
type AchievementEditorController struct {
	db          *database.Resolver
	auditLog    *auditlog.UserEvent
	schemaMu    sync.Mutex
	schemaCache map[achievementEditorSchemaKey]achievementEditorSchemaCacheEntry
}

func NewAchievementEditorController(
	db *database.Resolver,
	auditLog *auditlog.UserEvent,
) *AchievementEditorController {
	return &AchievementEditorController{
		db: db, auditLog: auditLog,
		schemaCache: make(map[achievementEditorSchemaKey]achievementEditorSchemaCacheEntry),
	}
}

type achievementEditorSchemaKey struct {
	db   *gorm.DB
	area string
}

type achievementEditorSchemaCacheEntry struct {
	diagnostics achievementEditorSchemaArea
	expiresAt   time.Time
}

func (a *AchievementEditorController) Routes() []*routes.Route {
	read := []echo.MiddlewareFunc{a.bindConnection}
	graphLimit := []echo.MiddlewareFunc{middleware.BodyLimit(achievementEditorGraphBodyLimit), a.bindConnection}
	updateLimit := []echo.MiddlewareFunc{middleware.BodyLimit(achievementEditorUpdateBodyLimit), a.bindConnection}
	return []*routes.Route{
		// Definition, category, and authoring support.
		routes.RegisterRoute(http.MethodGet, "achievement-editor/metadata", a.metadata, nil),
		routes.RegisterRoute(http.MethodGet, "achievement-editor/schema", a.definitionSchema, read),
		routes.RegisterRoute(http.MethodGet, "achievement-editor/definitions", a.listDefinitions, read),
		routes.RegisterRoute(http.MethodGet, "achievement-editor/definition/:id", a.getDefinition, read),
		routes.RegisterRoute(http.MethodPut, "achievement-editor/definition", a.createDefinition, graphLimit),
		routes.RegisterRoute(http.MethodPatch, "achievement-editor/definition/:id", a.updateDefinition, graphLimit),
		routes.RegisterRoute(http.MethodPut, "achievement-editor/definition/:id/clone", a.cloneDefinition, updateLimit),
		routes.RegisterRoute(http.MethodDelete, "achievement-editor/definition/:id", a.deleteDefinition, updateLimit),
		routes.RegisterRoute(http.MethodGet, "achievement-editor/categories", a.listCategories, read),
		routes.RegisterRoute(http.MethodGet, "achievement-editor/category/:id", a.getCategory, read),
		routes.RegisterRoute(http.MethodPut, "achievement-editor/category", a.createCategory, updateLimit),
		routes.RegisterRoute(http.MethodPatch, "achievement-editor/category/:id", a.updateCategory, updateLimit),
		routes.RegisterRoute(http.MethodDelete, "achievement-editor/category/:id", a.deleteCategory, updateLimit),
		routes.RegisterRoute(http.MethodGet, "achievement-editor/lookups/:kind", a.lookup, read),
		routes.RegisterRoute(http.MethodGet, "achievement-editor/audit", a.definitionAudit, read),

		// Character state is a separate permission resource because these actions
		// can change durable player progress and reward retry state.
		routes.RegisterRoute(http.MethodGet, "character-achievement-editor/metadata", a.metadata, nil),
		routes.RegisterRoute(http.MethodGet, "character-achievement-editor/schema", a.characterSchema, read),
		routes.RegisterRoute(http.MethodGet, "character-achievement-editor/characters", a.listAchievementCharacters, read),
		routes.RegisterRoute(http.MethodGet, "character-achievement-editor/character/:id", a.getCharacterAchievements, read),
		routes.RegisterRoute(http.MethodGet, "character-achievement-editor/character/:id/audit", a.characterAudit, read),
		routes.RegisterRoute(http.MethodPatch, "character-achievement-editor/character/:id/progress", a.setCharacterProgress, updateLimit),
		routes.RegisterRoute(http.MethodPatch, "character-achievement-editor/character/:id/complete", a.completeCharacterAchievement, updateLimit),
		routes.RegisterRoute(http.MethodPatch, "character-achievement-editor/character/:id/reset", a.resetCharacterAchievement, updateLimit),
		routes.RegisterRoute(http.MethodPatch, "character-achievement-editor/character/:id/reward/retry", a.retryCharacterReward, updateLimit),
		routes.RegisterRoute(http.MethodPatch, "character-achievement-editor/character/:id/selection/retry", a.retryCharacterSelection, updateLimit),
		routes.RegisterRoute(http.MethodPatch, "character-achievement-editor/character/:id/update/retry", a.retryCharacterUpdate, updateLimit),
		routes.RegisterRoute(http.MethodDelete, "character-achievement-editor/character/:id/update", a.discardCharacterUpdate, updateLimit),
	}
}
