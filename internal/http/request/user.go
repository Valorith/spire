package request

import (
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/labstack/echo/v4"
)

func GetUser(c echo.Context) models.User {
	user, ok := c.Get("user").(models.User)
	if !ok {
		return models.User{}
	}

	return user
}

const authorizedConnectionKey = "spire.authorizedConnectionID"

func SetAuthorizedConnectionID(c echo.Context, id uint) {
	c.Set(authorizedConnectionKey, id)
}

func AuthorizedConnectionID(c echo.Context) (uint, bool) {
	id, ok := c.Get(authorizedConnectionKey).(uint)
	return id, ok
}

const boundConnectionKey = "spire.boundConnection"

// BindConnection keeps the authorized connection with a multi-database
// request even if another tab changes the user's active connection.
func BindConnection(c echo.Context, conn models.UserServerDatabaseConnection) {
	c.Set(boundConnectionKey, &conn)
}

func BoundConnection(c echo.Context) *models.UserServerDatabaseConnection {
	conn, _ := c.Get(boundConnectionKey).(*models.UserServerDatabaseConnection)
	return conn
}
