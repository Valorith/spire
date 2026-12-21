package spa

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gobuffalo/packr"
	"github.com/labstack/echo/v4"
	"github.com/labstack/echo/v4/middleware"
)

func TestGameEditorAssetCaching(t *testing.T) {
	for _, source := range []string{"disk", "packr"} {
		t.Run(source, func(t *testing.T) {
			root := t.TempDir()
			files := map[string]string{
				"index.html":                     "<html>Spire</html>",
				"eqsage-embed/eqsage-embed.js":   "export * from './assets/map-123.js'",
				"eqsage-embed/eqsage-embed.css":  ".map { display: block }",
				"eqsage-embed/assets/map-123.js":                   "export const map = true",
				"eqsage-embed/static/atlas/zones/manifest.json":    `{"version":1,"zones":{}}`,
				"eqsage-embed/static/atlas/zones/test.webp":        "RIFFWEBP",
				"js/chunk-vendors.123.js":                          "void 0",
			}
			if source == "packr" {
				t.Cleanup(func() { packr.UnpackBytes(root) })
			}
			for name, body := range files {
				if source == "packr" {
					packr.PackBytes(root, name, []byte(body))
					continue
				}
				file := filepath.Join(root, name)
				if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(file, []byte(body), 0644); err != nil {
					t.Fatal(err)
				}
			}

			app := echo.New()
			s := NewPackedSpaService(nil, PackedSpaServeConfig{LocalBasePath: root, SpaIndex: "index.html"})
			app.GET("/*", s.Handler())
			for _, tc := range []struct {
				name, cache string
				status      int
			}{
				{"eqsage-embed/eqsage-embed.js", "no-cache", 200},
				{"eqsage-embed/eqsage-embed.css", "no-cache", 200},
				{"eqsage-embed/assets/map-123.js", "public, max-age=7776000", 200},
				{"eqsage-embed/static/atlas/zones/manifest.json", "no-cache", 200},
				{"eqsage-embed/static/atlas/zones/test.webp", "public, max-age=7776000", 200},
				{"js/chunk-vendors.123.js", "public, max-age=7776000", 200},
				{"eqsage-embed/assets/map-retired.js", "no-store", 404},
				{"eqsage-embed/assets/map-retired.css", "no-store", 404},
				{"game-editor", "no-cache, no-store, must-revalidate", 200},
				{"sage", "no-cache, no-store, must-revalidate", 200},
			} {
				t.Run(tc.name, func(t *testing.T) {
					req := httptest.NewRequest(http.MethodGet, "/"+tc.name+"?v=editor-42", nil)
					rec := httptest.NewRecorder()
					app.ServeHTTP(rec, req)
					if got := rec.Header().Get("Cache-Control"); rec.Code != tc.status || got != tc.cache {
						t.Fatalf("got HTTP %d, Cache-Control %q, want %d, %q", rec.Code, got, tc.status, tc.cache)
					}
					want := files[tc.name]
					if tc.name == "game-editor" || tc.name == "sage" {
						want = files["index.html"]
					}
					if rec.Body.String() != want {
						t.Fatalf("got %q, want %q", rec.Body.String(), want)
					}
					if tc.cache != "no-cache" {
						return
					}
					validator, condition := "Last-Modified", "If-Modified-Since"
					if source == "packr" {
						validator, condition = "ETag", "If-None-Match"
					}
					value := rec.Header().Get(validator)
					if value == "" {
						t.Fatalf("missing %s on %s", validator, tc.name)
					}
					req = httptest.NewRequest(http.MethodGet, req.URL.String(), nil)
					req.Header.Set(condition, value)
					rec = httptest.NewRecorder()
					app.ServeHTTP(rec, req)
					if rec.Code != http.StatusNotModified || rec.Body.Len() != 0 {
						t.Fatalf("unchanged entry returned %d with %d bytes", rec.Code, rec.Body.Len())
					}
					if source == "packr" {
						packr.PackBytes(root, tc.name, []byte("new build"))
						rec = httptest.NewRecorder()
						app.ServeHTTP(rec, req)
						if rec.Code != http.StatusOK || rec.Header().Get(validator) == value || rec.Body.String() != "new build" {
							t.Fatalf("did not invalidate cached entry after rebuild: %d %q", rec.Code, rec.Body.String())
						}
					}
				})
			}
		})
	}
}

func TestSpaPathContainmentAndGzipFallback(t *testing.T) {
	parent := t.TempDir()
	secret := filepath.Join(parent, "secret.txt")
	if err := os.WriteFile(secret, []byte("top-secret"), 0644); err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(parent, "dist")
	if err := os.MkdirAll(root, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "index.html"), []byte("<html>Spire</html>"), 0644); err != nil {
		t.Fatal(err)
	}

	app := echo.New()
	app.Use(middleware.GzipWithConfig(middleware.GzipConfig{Level: 1}))
	s := NewPackedSpaService(nil, PackedSpaServeConfig{LocalBasePath: root, SpaIndex: "index.html"})
	app.GET("/*", s.Handler())

	// Encoded traversal must never escape LocalBasePath.
	for _, target := range []string{"/..%2fsecret.txt", "/%2e%2e/secret.txt", "/..%5csecret.txt"} {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, req)
		if rec.Body.String() == "top-secret" {
			t.Fatalf("path traversal succeeded for %s", target)
		}
	}

	// Non-canonical missing editor assets must return 404 without gzip Content-Encoding.
	req := httptest.NewRequest(http.MethodGet, "//eqsage-embed/assets/missing.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for //eqsage-embed/assets/missing.js, got %d (%q)", rec.Code, rec.Body.String())
	}
	if enc := rec.Header().Get(echo.HeaderContentEncoding); enc != "" {
		t.Fatalf("expected empty Content-Encoding on 404 fallback, got %q", enc)
	}
}
