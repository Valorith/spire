package auth

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/EQEmuTools/spire/internal/database"
	"github.com/EQEmuTools/spire/internal/http/request"
	"github.com/EQEmuTools/spire/internal/logger"
	"github.com/EQEmuTools/spire/internal/models"
	"github.com/EQEmuTools/spire/internal/user"
	"github.com/danilopolani/gocialite/structs"
	"github.com/golang-jwt/jwt/v5"
	"github.com/labstack/echo/v4"
	gocache "github.com/patrickmn/go-cache"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
)

// Exercise the handoff after the OAuth provider has returned a verified profile.
func TestHostedGithubSignIn(t *testing.T) {
	dsn := os.Getenv("SPIRE_LIVE_TEST_DSN")
	if dsn == "" {
		t.Skip("set SPIRE_LIVE_TEST_DSN to an isolated test database")
	}
	db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	pool.SetMaxOpenConns(1)
	if err := db.Exec(`CREATE TEMPORARY TABLE spire_users (
		id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, user_name VARCHAR(64), full_name TEXT,
		first_name TEXT, last_name TEXT, email TEXT, avatar TEXT, provider TEXT, password TEXT,
		is_admin BOOL DEFAULT FALSE, is_server_developer BOOL DEFAULT FALSE,
		created_at DATETIME, updated_at DATETIME, deleted DATETIME NULL
	) AUTO_INCREMENT=42`).Error; err != nil {
		t.Fatal(err)
	}
	const key = "spire-callback-test-only"
	t.Setenv("JWT_SECRET_KEY", key)
	t.Setenv("VUE_APP_FRONTEND_BASE_URL", "https://spire.test/")
	t.Setenv("GITHUB_REDIRECT_CALLBACK", "https://spire.test/auth/github/callback")
	log := logger.NewAppLogger()
	cache := gocache.New(time.Minute, 0)
	resolver := database.NewResolver(database.NewConnections(db, db, log), log, nil, cache)
	controller := NewController(resolver, user.NewUser(resolver, nil, cache), cache)
	e := echo.New()
	profile := &structs.User{Username: "NewOperator", FullName: "Test Operator"}
	for _, name := range []string{"first visit", "returning user"} {
		t.Run(name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			c := e.NewContext(httptest.NewRequest(http.MethodGet, "/auth/github/callback", nil), rec)
			if err := controller.completeGithubLogin(c, profile); err != nil {
				t.Fatal(err)
			}
			if rec.Code != http.StatusOK || rec.Header().Get("Location") != "" ||
				rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Referrer-Policy") != "no-referrer" {
				t.Fatal("the sign-in popup must finish without a cached response or redirect")
			}
			var users []models.User
			if err := db.Find(&users).Error; err != nil || len(users) != 1 ||
				users[0].ID == 0 || users[0].UserName != profile.Username || users[0].Provider != user.LoginProviderGithub {
				t.Fatal("expected one persistent GitHub user")
			}
			_, attr, ok := strings.Cut(rec.Body.String(), `data-token="`)
			value, _, end := strings.Cut(attr, `"`)
			if !ok || !end || value == "" {
				t.Fatal("missing sign-in session")
			}
			token, err := jwt.Parse(value, func(*jwt.Token) (interface{}, error) {
				return []byte(key), nil
			}, jwt.WithValidMethods([]string{"HS256"}))
			if err != nil || !token.Valid || token.Claims.(jwt.MapClaims)["userId"] != strconv.FormatUint(uint64(users[0].ID), 10) {
				t.Fatal("session does not identify the saved user")
			}
		})
	}
}

func TestGithubPopupCompatibility(t *testing.T) {
	e := echo.New()
	t.Setenv("VUE_APP_FRONTEND_BASE_URL", "https://spire.test/")
	t.Setenv("GITHUB_REDIRECT_CALLBACK", "https://SPIRE.test:443/auth/github/callback")
	render := func() *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		c := e.NewContext(httptest.NewRequest(http.MethodGet, "/auth/github/callback", nil), rec)
		if err := finishGithubPopup(c, "test.session.value"); err != nil {
			t.Fatal(err)
		}
		return rec
	}
	rec := render()
	body := rec.Body.String()
	policy := rec.Header().Get("Content-Security-Policy")
	if rec.Code != http.StatusOK || !strings.Contains(policy, "script-src 'sha256-") ||
		!strings.Contains(policy, "frame-ancestors 'none'") || strings.Contains(body, "src=") ||
		!strings.Contains(body, `localStorage.setItem("spire-web-access-token-" + location.host`) ||
		!strings.Contains(body, "window.close()") {
		t.Fatal("popup must support the original login window without loading the frontend")
	}
	t.Setenv("GITHUB_REDIRECT_CALLBACK", "https://spire.test:8080/auth/github/callback")
	rec = render()
	dest, err := rec.Result().Location()
	if rec.Code != http.StatusFound || rec.Header().Get("Cache-Control") != "no-store" ||
		err != nil || dest.Scheme != "https" || dest.Host != "spire.test" ||
		dest.Path != "/fe-auth-callback" || dest.RawQuery != "" {
		t.Fatal("unexpected split-origin callback or session exposed in the query string")
	}
	values, err := url.ParseQuery(dest.Fragment)
	if err != nil || values.Get("jwt") != "test.session.value" {
		t.Fatal("unexpected callback fragment")
	}
}

func TestCreateJWTTokenRoundTrip(t *testing.T) {
	const key = "spire-auth-test-only"
	t.Setenv("JWT_SECRET_KEY", key)
	before := time.Now().Add(time.Hour * 87600).Unix()
	token, err := createJwtToken("42")
	if err != nil {
		t.Fatal(err)
	}
	after := time.Now().Add(time.Hour * 87600).Unix()
	parsed, err := jwt.Parse(token, func(_ *jwt.Token) (interface{}, error) { return []byte(key), nil }, jwt.WithValidMethods([]string{"HS256"}))
	if err != nil || !parsed.Valid {
		t.Fatalf("issued token is invalid: %v", err)
	}
	claims := parsed.Claims.(jwt.MapClaims)
	if claims["authorized"] != true || claims["userId"] != "42" {
		t.Fatalf("issued claims changed: %v", claims)
	}
	expires, err := claims.GetExpirationTime()
	if err != nil || expires == nil || expires.Unix() < before || expires.Unix() > after {
		t.Fatalf("issued token expiry changed: %v (%v)", expires, err)
	}

	cache := gocache.New(time.Minute, 0)
	cache.Set("user-42", models.User{ID: 42, UserName: "auth-test"}, time.Minute)
	m := user.NewContextMiddleware(nil, cache)
	e := echo.New()
	e.GET("/", func(c echo.Context) error {
		if got := request.GetUser(c); got.ID != 42 || got.UserName != "auth-test" {
			t.Errorf("wrong authenticated user: %+v", got)
		}
		return c.NoContent(http.StatusNoContent)
	}, m.HandleHeader(), m.HandleQuerystring())
	for _, transport := range []string{"header", "query"} {
		t.Run(transport, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			if transport == "header" {
				req.Header.Set(echo.HeaderAuthorization, "Bearer "+token)
			} else {
				req.URL.RawQuery = url.Values{"jwt": {token}}.Encode()
			}
			rec := httptest.NewRecorder()
			e.ServeHTTP(rec, req)
			if rec.Code != http.StatusNoContent {
				t.Fatalf("issued token rejected: status=%d body=%s", rec.Code, rec.Body.String())
			}
		})
	}
}
