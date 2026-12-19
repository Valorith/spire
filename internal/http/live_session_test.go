package http

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/EQEmuTools/spire/internal/user"
	"github.com/golang-jwt/jwt/v5"
	"github.com/labstack/echo/v4"
)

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
		{http.MethodPost, "/api/v1/eqemuserver/live-action", http.StatusUnauthorized},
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
