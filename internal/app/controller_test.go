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
	req := httptest.NewRequest(http.MethodPost, "/api/v1/app/sage-fs/select-directory", nil)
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
	req := httptest.NewRequest(http.MethodPost, "/api/v1/app/sage-fs/select-directory", nil)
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

func TestRequireLocalSageFsRequestRejectsNonLoopbackPeerWithoutOrigin(t *testing.T) {
	t.Setenv("APP_ENV", env.AppEnvLocal)

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/app/sage-fs/read-file", nil)
	req.RemoteAddr = "192.168.1.25:51234"
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)

	if err := (&Controller{}).requireLocalSageFsRequest(c); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected non-loopback request to be rejected, got status %d", rec.Code)
	}
}

func TestRequireLocalSageFsRequestAllowsLoopbackPeerWithoutOrigin(t *testing.T) {
	t.Setenv("APP_ENV", env.AppEnvLocal)

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/app/sage-fs/read-file", nil)
	req.RemoteAddr = "127.0.0.1:51234"
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)

	if err := (&Controller{}).requireLocalSageFsRequest(c); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("expected loopback request to be allowed without writing a response, got status %d", rec.Code)
	}
}

func TestRequireLocalSageFsRequestRejectsNonLocalOrigin(t *testing.T) {
	t.Setenv("APP_ENV", env.AppEnvLocal)

	e := echo.New()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/app/sage-fs/read-file", nil)
	req.RemoteAddr = "[::1]:51234"
	req.Header.Set("Origin", "https://example.com")
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)

	if err := (&Controller{}).requireLocalSageFsRequest(c); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected non-local origin to be rejected, got status %d", rec.Code)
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
	writeReq := httptest.NewRequest(http.MethodPost, "/api/v1/app/sage-fs/write-file?"+makeQuery(cacheFile), bytes.NewReader(payload))
	writeReq.RemoteAddr = "127.0.0.1:51234"
	writeRec := httptest.NewRecorder()
	if err := ctrl.sageFsWriteFile(e.NewContext(writeReq, writeRec)); err != nil {
		t.Fatalf("write-file failed: %v", err)
	}
	if writeRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on write-file, got %d: %s", writeRec.Code, writeRec.Body.String())
	}

	// Read back and verify exact Content-Length header and bytes.
	readReq := httptest.NewRequest(http.MethodGet, "/api/v1/app/sage-fs/read-file?"+makeQuery(cacheFile), nil)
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
	dirReq := httptest.NewRequest(http.MethodGet, "/api/v1/app/sage-fs/readdir?"+makeQuery(filepath.Join(root, "eqsage")), nil)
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
	delReq := httptest.NewRequest(http.MethodDelete, "/api/v1/app/sage-fs/delete-folder?"+makeQuery(filepath.Join(root, "eqsage", "textures")), nil)
	delReq.RemoteAddr = "127.0.0.1:51234"
	delRec := httptest.NewRecorder()
	if err := ctrl.sageFsDeleteFolder(e.NewContext(delReq, delRec)); err != nil {
		t.Fatalf("delete-folder failed: %v", err)
	}
	if delRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on delete-folder, got %d", delRec.Code)
	}

	rewriteReq := httptest.NewRequest(http.MethodPost, "/api/v1/app/sage-fs/write-file?"+makeQuery(cacheFile), bytes.NewReader(payload))
	rewriteReq.RemoteAddr = "127.0.0.1:51234"
	rewriteRec := httptest.NewRecorder()
	if err := ctrl.sageFsWriteFile(e.NewContext(rewriteReq, rewriteRec)); err != nil {
		t.Fatalf("re-write after delete-folder failed: %v", err)
	}
	if rewriteRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on re-write, got %d: %s", rewriteRec.Code, rewriteRec.Body.String())
	}
}
