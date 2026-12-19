package auth

import (
	"fmt"
	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/http/routes"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/user"
	"github.com/danilopolani/gocialite"
	"github.com/danilopolani/gocialite/structs"
	"github.com/golang-jwt/jwt/v5"
	"github.com/labstack/echo/v4"
	gocache "github.com/patrickmn/go-cache"
	"net/http"
	"os"
	"strings"
	"time"
)

type Controller struct {
	db     *database.Resolver
	gocial *gocialite.Dispatcher
	cache  *gocache.Cache
	user   *user.User
}

func NewController(
	db *database.Resolver,
	user *user.User,
	cache *gocache.Cache,
) *Controller {
	return &Controller{
		db:     db,
		cache:  cache,
		gocial: gocialite.NewDispatcher(),
		user:   user,
	}
}

func (a *Controller) Routes() []*routes.Route {
	return []*routes.Route{
		routes.RegisterRoute(http.MethodPost, "login", a.login, nil),
		routes.RegisterRoute(http.MethodGet, "github", a.githubRedirectHandler, nil),
		routes.RegisterRoute(http.MethodGet, "github/callback", a.githubCallbackHandler, nil),
	}
}

func createJwtToken(userId string) (string, error) {
	var err error
	atClaims := jwt.MapClaims{}
	atClaims["authorized"] = true
	atClaims["userId"] = userId

	atClaims["exp"] = time.Now().Add(time.Hour * 87600).Unix()
	at := jwt.NewWithClaims(jwt.SigningMethodHS256, atClaims)
	token, err := at.SignedString([]byte(os.Getenv("JWT_SECRET_KEY")))
	if err != nil {
		return "", err
	}
	return token, nil
}

func (a *Controller) githubRedirectHandler(c echo.Context) error {
	authURL, err := a.gocial.New().
		Driver("github").
		Scopes([]string{""}).
		Redirect(
			os.Getenv("GITHUB_CLIENT_ID"),
			os.Getenv("GITHUB_CLIENT_SECRET"),
			os.Getenv("GITHUB_REDIRECT_CALLBACK"),
		)

	if err != nil {
		return c.JSON(http.StatusInternalServerError, err.Error())
	}

	return c.Redirect(http.StatusFound, authURL) // Redirect with 302 HTTP code
}

type JwtTokenResponse struct {
	Id          int    `json:"id"`
	UserName    string `json:"name"`
	GithubToken string `json:"github_token"`
	Jwt         string `json:"jwt"`
}

func (a *Controller) githubCallbackHandler(c echo.Context) error {
	code := c.QueryParam("code")
	state := c.QueryParam("state")

	github, _, err := a.gocial.Handle(state, code)
	if err != nil {
		return c.JSON(http.StatusInternalServerError, err.Error())
	}

	return a.completeGithubLogin(c, github)
}

func (a *Controller) completeGithubLogin(c echo.Context, github *structs.User) error {
	if github == nil || strings.TrimSpace(github.Username) == "" {
		return echo.NewHTTPError(http.StatusUnauthorized, "Missing GitHub identity")
	}
	var u models.User
	if err := a.db.GetSpireDb().Where("user_name = ? and provider = ?", github.Username, user.LoginProviderGithub).
		Limit(1).Find(&u).Error; err != nil {
		return err
	}
	if u.ID == 0 {
		var err error
		u, err = a.user.CreateUser(models.User{
			UserName:  github.Username,
			FullName:  github.FullName,
			FirstName: github.FirstName,
			LastName:  github.LastName,
			Email:     github.Email,
			Avatar:    github.Avatar,
			Provider:  user.LoginProviderGithub,
		})
		if err != nil {
			return err
		}
	}

	if u.ID == 0 {
		return echo.NewHTTPError(http.StatusInternalServerError, "Unable to load the signed-in user")
	}
	newToken, err := createJwtToken(fmt.Sprint(u.ID))
	if err != nil {
		return err
	}
	a.cache.Delete(fmt.Sprintf("user-%v", u.ID))

	// Keep the session out of HTTP request lines, proxy logs and cached redirects.
	base := strings.TrimRight(os.Getenv("VUE_APP_FRONTEND_BASE_URL"), "/")
	c.Response().Header().Set("Cache-Control", "no-store")
	return c.Redirect(http.StatusFound, base+"/fe-auth-callback#jwt="+newToken)
}

type LoginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (a *Controller) login(c echo.Context) error {
	u := new(LoginRequest)
	if err := c.Bind(u); err != nil {
		return c.String(http.StatusBadRequest, "bad request")
	}

	passwordValid, err, user := a.user.CheckUserLogin(u.Username, u.Password)
	if err != nil {
		return c.JSON(http.StatusInternalServerError, echo.Map{"error": err.Error()})
	}

	if !passwordValid {
		return c.JSON(http.StatusInternalServerError, echo.Map{"error": "Password invalid"})
	}

	newToken, _ := createJwtToken(fmt.Sprintf("%v", user.ID))

	// clear users cache on logging in if exists
	userKey := fmt.Sprintf("user-%v", user.ID)
	a.cache.Delete(userKey)

	return c.JSON(
		http.StatusOK,
		echo.Map{
			"data": echo.Map{
				"message": "Login success",
				"token":   newToken,
			},
		},
	)
}
