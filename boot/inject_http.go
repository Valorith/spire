package boot

import (
	"github.com/EQEmuTools/spire/internal/analytics"
	"github.com/EQEmuTools/spire/internal/app"
	"github.com/EQEmuTools/spire/internal/assets"
	"github.com/EQEmuTools/spire/internal/auth"
	"github.com/EQEmuTools/spire/internal/backup"
	"github.com/EQEmuTools/spire/internal/clientfiles"
	"github.com/EQEmuTools/spire/internal/env"
	"github.com/EQEmuTools/spire/internal/eqemuanalytics"
	"github.com/EQEmuTools/spire/internal/eqemuchangelog"
	"github.com/EQEmuTools/spire/internal/eqemuserver"
	"github.com/EQEmuTools/spire/internal/eqemuserverconfig"
	apphttp "github.com/EQEmuTools/spire/internal/http"
	"github.com/EQEmuTools/spire/internal/http/controllers"
	appmiddleware "github.com/EQEmuTools/spire/internal/http/middleware"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/http/routes"
	"github.com/EQEmuTools/spire/internal/http/staticmaps"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/permissions"
	"github.com/EQEmuTools/spire/internal/query"
	"github.com/EQEmuTools/spire/internal/questapi"
	"github.com/EQEmuTools/spire/internal/spire"
	"github.com/EQEmuTools/spire/internal/spirechangelog"
	"github.com/EQEmuTools/spire/internal/system"
	"github.com/EQEmuTools/spire/internal/user"
	"github.com/EQEmuTools/spire/internal/websocket"
	"github.com/google/wire"
	"github.com/labstack/echo/v4"
	"github.com/labstack/echo/v4/middleware"
	"net/http"
	"time"
)

var httpSet = wire.NewSet(
	apphttp.NewServer,
	user.NewContextMiddleware,
	appmiddleware.NewRequestLogMiddleware,
	appmiddleware.NewReadOnlyMiddleware,
	appmiddleware.NewPermissionsMiddleware,
	appmiddleware.NewLocalUserAuthMiddleware,
	analytics.NewController,
	controllers.NewHelloWorldController,
	controllers.NewConnectionsController,
	controllers.NewTaskClassRestrictionsController,
	controllers.NewZoneEditorController,
	controllers.NewFactionEditorController,
	controllers.NewContentFlagEditorController,
	controllers.NewAlternateCurrencyEditorController,
	controllers.NewAchievementEditorController,
	controllers.NewMailParcelsEditorController,
	controllers.NewMercenaryEditorController,
	controllers.NewPlayerOperationsController,
	controllers.NewPlayerSupportController,
	controllers.NewInventoryKeyringController,
	controllers.NewDataBucketEditorController,
	controllers.NewQGlobalEditorController,
	controllers.NewChatAdministrationController,
	user.NewMeController,
	auth.NewController,
	questapi.NewController,
	app.NewController,
	query.NewController,
	eqemuanalytics.NewController,
	eqemuanalytics.NewAuthedController,
	eqemuchangelog.NewController,
	spirechangelog.NewController,
	clientfiles.NewController,
	assets.NewController,
	permissions.NewController,
	permissions.NewCurrentUserController,
	user.NewController,
	spire.NewSettingController,
	staticmaps.NewStaticMapController,
	eqemuserver.NewController,
	eqemuserver.NewPublicController,
	eqemuserverconfig.NewController,
	websocket.NewController,
	backup.NewController,
	system.NewController,
	models.NewController,
	provideControllers,
	NewRouter,
)

type appControllerGroups struct {
	authControllers            []routes.Controller
	helloWorldControllers      []routes.Controller
	v1controllersNoPermissions []routes.Controller
	v1controllers              []routes.Controller
	v1controllersNoAuth        []routes.Controller
	v1Analytics                []routes.Controller
}

func NewRouter(
	cg *appControllerGroups,
	crudc *crudControllers,
	userContextMiddleware *user.ContextMiddleware,
	readOnlyModeMiddleware *appmiddleware.ReadOnlyMiddleware,
	permissionsMiddleware *appmiddleware.PermissionsMiddleware,
	logMiddleware *appmiddleware.RequestLogMiddleware,
	localUserAuthMiddleware *appmiddleware.LocalUserAuthMiddleware,
	assets *assets.SpireAssets,
) *routes.Router {
	return routes.NewHttpRouter(

		// pre middleware
		[]echo.MiddlewareFunc{
			middleware.RemoveTrailingSlash(),
		},

		// post middleware
		[]echo.MiddlewareFunc{
			logMiddleware.Handle(),
			//middleware.Logger(), // json logger
			middleware.Recover(),
			middleware.CORSWithConfig(
				middleware.CORSConfig{
					AllowOrigins: []string{"*"},
					AllowMethods: []string{
						http.MethodGet,
						http.MethodHead,
						http.MethodPut,
						http.MethodPatch,
						http.MethodPost,
						http.MethodDelete,
						http.MethodOptions,
					},
				},
			),
			assets.ServeStatic(),
		},

		// controller groups
		[]*routes.ControllerGroup{
			routes.NewControllerGroup(
				"/auth/",
				cg.authControllers,
				[]echo.MiddlewareFunc{}...,
			),
			// non-crud v1 routes that don't need
			// to go through permissions middleware
			routes.NewControllerGroup(
				"/api/v1/",
				cg.v1controllersNoPermissions,
				userContextMiddleware.HandleHeader(),
				userContextMiddleware.HandleQuerystring(),
				localUserAuthMiddleware.Handle(),
				readOnlyModeMiddleware.Handle(),
				v1RateLimit(),
			),
			// non-crud v1 routes subject to permissions
			routes.NewControllerGroup(
				"/api/v1/",
				cg.v1controllers,
				userContextMiddleware.HandleHeader(),
				userContextMiddleware.HandleQuerystring(),
				localUserAuthMiddleware.Handle(),
				readOnlyModeMiddleware.Handle(),
				permissionsMiddleware.Handle(),
				v1RateLimit(),
			),
			// v1 controllers that require no auth
			routes.NewControllerGroup(
				"/api/v1/",
				cg.v1controllersNoAuth,
				v1RateLimit(),
				middleware.GzipWithConfig(middleware.GzipConfig{Level: 1}),
			),
			// v1 analytics
			routes.NewControllerGroup(
				"/api/v1/",
				cg.v1Analytics,
				middleware.GzipWithConfig(middleware.GzipConfig{Level: 1}),
			),
			// v1 crud code generated routes
			routes.NewControllerGroup(
				"/api/v1/",
				crudc.routes,
				userContextMiddleware.HandleHeader(),
				readOnlyModeMiddleware.Handle(),
				localUserAuthMiddleware.Handle(),
				permissionsMiddleware.Handle(),
				v1RateLimit(),
				middleware.GzipWithConfig(middleware.GzipConfig{Level: 1}),
			),
		},
	)
}

