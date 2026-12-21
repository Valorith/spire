package spa

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/EQEmuTools/spire/internal/http/routes"
	"github.com/EQEmuTools/spire/internal/logger"
	"github.com/gobuffalo/packr"
	"github.com/labstack/echo/v4"
)

// Packaged SPA is a single page application that is compiled into the resulting
// go application binary and ultimately served using echo in our monorepo framework
//
// Packaged bundler (https://github.com/gobuffalo/packr)

type Packer struct {
	fs      http.Handler
	handler echo.HandlerFunc
	box     packr.Box
	logger  *logger.AppLogger
	config  PackedSpaServeConfig
	baseAbs string
}

func (s Packer) Handler() echo.HandlerFunc {
	return s.serve
}

// PackedSpaServeConfig is the configuration for the PackedSpaService
type PackedSpaServeConfig struct {
	BasePath      string   // Root path from where the SPA is served
	LocalBasePath string   // The path that the SPA is located from the relative context of this provider
	SpaIndex      string   // SPA index - where requests will fallback to
	SkipPaths     []string // Route prefixes to skip entirely
}

// NewPackedSpaService creates a new instance of the PackedSpaService
func NewPackedSpaService(logger *logger.AppLogger, config PackedSpaServeConfig) *Packer {
	s := &Packer{}
	s.config = config
	s.logger = logger
	s.box = packr.NewBox(s.config.LocalBasePath)
	s.fs = http.FileServer(s.box)
	s.handler = WrapCachedHandler(http.StripPrefix(s.config.BasePath, s.fs))
	if abs, err := filepath.Abs(s.config.LocalBasePath); err == nil {
		s.baseAbs = abs
	}

	return s
}

func WrapCachedHandler(h http.Handler) echo.HandlerFunc {
	return func(c echo.Context) error {
		setAssetCacheHeaders(c, c.Request().URL.Path)
		h.ServeHTTP(c.Response(), c.Request())
		return nil
	}
}

func isEditorEntry(name string) bool {
	cleaned := strings.TrimPrefix(path.Clean("/"+name), "/")
	base := path.Base(cleaned)
	return base == "eqsage-embed.js" || base == "eqsage-embed.css" || cleaned == "eqsage-embed/static/atlas/zones/manifest.json"
}

func setAssetCacheHeaders(c echo.Context, name string) {
	if !isEditorEntry(name) && !contains([]string{".js", ".css", ".png", ".webp", ".woff", ".ttf", ".jpg", ".gif", ".svg", ".ico"}, name) {
		return
	}
	header := c.Response().Header()
	header.Set("Vary", "Accept-Encoding")
	if isEditorEntry(name) {
		// These fixed names can change independently of the Vue build.
		// The entry imports content-hashed chunks, which stay cacheable.
		header.Set("Cache-Control", "no-cache")
	} else {
		header.Set("Cache-Control", "public, max-age=7776000")
	}
}

func (s Packer) fallback(c echo.Context, name string) error {
	// An old entry can refer to a chunk removed in a newer deployment.
	// Never return the HTML shell as a successful module or stylesheet.
	if strings.HasPrefix(name, "eqsage-embed/") && (strings.HasSuffix(name, ".js") || strings.HasSuffix(name, ".css")) {
		c.Response().Header().Del(echo.HeaderContentEncoding)
		c.Response().Header().Set("Cache-Control", "no-store")
		return c.NoContent(http.StatusNotFound)
	}
	return s.serveIndex(c)
}

func (s Packer) normalizePath(raw string) (string, bool) {
	trimmed := raw
	if s.config.BasePath != "" && s.config.BasePath != "/" {
		trimmed = strings.TrimPrefix(trimmed, s.config.BasePath)
	}
	cleaned := path.Clean("/" + trimmed)
	if cleaned == "/" {
		return "", true
	}
	return strings.TrimPrefix(cleaned, "/"), false
}

func (s Packer) resolveLocalPath(cleanPath string) (string, bool) {
	if cleanPath == "" || strings.ContainsRune(cleanPath, '\\') {
		return "", false
	}
	baseAbs := s.baseAbs
	if baseAbs == "" {
		var err error
		baseAbs, err = filepath.Abs(s.config.LocalBasePath)
		if err != nil {
			return "", false
		}
	}
	localAbs := filepath.Join(baseAbs, filepath.FromSlash(cleanPath))
	rel, err := filepath.Rel(baseAbs, localAbs)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return "", false
	}
	return localAbs, true
}

// Find takes a slice and looks for an element in it. If found it will
// return it's key, otherwise it will return -1 and a bool of false.
func contains(slice []string, val string) bool {
	for _, item := range slice {
		if strings.Contains(val, item) {
			return true
		}
	}
	return false
}

