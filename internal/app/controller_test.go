package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/EQEmuTools/spire/internal/env"
	"github.com/labstack/echo/v4"
)

const localSageFsBase = "http://localhost:8080/api/v1/app/sage-fs/"

func TestSageFsSelectDirectoryReturnsValidatedNativeSelection(t *testing.T) {
	t.Setenv("APP_ENV", env.AppEnvLocal)

	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "eqclient.ini"), []byte("[Defaults]"), 0644); err != nil {
		t.Fatalf("write EQ client marker: %v", err)
	}
	if err := os.WriteFile(filepath.Join(root, "global_chr.s3d"), []byte("asset"), 0644); err != nil {
		t.Fatalf("write EQ asset marker: %v", err)
	}

	e := echo.New()
	req := httptest.NewRequest(http.MethodPost, localSageFsBase+"select-directory", nil)
	req.RemoteAddr = "127.0.0.1:51234"
	req.Header.Set("Origin", "http://127.0.0.1:8080")
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)

	err := (&Controller{}).sageFsSelectDirectoryWithPicker(c, func() (string, error) {
		return root, nil
	})
	if err != nil {
		t.Fatalf("select directory: %v", err)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var response struct {
		Root string `json:"root"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response.Root != filepath.ToSlash(root) {
		t.Fatalf("expected selected root %q, got %q", filepath.ToSlash(root), response.Root)
	}
}

func TestSageFsSelectDirectoryReturnsNoContentWhenCanceled(t *testing.T) {
	t.Setenv("APP_ENV", env.AppEnvLocal)

	e := echo.New()
	req := httptest.NewRequest(http.MethodPost, localSageFsBase+"select-directory", nil)
	req.RemoteAddr = "127.0.0.1:51234"
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)

	err := (&Controller{}).sageFsSelectDirectoryWithPicker(c, func() (string, error) {
		return "", nil
	})
	if err != nil {
		t.Fatalf("cancel directory selection: %v", err)
	}
	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected status 204, got %d", rec.Code)
	}
}

func TestRetrySageFsIOSucceedsAfterTransientFailures(t *testing.T) {
	attempts := 0
	retries, err := retrySageFsIO(func() error {
		attempts++
		if attempts < sageFsIOAttempts {
			return errors.New("transient")
		}
		return nil
	})
	if err != nil {
		t.Fatalf("expected transient operation to recover: %v", err)
	}
	if attempts != sageFsIOAttempts || retries != sageFsIOAttempts-1 {
		t.Fatalf("expected %d attempts and %d retries, got %d attempts and %d retries", sageFsIOAttempts, sageFsIOAttempts-1, attempts, retries)
	}
}

func TestRetrySageFsIOReturnsPersistentFailure(t *testing.T) {
	attempts := 0
	retries, err := retrySageFsIO(func() error {
		attempts++
		return errors.New("persistent")
	})
	if err == nil || err.Error() != "persistent" {
		t.Fatalf("expected persistent error, got %v", err)
	}
	if attempts != sageFsIOAttempts || retries != sageFsIOAttempts-1 {
		t.Fatalf("expected %d attempts and %d retries, got %d attempts and %d retries", sageFsIOAttempts, sageFsIOAttempts-1, attempts, retries)
	}
}

func TestLocalSageFsRequest(t *testing.T) {
	for _, tc := range []struct {
		name, mode, peer, host, origin string
		allowed                        bool
	}{
		{"desktop", env.AppEnvDesktop, "127.0.0.1:51234", "localhost:8080", "", true},
		{"development", env.AppEnvDev, "127.0.0.1:51234", "127.0.0.1:3010", "http://localhost:8080", true},
		{"IPv6", env.AppEnvLocal, "[::1]:51234", "[::1]:8080", "https://[::1]:8080", true},
		{"production", env.AppEnvProduction, "127.0.0.1:51234", "localhost", "", false},
		{"non-local peer", env.AppEnvLocal, "192.168.1.25:51234", "localhost", "", false},
		{"non-local host", env.AppEnvLocal, "127.0.0.1:51234", "spire.example.com", "", false},
		{"non-local origin", env.AppEnvLocal, "[::1]:51234", "localhost", "https://example.com", false},
		{"opaque origin", env.AppEnvLocal, "127.0.0.1:51234", "localhost", "null", false},
		{"invalid origin", env.AppEnvLocal, "127.0.0.1:51234", "localhost", "file://localhost", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("APP_ENV", tc.mode)
			req := httptest.NewRequest(http.MethodGet, localSageFsBase+"read-file", nil)
			req.RemoteAddr, req.Host = tc.peer, tc.host
			if tc.origin != "" {
				req.Header.Set("Origin", tc.origin)
			}
			if got := localSageFsRequest(req); got != tc.allowed {
				t.Fatalf("allowed = %v, want %v", got, tc.allowed)
			}
		})
	}

	t.Setenv("APP_ENV", env.AppEnvLocal)
	for _, header := range []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Real-IP", "Via", "CF-Connecting-IP", "True-Client-IP"} {
		req := httptest.NewRequest(http.MethodGet, localSageFsBase+"read-file", nil)
		req.RemoteAddr = "127.0.0.1:51234"
		req.Header.Set(header, "127.0.0.1")
		if localSageFsRequest(req) {
			t.Errorf("accepted forwarded request with %s", header)
		}
	}
	req := httptest.NewRequest(http.MethodGet, localSageFsBase+"read-file", nil)
	req.RemoteAddr = "127.0.0.1:51234"
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	if localSageFsRequest(req) {
		t.Error("accepted cross-site request without an origin")
	}
	req.Header.Set("Origin", "http://127.0.0.1:8080")
	if localSageFsRequest(req) {
		t.Error("accepted cross-site request with a loopback origin")
	}
	req.Header.Del("Sec-Fetch-Site")
	req.Header.Set("Origin", "http://localhost")
	req.Header.Add("Origin", "https://example.com")
	if localSageFsRequest(req) {
		t.Error("accepted ambiguous origins")
	}
}

// A successful c.JSON(403, ...) call returns nil. Check that the handlers
// stop as well as returning the right status, including behind a local proxy.
func TestSageFsHostedRequestsStopBeforeFileAccess(t *testing.T) {
	t.Setenv("APP_ENV", env.AppEnvProduction)
	root := t.TempDir()
	folder := filepath.Join(root, "eqsage", "textures")
	if err := os.MkdirAll(folder, 0755); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(folder, "sample.png")
	for _, name := range []string{filepath.Join(root, "eqclient.ini"), filepath.Join(root, "global_chr.s3d"), file} {
		if err := os.WriteFile(name, []byte("original"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	subdir := filepath.Join(folder, "new")
	ctrl := &Controller{}
	picker := func(c echo.Context) error {
		return ctrl.sageFsSelectDirectoryWithPicker(c, func() (string, error) {
			t.Error("opened a directory picker on the server")
			return root, nil
		})
	}
	e := echo.New()
	body, err := json.Marshal(sageFsValidateRequest{Root: root})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		method, operation, path string
		handler                 echo.HandlerFunc
	}{
		{http.MethodPost, "select-directory", root, picker},
		{http.MethodPost, "validate", root, ctrl.sageFsValidate},
		{http.MethodGet, "readdir", folder, ctrl.sageFsReadDir},
		{http.MethodGet, "read-file", file, ctrl.sageFsReadFile},
		{http.MethodPost, "mkdir", subdir, ctrl.sageFsMkdir},
		{http.MethodPost, "write-file", file, ctrl.sageFsWriteFile},
		{http.MethodDelete, "delete-file", file, ctrl.sageFsDeleteFile},
		{http.MethodDelete, "delete-folder", folder, ctrl.sageFsDeleteFolder},
	} {
		t.Run(tc.operation, func(t *testing.T) {
			params := url.Values{"root": {root}, "path": {tc.path}}
			req := httptest.NewRequest(tc.method, localSageFsBase+tc.operation+"?"+params.Encode(), bytes.NewReader(body))
			req.RemoteAddr = "127.0.0.1:51234"
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			if err := tc.handler(e.NewContext(req, rec)); err != nil {
				t.Fatal(err)
			}
			var reply map[string]string
			if rec.Code != http.StatusForbidden || json.Unmarshal(rec.Body.Bytes(), &reply) != nil || reply["error"] == "" {
				t.Fatalf("expected a single forbidden response, got %d %q", rec.Code, rec.Body.String())
			}
			if data, err := os.ReadFile(file); err != nil || string(data) != "original" {
				t.Fatalf("existing file changed: %q, %v", data, err)
			}
			if _, err := os.Stat(subdir); !os.IsNotExist(err) {
				t.Fatalf("unexpected directory after rejected request: %v", err)
			}
		})
	}
}

func TestSageFsReadDirReadFileAndDeleteFolderCacheInvalidation(t *testing.T) {
	t.Setenv("APP_ENV", env.AppEnvLocal)

	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "eqclient.ini"), []byte("[Defaults]"), 0644); err != nil {
		t.Fatalf("write EQ client marker: %v", err)
	}
	if err := os.WriteFile(filepath.Join(root, "global_chr.s3d"), []byte("asset"), 0644); err != nil {
		t.Fatalf("write EQ asset marker: %v", err)
	}

	ctrl := &Controller{}
	e := echo.New()
	cacheFile := filepath.Join(root, "eqsage", "textures", "sample.png")
	payload := []byte("png-sample-bytes-123456")

	makeQuery := func(target string) string {
		params := url.Values{}
		params.Set("root", root)
		params.Set("path", target)
		return params.Encode()
	}

	// Write a cached file into eqsage/textures.
	writeReq := httptest.NewRequest(http.MethodPost, localSageFsBase+"write-file?"+makeQuery(cacheFile), bytes.NewReader(payload))
	writeReq.RemoteAddr = "127.0.0.1:51234"
	writeRec := httptest.NewRecorder()
	if err := ctrl.sageFsWriteFile(e.NewContext(writeReq, writeRec)); err != nil {
		t.Fatalf("write-file failed: %v", err)
	}
	if writeRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on write-file, got %d: %s", writeRec.Code, writeRec.Body.String())
	}

	// Read back and verify exact Content-Length header and bytes.
	readReq := httptest.NewRequest(http.MethodGet, localSageFsBase+"read-file?"+makeQuery(cacheFile), nil)
	readReq.RemoteAddr = "127.0.0.1:51234"
	readRec := httptest.NewRecorder()
	if err := ctrl.sageFsReadFile(e.NewContext(readReq, readRec)); err != nil {
		t.Fatalf("read-file failed: %v", err)
	}
	if readRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on read-file, got %d", readRec.Code)
	}
	if gotLen := readRec.Header().Get("Content-Length"); gotLen != strconv.Itoa(len(payload)) {
		t.Fatalf("expected Content-Length %d, got %q", len(payload), gotLen)
	}
	if !bytes.Equal(readRec.Body.Bytes(), payload) {
		t.Fatalf("read-file body mismatch: got %q, want %q", readRec.Body.Bytes(), payload)
	}

	// ReadDir on eqsage should classify textures as a directory without extra stat issues.
	dirReq := httptest.NewRequest(http.MethodGet, localSageFsBase+"readdir?"+makeQuery(filepath.Join(root, "eqsage")), nil)
	dirReq.RemoteAddr = "127.0.0.1:51234"
	dirRec := httptest.NewRecorder()
	if err := ctrl.sageFsReadDir(e.NewContext(dirReq, dirRec)); err != nil {
		t.Fatalf("readdir failed: %v", err)
	}
	var entries []sageFsEntry
	if err := json.Unmarshal(dirRec.Body.Bytes(), &entries); err != nil {
		t.Fatalf("decode readdir: %v", err)
	}
	if len(entries) != 1 || entries[0].Name != "textures" || !entries[0].IsDirectory || entries[0].IsFile {
		t.Fatalf("unexpected readdir entries: %+v", entries)
	}

	// Delete the textures folder and confirm a subsequent write recreates it cleanly.
	delReq := httptest.NewRequest(http.MethodDelete, localSageFsBase+"delete-folder?"+makeQuery(filepath.Join(root, "eqsage", "textures")), nil)
	delReq.RemoteAddr = "127.0.0.1:51234"
	delRec := httptest.NewRecorder()
	if err := ctrl.sageFsDeleteFolder(e.NewContext(delReq, delRec)); err != nil {
		t.Fatalf("delete-folder failed: %v", err)
	}
	if delRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on delete-folder, got %d", delRec.Code)
	}

	rewriteReq := httptest.NewRequest(http.MethodPost, localSageFsBase+"write-file?"+makeQuery(cacheFile), bytes.NewReader(payload))
	rewriteReq.RemoteAddr = "127.0.0.1:51234"
	rewriteRec := httptest.NewRecorder()
	if err := ctrl.sageFsWriteFile(e.NewContext(rewriteReq, rewriteRec)); err != nil {
		t.Fatalf("re-write after delete-folder failed: %v", err)
	}
	if rewriteRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on re-write, got %d: %s", rewriteRec.Code, rewriteRec.Body.String())
	}
}
