package auth

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"html"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/http/routes"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/user"
	"github.com/danilopolani/gocialite"
	"github.com/danilopolani/gocialite/structs"
	"github.com/golang-jwt/jwt/v5"
	"github.com/labstack/echo/v4"
	gocache "github.com/patrickmn/go-cache"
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
	return finishGithubPopup(c, newToken)
}

// Login.vue (including older, cached versions) waits for the popup to close
// and reads the key used by UserContext. Complete the login on the callback
// origin without loading another app bundle or putting the session in a URL.
const githubPopupScript = `history.replaceState(null, "", location.pathname);
localStorage.setItem("spire-web-access-token-" + location.host, document.currentScript.dataset.token);
document.currentScript.remove();
window.close();`

func sameGithubOrigin(frontend, callback string) bool {
	ui, err := url.Parse(frontend)
	if err != nil || ui.Hostname() == "" || (ui.Scheme != "http" && ui.Scheme != "https") {
		return false
	}
	api, err := url.Parse(callback)
	if err != nil || ui.Scheme != api.Scheme || !strings.EqualFold(ui.Hostname(), api.Hostname()) {
		return false
	}
	port := func(u *url.URL) string {
		if u.Port() != "" {
			return u.Port()
		}
		if u.Scheme == "https" {
			return "443"
		}
		return "80"
	}
	return port(ui) == port(api)
}

func finishGithubPopup(c echo.Context, token string) error {
	headers := c.Response().Header()
	headers.Set("Cache-Control", "no-store")
	headers.Set("Referrer-Policy", "no-referrer")
	base := strings.TrimRight(os.Getenv("VUE_APP_FRONTEND_BASE_URL"), "/")
	if base != "" && !sameGithubOrigin(base, os.Getenv("GITHUB_REDIRECT_CALLBACK")) {
		// A separate development UI must set storage on its own origin.
		return c.Redirect(http.StatusFound, base+"/fe-auth-callback#jwt="+token)
	}
	digest := sha256.Sum256([]byte(githubPopupScript))
	headers.Set("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'sha256-"+base64.StdEncoding.EncodeToString(digest[:])+"'")
	return c.HTML(http.StatusOK, `<!doctype html><meta charset="utf-8"><title>Spire</title><script data-token="`+
		html.EscapeString(token)+`">`+githubPopupScript+`</script>`)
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
