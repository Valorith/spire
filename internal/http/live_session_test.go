package http

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/EQEmuTools/spire/internal/http/routes"
	"github.com/EQEmuTools/spire/internal/user"
	"github.com/golang-jwt/jwt/v5"
	"github.com/labstack/echo/v4"
)

func TestLiveZoneRejectsQueryBeforeLogsAndAuth(t *testing.T) {
	e := echo.New()
	var logged []string
	log := func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			logged = append(logged, c.Request().RequestURI)
			return next(c)
		}
	}
	BootstrapMiddleware(e, routes.NewHttpRouter(nil, []echo.MiddlewareFunc{log}, nil))
	for _, path := range []string{liveZoneStartPath, liveZoneControlPath} {
		logged = nil
		e.POST(path, func(c echo.Context) error {
			return c.NoContent(http.StatusNoContent)
		}, user.NewContextMiddleware(nil, nil).HandleQuerystring())
		for _, query := range []string{"?jwt=private", "?%6a%77%74=private", "?zone=7", "?token=private"} {
			res := httptest.NewRecorder()
			e.ServeHTTP(res, httptest.NewRequest(http.MethodPost, path+query, nil))
			if res.Code != http.StatusForbidden || strings.TrimSpace(res.Body.String()) != `{"status":"disabled"}` || len(logged) != 0 {
				t.Fatal(path, "query reached request log or authentication")
			}
		}
		res := httptest.NewRecorder()
		e.ServeHTTP(res, httptest.NewRequest(http.MethodPost, path, nil))
		if res.Code != http.StatusNoContent || len(logged) != 1 || logged[0] != path {
			t.Fatal(path, "ordinary request bypassed middleware")
		}
	}
}

func TestLiveExpiredSession(t *testing.T) {
	const key = "test-session-key"
	t.Setenv("JWT_SECRET_KEY", key)
	expired := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"userId": "17", "authorized": true, "exp": time.Now().Add(-time.Minute).Unix(),
	})
	token, err := expired.SignedString([]byte(key))
	if err != nil {
		t.Fatal(err)
	}
	e := echo.New()
	e.HTTPErrorHandler = errorHandler
	auth := user.NewContextMiddleware(nil, nil).HandleHeader()
	for _, tc := range []struct {
		method, path string
		want         int
	}{
		{http.MethodGet, "/api/v1/eqemuserver/live-positions", http.StatusUnauthorized},
		{http.MethodGet, "/api/v1/eqemuserver/live-inspect", http.StatusUnauthorized},
		{http.MethodPost, "/api/v1/eqemuserver/live-inventory", http.StatusUnauthorized},
		{http.MethodPost, "/api/v1/eqemuserver/live-action", http.StatusUnauthorized},
		{http.MethodPost, "/api/v1/eqemuserver/live-zone-start", http.StatusUnauthorized},
		{http.MethodPost, "/api/v1/eqemuserver/live-zone-control", http.StatusUnauthorized},
		{http.MethodGet, "/api/v1/eqemuserver/zoneserver-list", http.StatusUnprocessableEntity},
	} {
		e.Add(tc.method, tc.path, func(echo.Context) error {
			t.Fatal("expired session reached the controller")
			return nil
		}, auth)
		req := httptest.NewRequest(tc.method, tc.path, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res := httptest.NewRecorder()
		e.ServeHTTP(res, req)
		if res.Code != tc.want {
			t.Fatalf("%s returned %d, want %d", tc.path, res.Code, tc.want)
		}
		if tc.want == http.StatusUnauthorized && strings.TrimSpace(res.Body.String()) != `{"error":"Session expired"}` {
			t.Fatalf("%s returned unexpected session details", tc.path)
		}
	}
}

func TestErrorHandlerSkipsCommittedResponse(t *testing.T) {
	e := echo.New()
	e.HTTPErrorHandler = errorHandler
	e.GET("/api/v1/eqemuserver/live-positions", func(c echo.Context) error {
		c.Response().Header().Set("Content-Type", "application/x-ndjson")
		c.Response().WriteHeader(http.StatusOK)
		_, _ = c.Response().Write([]byte("{\"status\":\"ok\"}\n"))
		return echo.NewHTTPError(http.StatusInternalServerError, "write tcp 127.0.0.1: i/o timeout")
	})
	res := httptest.NewRecorder()
	e.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/api/v1/eqemuserver/live-positions", nil))
	if res.Code != http.StatusOK || res.Body.String() != "{\"status\":\"ok\"}\n" {
		t.Fatalf("committed stream was corrupted: status=%d body=%q", res.Code, res.Body.String())
	}
}
