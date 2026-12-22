package boot

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/labstack/echo/v4"
)

func TestRateLimitExemptsOnlyDirectLocalRequests(t *testing.T) {
	const beyondLimit = 5100
	tests := []struct {
		name, env, remote, forwarded string
		limited                      bool
	}{
		{"local browser", "local", "127.0.0.1:50000", "", false},
		{"local install over the network", "local", "192.0.2.4:50000", "", true},
		{"proxied to a local install", "local", "127.0.0.1:50000", "192.0.2.4", true},
		{"hosted", "production", "127.0.0.1:50000", "", true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Setenv("APP_ENV", test.env)
			e := echo.New()
			e.GET("/", func(c echo.Context) error { return c.NoContent(http.StatusNoContent) }, v1RateLimit())
			var status int
			for i := 0; i < beyondLimit; i++ {
				req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:3000/", nil)
				req.RemoteAddr = test.remote
				if test.forwarded != "" {
					req.Header.Set("X-Forwarded-For", test.forwarded)
				}
				res := httptest.NewRecorder()
				e.ServeHTTP(res, req)
				status = res.Code
			}
			if limited := status == http.StatusTooManyRequests; limited != test.limited {
				t.Fatalf("final status %d, want limited=%v", status, test.limited)
			}
		})
	}
}