// controllers provider
func provideControllers(
	hello *controllers.HelloWorldController,
	auth *auth.Controller,
	me *user.MeController,
	analytics *analytics.Controller,
	connections *controllers.ConnectionsController,
	taskClassRestrictions *controllers.TaskClassRestrictionsController,
	zoneEditor *controllers.ZoneEditorController,
	factionEditor *controllers.FactionEditorController,
	contentFlagEditor *controllers.ContentFlagEditorController,
	alternateCurrencyEditor *controllers.AlternateCurrencyEditorController,
	achievementEditor *controllers.AchievementEditorController,
	mailParcelsEditor *controllers.MailParcelsEditorController,
	mercenaryEditor *controllers.MercenaryEditorController,
	playerOperations *controllers.PlayerOperationsController,
	playerSupport *controllers.PlayerSupportController,
	inventoryKeyring *controllers.InventoryKeyringController,
	dataBucketEditor *controllers.DataBucketEditorController,
	qGlobalEditor *controllers.QGlobalEditorController,
	chatAdministration *controllers.ChatAdministrationController,
	quest *questapi.Controller,
	app *app.Controller,
	query *query.Controller,
	clientFilesController *clientfiles.Controller,
	staticMaps *staticmaps.StaticMapController,
	analyticsController *eqemuanalytics.Controller,
	authedAnalyticsController *eqemuanalytics.AuthedController,
	changelogController *eqemuchangelog.Controller,
	spireChangelogController *spirechangelog.Controller,
	assetsController *assets.Controller,
	permissionsController *permissions.Controller,
	currentPermissionsController *permissions.CurrentUserController,
	usersController *user.Controller,
	settingsController *spire.SettingsController,
	eqemuserverController *eqemuserver.Controller,
	eqemuserverPublicController *eqemuserver.PublicController,
	serverconfigController *eqemuserverconfig.Controller,
	backupController *backup.Controller,
	websocketController *websocket.Controller,
	systemController *system.Controller,
	modelController *models.Controller,
) *appControllerGroups {
	return &appControllerGroups{
		authControllers: []routes.Controller{
			auth,
		},
		v1controllersNoPermissions: []routes.Controller{
			currentPermissionsController,
			me,
			analytics,
			connections,
			hello,
			query,
		},
		v1controllers: []routes.Controller{
			settingsController,
			clientFilesController,
			permissionsController,
			usersController,
			taskClassRestrictions,
			zoneEditor,
			factionEditor,
			contentFlagEditor,
			alternateCurrencyEditor,
			achievementEditor,
			mailParcelsEditor,
			mercenaryEditor,
			playerOperations,
			playerSupport,
			inventoryKeyring,
			dataBucketEditor,
			qGlobalEditor,
			chatAdministration,
			eqemuserverController,
			serverconfigController,
			backupController,
			websocketController,
			systemController,
			authedAnalyticsController,
		},
		v1controllersNoAuth: []routes.Controller{
			quest,
			app,
			staticMaps,
			assetsController,
			changelogController,
			spireChangelogController,
			eqemuserverPublicController,
			modelController,
		},
		v1Analytics: []routes.Controller{
			analyticsController,
		},
	}
}

func v1RateLimit() echo.MiddlewareFunc {
	return appmiddleware.RateLimiterWithConfig(
		appmiddleware.RateLimiterConfig{
			Skipper: func(c echo.Context) bool {

				// The Game Editor reads thousands of client files through a local
				// Spire while a zone opens. The limit protects shared hosts.
				if env.IsAppEnvLocal() && request.DirectLoopback(c.Request()) {
					return true
				}

				// if there is a valid user - skip the middleware
				user, ok := c.Get("user").(models.User)
				if ok {
					if user.ID > 0 {
						return true
					}
				}

				return false
			},
			LimitConfig: appmiddleware.LimiterConfig{
				Max:      5000,
				Duration: time.Minute * 1,
				Strategy: "ip",
				Key:      "",
			},
			Prefix:                       "LIMIT",
			Client:                       nil,
			SkipRateLimiterInternalError: false,
			OnRateLimit:                  nil,
		},
	)
}
