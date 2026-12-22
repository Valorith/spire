package http

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
)

func TestErrorHandlerKeepsRateLimitStatus(t *testing.T) {
	e := echo.New()
	for _, test := range []struct {
		err  error
		code int
		body string
	}{
		{echo.NewHTTPError(http.StatusTooManyRequests, "Rate limit exceeded, retry in 4 seconds.\n"), 429, `"Rate limit exceeded, retry in 4 seconds."`},
		{errors.New("something else"), 422, `"Something else"`},
	} {
		res := httptest.NewRecorder()
		errorHandler(test.err, e.NewContext(httptest.NewRequest(http.MethodGet, "/", nil), res))
		if res.Code != test.code || !strings.Contains(res.Body.String(), test.body) {
			t.Fatalf("got %d %s", res.Code, res.Body.String())
		}
	}
}
