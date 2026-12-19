package auditlog

import (
	"errors"
	"fmt"
	"os"

	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/discord"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
	"github.com/patrickmn/go-cache"
)

type UserEvent struct {
	db            *database.Resolver
	cache         *cache.Cache
	notifications chan struct{}
}

func NewUserEvent(
	db *database.Resolver,
	cache *cache.Cache,
) *UserEvent {
	return &UserEvent{
		cache:         cache,
		db:            db,
		notifications: make(chan struct{}, 8),
	}
}

const (
	EventServerLock          = "SERVER_LOCK"
	EventServerUpdateRelease = "SERVER_UPDATE_RELEASE"
	EventServerStart         = "SERVER_START"
	EventServerStop          = "SERVER_STOP"
	EventServerRestart       = "SERVER_RESTART"
	EventServerCancelRestart = "SERVER_CANCEL_RESTART"
	EventServerHotReload     = "SERVER_HOT_RELOAD"
	EventServerUpdateConfig  = "SERVER_UPDATE_CONFIG"
)

func (e *UserEvent) LogUserEvent(c echo.Context, eventName string, description string) {
	_, _ = e.logUserEvent(c, eventName, description, false, nil)
}

// LogBoundEvent keeps the audit record and webhooks tied to the write even
// when the user switches active connections before the transaction commits.
func (e *UserEvent) LogBoundEvent(c echo.Context, conn models.UserServerDatabaseConnection, eventName, description string) {
	_, _ = e.logUserEvent(c, eventName, description, false, &conn)
}

// LogEditorEvent persists an auditable editor mutation and returns the new
// audit-log identifier. Unlike the legacy best-effort logger, local/default
// development connections are recorded with connection ID 0 so sensitive
// editor operations never succeed without a trace.
func (e *UserEvent) LogEditorEvent(c echo.Context, eventName string, description string) (uint, error) {
	return e.logUserEvent(c, eventName, description, true, request.BoundConnection(c))
}

// BeginEditorAction requires a durable attempt before a time-sensitive
// operation. Only the completed outcome is sent to optional webhooks.
func (e *UserEvent) BeginEditorAction(c echo.Context, name, description string) (uint, error) {
	conn := request.BoundConnection(c)
	if conn == nil {
		return 0, errors.New("missing editor connection")
	}
	return e.persist(request.GetUser(c).ID, conn.ServerDatabaseConnectionId, name, description)
}

func (e *UserEvent) FinishEditorAction(c echo.Context, id uint, description string) error {
	conn := request.BoundConnection(c)
	db := e.db.GetSpireDb()
	if conn == nil || db == nil || id == 0 {
		return errors.New("missing editor action audit context")
	}
	user := request.GetUser(c)
	result := db.Model(&models.UserEventLog{}).
		Where("id = ? AND user_id = ? AND server_database_connection_id = ?", id, user.ID, conn.ServerDatabaseConnectionId).
		Update("data", description)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return errors.New("editor action audit record was not updated")
	}
	if conn.ServerDatabaseConnectionId == 0 {
		return nil
	}
	// Copy just the message and destinations. A pooled Echo context must
	// never escape the request, and slow hooks must not delay the response.
	if send := webhookDelivery(conn.ServerDatabaseConnection, user.UserName, description); send != nil {
		select {
		case e.notifications <- struct{}{}:
			go func() {
				defer func() { <-e.notifications }()
				send()
			}()
		default:
			c.Logger().Warnf("Audit webhooks busy, skipped notification for event %d", id)
		}
	}
	return nil
}

// ActiveConnectionID returns the authenticated user's active Spire database
// connection ID. Local/default development sessions use zero.
func (e *UserEvent) ActiveConnectionID(c echo.Context) uint {
	if conn := request.BoundConnection(c); conn != nil {
		return conn.ServerDatabaseConnectionId
	}
	user := request.GetUser(c)
	connectionIdKey := fmt.Sprintf("active-connection-%v", user.ID)
	cachedConn, found := e.cache.Get(connectionIdKey)
	if !found {
		return 0
	}
	connectionID, ok := cachedConn.(uint)
	if !ok {
		return 0
	}
	return connectionID
}

func (e *UserEvent) logUserEvent(
	c echo.Context,
	eventName string,
	description string,
	requirePersisted bool,
	bound *models.UserServerDatabaseConnection,
) (uint, error) {
	user := request.GetUser(c)
	var connectionID uint
	if bound != nil {
		connectionID = bound.ServerDatabaseConnectionId
	} else {
		connectionID = e.ActiveConnectionID(c)
	}
	if connectionID == 0 && !requirePersisted {
		return 0, nil
	}

	id, err := e.persist(user.ID, connectionID, eventName, description)
	if err != nil {
		if requirePersisted {
			return 0, err
		}
		return 0, nil
	}

	if connectionID > 0 {
		var conn models.UserServerDatabaseConnection
		if bound != nil {
			conn = *bound
		} else {
			conn = e.db.GetUserConnection(user)
		}
		if send := webhookDelivery(conn.ServerDatabaseConnection, user.UserName, description); send != nil {
			send()
		}
	}
	return id, nil
}

func (e *UserEvent) persist(userID, connectionID uint, name, description string) (uint, error) {
	db := e.db.GetSpireDb()
	if db == nil {
		return 0, errors.New("Spire audit database is unavailable")
	}
	event := models.UserEventLog{
		UserId: userID, ServerDatabaseConnectionId: connectionID, EventName: name, Data: description,
	}
	if err := db.Create(&event).Error; err != nil {
		return 0, err
	}
	return event.ID, nil
}

func webhookDelivery(conn models.ServerDatabaseConnection, user, description string) func() {
	webhook, monitor := conn.DiscordWebhookUrl, ""
	if conn.ID > 0 {
		monitor = os.Getenv("DISCORD_MONITOR_URL")
	}
	if webhook == "" && monitor == "" {
		return nil
	}
	msg := fmt.Sprintf("[**Spire Audit Log**] [**%v**] [**%v**] %v", conn.Name, user, description)
	return func() {
		for _, url := range []string{webhook, monitor} {
			if url != "" {
				_ = discord.SendDiscordWebhook(url, msg)
			}
		}
	}
}