func (s Packer) serveIndex(c echo.Context) error {
	c.Response().Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	c.Response().Header().Set("Pragma", "no-cache")

	localIndex := filepath.Join(s.config.LocalBasePath, s.config.SpaIndex)
	if _, statErr := os.Stat(localIndex); statErr == nil {
		return c.File(localIndex)
	}

	index, err := s.box.Find(s.config.SpaIndex)
	if err != nil {
		s.logger.Error().Err(err).Msg("error finding spa index")
		return err
	}

	return c.HTML(http.StatusOK, string(index))
}

func (s Packer) serve(c echo.Context) error {
	p := c.Request().URL.Path
	var err error
	if strings.HasSuffix(c.Path(), "*") {
		p = c.Param("*")
	}

	p, err = url.PathUnescape(p)
	if err != nil {
		return err
	}

	cleanPath, isRoot := s.normalizePath(p)
	if isRoot {
		return s.serveIndex(c)
	}

	if localPath, ok := s.resolveLocalPath(cleanPath); ok {
		if info, statErr := os.Stat(localPath); statErr == nil && !info.IsDir() {
			setAssetCacheHeaders(c, cleanPath)
			return c.File(localPath)
		}
	}

	if f, boxErr := s.box.Open(cleanPath); boxErr == nil {
		defer f.Close()
		if info, statErr := f.Stat(); statErr == nil && !info.IsDir() {
			if isEditorEntry(cleanPath) {
				// Packed files have no stable modification time. Reuse the bytes
				// read from this open handle, including for conditional requests.
				if data, readErr := io.ReadAll(f); readErr == nil {
					setAssetCacheHeaders(c, cleanPath)
					c.Response().Header().Set("ETag", fmt.Sprintf(`W/"%x"`, sha256.Sum256(data)))
					http.ServeContent(c.Response(), c.Request(), cleanPath, time.Time{}, bytes.NewReader(data))
					return nil
				}
			} else {
				setAssetCacheHeaders(c, cleanPath)
				http.ServeContent(c.Response(), c.Request(), cleanPath, info.ModTime(), f)
				return nil
			}
		}
	}

	return s.fallback(c, cleanPath)
}

// MiddlewareHandler returns a middleware handler for the PackedSpaService
// This middleware handler is for the most part a static middleware handler for handling static assets
// The main difference between this middleware and a generic static middleware is that it provides assets that live
// within a static asset compiler that gets bundled within the compiled resulting binary /packed-spa/index.html
func (s Packer) MiddlewareHandler() echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) (err error) {
			// if we explicitly ignore paths, process routing as normal
			for _, skipPath := range s.config.SkipPaths {
				if strings.Contains(c.Request().URL.Path, skipPath) {
					return next(c)
				}
			}

			p := c.Request().URL.Path
			if strings.HasSuffix(c.Path(), "*") { // When serving from a group, e.g. `/static*`.
				p = c.Param("*")
			}
			p, err = url.PathUnescape(p)
			if err != nil {
				return
			}

			cleanPath, isRoot := s.normalizePath(p)
			if isRoot {
				return s.serveIndex(c)
			}

			// If we find a valid non-index file in the box, continue the request as normal
			// and let the static asset handler pick up the request later
			// Ignore the asset revision query in both Packr and filesystem lookups.
			if f, boxErr := s.box.Open(cleanPath); boxErr == nil {
				info, statErr := f.Stat()
				_ = f.Close()
				if statErr == nil && !info.IsDir() {
					return next(c)
				}
			}

			// Packr box didn't have the file — check local filesystem as fallback
			// This handles newly built frontend assets that aren't embedded in the binary
			if localPath, ok := s.resolveLocalPath(cleanPath); ok {
				if info, statErr := os.Stat(localPath); statErr == nil && !info.IsDir() {
					setAssetCacheHeaders(c, cleanPath)
					return c.File(localPath)
				}
			}

			return s.fallback(c, cleanPath)
		}
	}
}

// PackagedSpaController is a provider to easily handle registration of the necessary route handlers
type PackagedSpaController struct {
	service *Packer
}

func NewSpaController(s *Packer) *PackagedSpaController {
	return &PackagedSpaController{
		service: s,
	}
}

// Routes registers controller specific routes
func (c *PackagedSpaController) Routes() []*routes.Route {
	return []*routes.Route{
		routes.RegisterRoute(http.MethodGet, "/*", c.service.Handler(), nil),
	}
}

func (s Packer) Controller() *PackagedSpaController {
	return NewSpaController(&s)
}
