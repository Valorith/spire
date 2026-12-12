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
