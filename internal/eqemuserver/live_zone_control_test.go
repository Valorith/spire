package eqemuserver

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
	"golang.org/x/net/websocket"
)

const (
	liveControlPath  = "live-zone-control"
	liveControlToken = "11223344-5566-4788-9abc-de0123456789"
	liveNextToken    = "22334455-6677-4889-abcd-ef0123456789"
	liveUnloadID     = "33445566-7788-499a-bcde-f0123456789a"
	livePending      = `{"status":"pending","token":"` + liveUnloadID + `"}`
	liveControlLogin = `{"type":"method","method":"login","data":{"status":"Ok"}}`
	liveControlOK    = `{"status":"ok","token":"` + liveControlToken + `","active":true,"occupied":false,"static":false}`
	liveControlIdle  = `{"spire_zone_start":true,"spire_zone_control":true,"data":[{"zone_id":0,"previous_zone_id":4}]}`
)

func liveControlBody(op string) string {
	body := `{"zone":4,"version":0,"instance":0,"op":"` + op + `"`
	if op != "status" {
		body += `,"token":"` + liveControlToken + `"`
	}
	if op != "status" && op != "keep" {
		body += `,"confirm":true`
	}
	return body + "}"
}

func liveControlList(port int) string {
	return fmt.Sprintf(`{"method":"get_zone_list","spire_zone_start":true,"spire_zone_control":true,"data":[
		{"zone_id":4,"instance_id":0,"booting_up":false,"is_static_zone":false,"number_players":0,
		"client_port":%d,"client_address":"192.0.2.1","ip":"private","uuid":"private"}]}`, port)
}

func liveControlEnvelope(data string) string {
	return `{"type":"method","method":"live_zone_control","data":` + data + `}`
}

func TestLiveZoneControlRequest(t *testing.T) {
	status, hold, keep := liveControlBody("status"), liveControlBody("hold"), liveControlBody("keep")
	invalid := []string{
		"", "null", "[]", "{}", status + "{}", status + "!", status + strings.Repeat(" ", 512),
		strings.Replace(status, "zone", "Zone", 1),
		strings.Replace(status, "4", "4.0", 1),
		strings.Replace(status, "4", "65536", 1),
		strings.Replace(status, "4", "0", 1),
		strings.Replace(status, `"version":0,`, "", 1),
		strings.Replace(status, `"instance":0,`, "", 1),
		strings.Replace(status, `"instance":0`, `"instance":null`, 1),
		strings.Replace(status, `"version":0`, `"version":null`, 1),
		strings.Replace(status, `"instance":0`, `"instance":1`, 1),
		strings.Replace(status, `"version":0`, `"version":1`, 1),
		strings.Replace(status, `"zone"`, `"zone":4,"zone"`, 1),
		strings.Replace(status, `"op"`, `"op":"stop","op"`, 1),
		strings.Replace(status, "status", "keep", 1),
		strings.Replace(status, "status", "STATUS", 1),
		strings.Replace(status, "status", "start", 1),
		strings.Replace(status, "}", `,"token":null}`, 1),
		strings.Replace(status, "}", `,"confirm":false}`, 1),
		strings.Replace(status, "}", `,"port":7001}`, 1),
		strings.Replace(keep, "keep", "status", 1),
		strings.Replace(keep, "keep", "result", 1),
		strings.Replace(hold, "hold", "result", 1),
		strings.Replace(keep, "}", `,"confirm":true}`, 1),
		strings.Replace(hold, "hold", "delete", 1),
		strings.Replace(hold, "}", `,"confirm":true}`, 1),
	}
	for _, op := range []string{"hold", "stop", "restart"} {
		body := liveControlBody(op)
		invalid = append(invalid, strings.Replace(keep, "keep", op, 1),
			strings.Replace(body, `"token":"`+liveControlToken+`",`, "", 1))
		for _, confirm := range []string{"null", `"true"`, "1", "false"} {
			invalid = append(invalid, strings.Replace(body, "true", confirm, 1))
		}
	}
	for _, token := range []string{"", strings.ToUpper(liveControlToken), strings.ReplaceAll(liveControlToken, "-", ""),
		"00000000-0000-0000-0000-000000000000", "{" + liveControlToken + "}", liveControlToken + " ", "x" + liveControlToken[1:]} {
		invalid = append(invalid, strings.Replace(hold, liveControlToken, token, 1))
	}
	for _, body := range invalid {
		startHTTPRequest(t, &Controller{}, http.MethodPost, liveControlPath, body, nil)(400, `{"status":"invalid"}`)
	}
	for _, op := range []string{"status", "hold", "keep", "stop", "restart"} {
		body := strings.Replace(liveControlBody(op), "4", "65535", 1)
		if req, ok := parseLiveZoneControl(strings.NewReader(body)); !ok || req.Op != op || req.liveZone != (liveZone{Zone: 65535}) {
			t.Fatal("rejected valid request", body)
		}
	}
}

func TestLiveZoneControlRequestGates(t *testing.T) {
	for _, tc := range []struct{ header, value string }{
		{"Origin", "http://localhost:8080"}, {"Origin", "https://localhost"},
		{"Sec-Fetch-Site", "same-site"}, {"Sec-Fetch-Site", "cross-site"},
		{"Content-Type", "text/plain"}, {"Content-Type", ""},
	} {
		code, reply := 403, `{"status":"disabled"}`
		if tc.header == "Content-Type" {
			code, reply = 415, `{"status":"invalid"}`
		}
		startHTTPRequest(t, &Controller{}, http.MethodPost, liveControlPath, liveControlBody("status"), func(c echo.Context) {
			liveStartAdmin(c)
			c.Request().Header.Set(tc.header, tc.value)
		})(code, reply)
	}
	startHTTPRequest(t, &Controller{}, http.MethodPost, liveControlPath+"?jwt=private", liveControlBody("keep"), nil)(403, `{"status":"disabled"}`)
	startHTTPRequest(t, &Controller{}, http.MethodPost, liveControlPath, liveControlBody("stop"), func(c echo.Context) {
		c.Request().RemoteAddr = "192.0.2.1:7000"
	})(403, `{"status":"disabled"}`)
	for _, reason := range []string{"positions", "actions", "revoked", "read-only", "unsupported"} {
		t.Run(reason, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			switch reason {
			case "positions":
				db.noRead = true
			case "actions":
				db.noWrite = true
			case "revoked":
				db.revokeAdmin = 1
			case "read-only":
				t.Setenv("APP_ENV", "production")
				t.Setenv("IS_HOSTED_READ_ONLY_MODE", "1")
			case "unsupported":
				a.serverconfig = nil
			}
			startHTTPRequest(t, a, http.MethodPost, liveControlPath, liveControlBody("stop"), liveStartAdmin)(200, `{"status":"disabled"}`)
			if len(db.audit) != 0 {
				t.Fatal("disabled control reached audit")
			}
			assertNoLiveDial(t, world)
		})
	}
}

func TestLiveZoneControlOffer(t *testing.T) {
	a, world, db := newLiveStartFixture(t)
	zone := liveTestListener(t)
	get := func(path string, setup func(echo.Context)) func(int, string) {
		return startHTTPRequest(t, a, http.MethodGet, path, "", setup)
	}
	running := liveControlList(zone.Addr().(*net.TCPAddr).Port)
	first := get(liveStartInstances, nil)
	liveStartDiscovery(t, world, running)
	first(200, `{"actions":true,"can_control":true,"instances":[0],"status":"ok"}`)
	// Private capabilities never appear through the ordinary zone-list API.
	wire, _ := json.Marshal(a.liveWorld.snapshot.WorldZoneList)
	if strings.Contains(string(wire), "spire_zone_") {
		t.Fatalf("leaked capability: %s", wire)
	}
	for _, bad := range []string{"version=1&instance=0", "version=0&instance=9"} {
		want := "[]"
		if strings.HasPrefix(bad, "version=0") {
			want = "[0]"
		}
		get("live-positions?action=instances&zone=4&"+bad, nil)(200, `{"actions":true,"instances":`+want+`,"status":"ok"}`)
	}
	get(liveStartInstances, func(c echo.Context) {
		liveStartAdmin(c)
		c.Request().Header.Set("Origin", "http://localhost:8080")
	})(200, `{"actions":true,"instances":[0],"status":"ok"}`)
	db.noWrite = true
	get(liveStartInstances, nil)(200, `{"actions":false,"instances":[0],"status":"ok"}`)
	db.noWrite = false
	for _, tc := range []struct{ snapshot, want string }{
		{strings.Replace(running, `"is_static_zone":false`, `"is_static_zone":true`, 1), `{"actions":true,"can_control":true,"instances":[0],"status":"ok"}`},
		{strings.Replace(running, `"booting_up":false`, `"booting_up":true`, 1), `{"actions":true,"instances":[],"starting":true,"status":"ok"}`},
		{strings.Replace(running, `"spire_zone_control":true`, `"spire_zone_control":"true"`, 1), `{"actions":true,"instances":[0],"status":"ok"}`},
		{strings.Replace(running, "spire_zone_control", "SPIRE_ZONE_CONTROL", 1), `{"actions":true,"instances":[0],"status":"ok"}`},
		{strings.Replace(running, `"data"`, `"error":"private","data"`, 1), `{"actions":true,"instances":[0],"status":"ok"}`},
		{liveControlIdle, `{"actions":true,"can_start":true,"instances":[],"status":"ok"}`},
		{liveStartRunning, `{"actions":true,"instances":[0],"status":"ok"}`},
		{liveStartOffline, `{"actions":true,"can_start":true,"instances":[],"status":"ok"}`},
	} {
		a.liveWorld.invalidate(liveRoute{world: world.Addr().String()})
		next := get(liveStartInstances, nil)
		liveStartDiscovery(t, world, tc.snapshot)
		next(200, tc.want)
	}
	db.noWrite = true
	a.liveWorld.invalidate(liveRoute{world: world.Addr().String()})
	pending := get(liveStartInstances, nil)
	liveStartDiscovery(t, world, liveStartPending)
	pending(200, `{"actions":false,"instances":[],"status":"ok"}`)
	if len(a.live.feeds) != 0 || len(db.audit) != 0 {
		t.Fatal("instance discovery started a feed or an audit")
	}
	assertNoLiveDial(t, zone)
	assertNoLiveDial(t, world)
}

func TestLiveZoneControlSilentStop(t *testing.T) {
	a, world, db := newLiveStartFixture(t)
	db.eventName = "SAGE_LIVE_ZONE_RESTART"
	release := make(chan struct{})
	defer close(release)
	port := serveLiveControlZone(t, "stop", liveControlLogin, "", func() {
		<-release // neither an acknowledgement nor a disconnect
	})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	post := startHTTPRequest(t, a, http.MethodPost, liveControlPath, liveControlBody("restart"), func(c echo.Context) {
		c.SetRequest(c.Request().WithContext(ctx))
	})
	liveStartDiscovery(t, world, liveControlList(port))
	post(200, `{"status":"unknown"}`)
	db.checkAudit(t, "0/0", "requested")
	db.checkAudit(t, "0/0", "unknown")
	assertNoLiveDial(t, world)
}

func TestLiveZoneControlRefusesUnsafeWorldRows(t *testing.T) {
	zone := liveTestListener(t)
	running := liveControlList(zone.Addr().(*net.TCPAddr).Port)
	alter := func(old, replacement string) string { return strings.Replace(running, old, replacement, 1) }
	for _, tc := range []struct{ name, list, status string }{
		{"start only", liveStartRunning, "disabled"},
		{"control only cannot restart", alter(`"spire_zone_start":true`, `"spire_zone_start":false`), "disabled"},
		{"duplicate flag", alter(`"data"`, `"spire_zone_control":true,"data"`), "unavailable"},
		{"offline", liveControlIdle, "stale"},
		{"instance", alter(`"instance_id":0`, `"instance_id":8`), "stale"},
		{"other zone", alter(`"zone_id":4`, `"zone_id":5`), "stale"},
		{"booting", alter(`"booting_up":false`, `"booting_up":true`), "stale"},
		{"static", alter(`"is_static_zone":false`, `"is_static_zone":true`), "static"},
		{"occupied", alter(`"number_players":0`, `"number_players":1`), "occupied"},
		{"negative players", alter(`"number_players":0`, `"number_players":-1`), "unavailable"},
		{"no instance", alter(`"instance_id":0,`, ""), "unavailable"},
		{"no count", alter(`"number_players":0,`, ""), "unavailable"},
		{"no static", alter(`"is_static_zone":false,`, ""), "unavailable"},
		{"null booting", alter(`"booting_up":false`, `"booting_up":null`), "unavailable"},
		{"duplicate count", alter(`"number_players":0`, `"number_players":1,"number_players":0`), "unavailable"},
		{"duplicate base", alter(`"data":[`, `"data":[{"zone_id":4,"instance_id":0,"client_port":7000,"booting_up":false,"number_players":0,"is_static_zone":false},`), "unavailable"},
		{"wrong method", alter("get_zone_list", "other"), "unavailable"},
		{"bad reply", "private World failure", "unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			// An apparently safe cached row cannot authorize an unload.
			get := startHTTPRequest(t, a, http.MethodGet, liveStartInstances, "", nil)
			liveStartDiscovery(t, world, running)
			get(200, `{"actions":true,"can_control":true,"instances":[0],"status":"ok"}`)
			post := startHTTPRequest(t, a, http.MethodPost, liveControlPath, liveControlBody("restart"), nil)
			liveStartDiscovery(t, world, tc.list)
			post(200, `{"status":"`+tc.status+`"}`)
			if len(db.audit) != 0 {
				t.Fatal("unsafe state reached audit")
			}
		})
	}
	assertNoLiveDial(t, zone)
}

// Exercise the actual WebSocket upgrade and admin login without joining a
// Live feed. An empty op means that only authentication is expected.
func serveLiveControlZone(t *testing.T, op, login, response string, beforeAck func(), results ...string) int {
	t.Helper()
	var calls atomic.Int32
	done := make(chan struct{})
	server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
		defer conn.Close()
		if calls.Add(1) != 1 {
			t.Error("control request reconnected")
			return
		}
		defer close(done)
		conn.SetDeadline(time.Now().Add(4 * time.Second))
		r := conn.Request()
		if r.Header.Get("X-Spire-Live") != "1" || r.Header.Get("Origin") != "http://"+r.Host ||
			r.Header.Get("Authorization") != "" || r.URL.RawQuery != "" {
			t.Error("invalid Live upgrade", r.Header)
		}
		var raw string
		if websocket.Message.Receive(conn, &raw) != nil || raw != `{"method":"login","params":["admin",""]}` {
			t.Errorf("missing zone login: %s", raw)
			return
		}
		if login == "" {
			return
		}
		websocket.Message.Send(conn, login)
		if op != "" {
			params := strings.Replace(liveControlBody(op), `,"confirm":true`, "", 1)
			want := `{"method":"live_zone_control","params":` + params + `}`
			if websocket.Message.Receive(conn, &raw) != nil || raw != want {
				t.Errorf("zone received %s, want %s", raw, want)
				return
			}
			if beforeAck != nil {
				beforeAck()
			}
			if response == "" {
				return // simulate an unacknowledged command
			}
			websocket.Message.Send(conn, response)
		}
		for _, result := range results {
			const want = `{"method":"live_zone_control","params":{"zone":4,"version":0,"instance":0,"op":"result","token":"` + liveUnloadID + `"}}`
			if websocket.Message.Receive(conn, &raw) != nil || raw != want {
				t.Error("expected a read-only poll for this unload on the same socket")
				return
			}
			if result == "" {
				break // Withhold the response until the client times out.
			}
			websocket.Message.Send(conn, result)
		}
		if websocket.Message.Receive(conn, &raw) == nil {
			t.Error("unexpected extra command")
		}
	}))
	t.Cleanup(func() {
		server.Close()
		if calls.Load() != 1 {
			t.Errorf("expected exactly one connection, got %d", calls.Load())
			return
		}
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("zone socket left open")
		}
	})
	return server.Listener.Addr().(*net.TCPAddr).Port
}

func TestLiveZoneControlDispatch(t *testing.T) {
	const stopped = `{"status":"stopped"}`
	occupied := strings.Replace(liveControlOK, `"occupied":false`, `"occupied":true`, 1)
	permanent := strings.Replace(liveControlOK, `"static":false`, `"static":true`, 1)
	inactive := strings.Replace(liveControlOK, `"active":true`, `"active":false`, 1)
	for _, tc := range []struct{ name, op, response, want string }{
		{"inactive status", "status", inactive, inactive},
		{"static status", "status", liveControlOK, permanent},
		{"World knows players", "status", liveControlOK, occupied},
		{"zone knows transfer", "status", occupied, occupied},
		{"hold", "hold", liveControlOK, liveControlOK},
		{"hold with players", "hold", occupied, occupied},
		{"keep", "keep", liveControlOK, liveControlOK},
		{"expired keep", "keep", `{"status":"inactive"}`, `{"status":"inactive"}`},
		{"old token", "stop", `{"status":"stale"}`, `{"status":"stale"}`},
		{"client incoming", "stop", `{"status":"occupied"}`, `{"status":"occupied"}`},
		{"stop", "stop", stopped, stopped},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			audited := tc.op == "hold" || tc.op == "stop"
			db.eventName = "SAGE_LIVE_ZONE_" + strings.ToUpper(tc.op)
			if !audited {
				a.userevent = nil
			}
			port := serveLiveControlZone(t, tc.op, liveControlLogin, liveControlEnvelope(tc.response), func() {
				if audited && len(db.audit) != 1 {
					t.Error("sent a command before recording its attempt")
				}
			})
			list := liveControlList(port)
			switch tc.name {
			case "static status":
				list = strings.Replace(list, `"is_static_zone":false`, `"is_static_zone":true`, 1)
			case "World knows players", "hold with players":
				list = strings.Replace(list, `"number_players":0`, `"number_players":8`, 1)
			}
			post := startHTTPRequest(t, a, http.MethodPost, liveControlPath, liveControlBody(tc.op), liveStartAdmin)
			liveStartDiscovery(t, world, list)
			post(200, tc.want)
			if audited {
				var reply liveZoneReply
				if err := json.Unmarshal([]byte(tc.want), &reply); err != nil {
					t.Fatal(err)
				}
				db.checkAudit(t, "2/0", "requested")
				db.checkAudit(t, "2/0", reply.Status)
			}
			if len(a.live.feeds) != 0 || len(db.audit) != 0 {
				t.Fatal("created a position stream or extra audit")
			}
		})
	}
}

func TestLiveZoneControlAcknowledgements(t *testing.T) {
	req := liveZoneControlRequest{Op: "keep", Token: liveControlToken}
	for _, status := range []string{"stale", "occupied", "static", "disabled", "inactive", "unavailable", "invalid", "unknown", "no_capacity", "locked"} {
		reply, pending := req.response([]byte(`{"status":"` + status + `"}`))
		if pending != "" || reply != (liveZoneReply{Status: status}) {
			t.Fatalf("unexpected rejection %+v", reply)
		}
	}
	for _, bad := range []string{
		"", "null", "[]", "private", `{"status":"ok"}`, `{"status":"stopped"}`, `{"status":"stale","secret":"value"}`,
		`{"status":"private"}`, `{"status":"invalid","status":"stale"}`, `{"status":"stale","token":null}`,
		strings.Replace(liveControlOK, "1122", "2233", 1),
		strings.Replace(liveControlOK, liveControlToken, strings.ToUpper(liveControlToken), 1),
		strings.Replace(liveControlOK, `"active":true`, `"active":false`, 1),
		strings.Replace(liveControlOK, `"static":false`, `"static":true`, 1),
		strings.Replace(liveControlOK, `"occupied":false,`, "", 1),
		strings.Replace(liveControlOK, "false", "null", 1),
		strings.Replace(liveControlOK, "false", `"false"`, 1),
		strings.Replace(liveControlOK, "}", `,"ip":"private"}`, 1),
		liveControlOK + "{}",
	} {
		if reply, pending := req.response([]byte(bad)); pending != "" || reply != (liveZoneReply{Status: "unknown"}) {
			t.Fatalf("accepted malformed reply %s as %+v", bad, reply)
		}
	}
}

func TestLiveZoneControlPendingReply(t *testing.T) {
	unknown := liveZoneReply{Status: "unknown"}
	for _, op := range []string{"status", "hold", "keep", "stop", "restart"} {
		req := liveZoneControlRequest{Op: op, Token: liveControlToken}
		want := ""
		if op == "stop" || op == "restart" {
			want = liveUnloadID
		}
		if reply, pending := req.response([]byte(livePending)); reply != unknown || pending != want {
			t.Fatalf("unexpected public result or private request ID for %s", op)
		}
	}
	req := liveZoneControlRequest{Op: "stop", Token: liveControlToken}
	for _, bad := range []string{
		`{"status":"pending"}`, `{"status":"pending","token":null}`,
		strings.Replace(livePending, liveUnloadID, strings.ToUpper(liveUnloadID), 1),
		strings.Replace(livePending, liveUnloadID, "00000000-0000-0000-0000-000000000000", 1),
		strings.Replace(livePending, "}", `,"token":null}`, 1),
		strings.Replace(livePending, "}", `,"active":false}`, 1),
		strings.Replace(livePending, "pending", "stopped", 1),
	} {
		if reply, pending := req.response([]byte(bad)); reply != unknown || pending != "" {
			t.Error("accepted an invalid pending or final reply")
		}
	}
}

func TestLiveZoneControlNoDispatch(t *testing.T) {
	for _, tc := range []struct {
		name, login, status string
		code                int
	}{
		{"auth denied", `{"method":"login","data":{"status":"Denied"}}`, "unavailable", 503},
		{"auth lost", "", "unavailable", 503},
		{"wrong login reply", `{"method":"other","data":{"status":"Ok"}}`, "unavailable", 503},
		{"auth error", `{"method":"login","data":{"status":"Ok"},"error":"private"}`, "unavailable", 503},
		{"permission revoked", liveControlLogin, "disabled", 200},
		{"rule revoked", liveControlLogin, "disabled", 200},
		{"audit failed", liveControlLogin, "unavailable", 503},
		{"cancel before send", liveControlLogin, "unavailable", 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			db.eventName = "SAGE_LIVE_ZONE_STOP"
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			switch tc.name {
			case "permission revoked":
				db.revokeAdmin = 2
			case "rule revoked":
				db.revokeWrite = 2
			case "audit failed":
				db.failBegin = true
			case "cancel before send":
				db.cancelAfterBegin = cancel
			}
			port := serveLiveControlZone(t, "", tc.login, "", nil)
			post := startHTTPRequest(t, a, http.MethodPost, liveControlPath, liveControlBody("stop"), func(c echo.Context) {
				liveStartAdmin(c)
				c.SetRequest(c.Request().WithContext(ctx))
			})
			liveStartDiscovery(t, world, liveControlList(port))
			post(tc.code, `{"status":"`+tc.status+`"}`)
			if tc.name == "cancel before send" {
				db.checkAudit(t, "2/0", "requested")
				db.checkAudit(t, "2/0", "unavailable")
			}
			if len(db.audit) != 0 {
				t.Fatal("unexpected audit")
			}
			assertNoLiveDial(t, world)
		})
	}
}

func TestLiveZoneControlLostStop(t *testing.T) {
	for name, response := range map[string]string{
		"lost":          "",
		"occupied":      liveControlEnvelope(`{"status":"occupied"}`),
		"bad pending":   liveControlEnvelope(`{"status":"pending","token":"invalid"}`),
		"wrong method":  `{"method":"live_action","data":{"status":"stopped"}}`,
		"duplicate":     `{"method":"live_zone_control","data":{},"data":{"status":"stopped"}}`,
		"error":         `{"method":"live_zone_control","data":{"status":"stopped"},"error":"private"}`,
		"unexpected ok": liveControlEnvelope(liveControlOK),
		"extra data":    liveControlEnvelope(`{"status":"stopped","address":"private"}`),
		"oversize":      liveControlEnvelope(`{"status":"stopped"}`) + strings.Repeat(" ", 4096),
	} {
		t.Run(name, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			db.eventName = "SAGE_LIVE_ZONE_RESTART"
			port := serveLiveControlZone(t, "stop", liveControlLogin, response, nil)
			post := startHTTPRequest(t, a, http.MethodPost, liveControlPath, liveControlBody("restart"), nil)
			liveStartDiscovery(t, world, liveControlList(port))
			status := "unknown"
			if name == "occupied" {
				status = "occupied"
			}
			post(200, `{"status":"`+status+`"}`)
			db.checkAudit(t, "0/0", "requested")
			db.checkAudit(t, "0/0", status)
			assertNoLiveDial(t, world)
		})
	}
}

func TestLiveZoneControlPendingUnload(t *testing.T) {
	pending := liveControlEnvelope(livePending)
	exhausted := make([]string, 8)
	for i := range exhausted {
		exhausted[i] = pending
	}
	for _, tc := range []struct {
		name, op, want string
		results        []string
	}{
		{"stop", "stop", "stopped", []string{pending, liveControlEnvelope(`{"status":"stopped"}`)}},
		{"player in transit", "restart", "occupied", []string{pending, liveControlEnvelope(`{"status":"occupied"}`)}},
		{"locked", "stop", "locked", []string{liveControlEnvelope(`{"status":"locked"}`)}},
		{"stale", "restart", "stale", []string{liveControlEnvelope(`{"status":"stale"}`)}},
		{"changed request", "restart", "unknown", []string{strings.Replace(pending, liveUnloadID, liveNextToken, 1)}},
		{"missing request", "restart", "unknown", []string{liveControlEnvelope(`{"status":"pending"}`)}},
		{"wrong method", "restart", "unknown", []string{`{"method":"live_action","data":{"status":"stopped"}}`}},
		{"malformed result", "restart", "unknown", []string{liveControlEnvelope(`{"status":"stopped","token":"` + liveUnloadID + `"}`)}},
		{"silent result", "restart", "unknown", []string{""}},
		{"still pending", "restart", "unknown", exhausted},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			db.eventName = "SAGE_LIVE_ZONE_" + strings.ToUpper(tc.op)
			port := serveLiveControlZone(t, "stop", liveControlLogin, pending, nil, tc.results...)
			timeout := 8 * time.Second
			if tc.name == "silent result" {
				timeout = time.Second
			}
			ctx, cancel := context.WithTimeout(context.Background(), timeout)
			defer cancel()
			post := startHTTPRequest(t, a, http.MethodPost, liveControlPath, liveControlBody(tc.op), func(c echo.Context) {
				c.SetRequest(c.Request().WithContext(ctx))
			})
			conn := acceptLiveTest(t, world)
			reader := liveStartHandshake(t, conn, liveControlList(port))
			conn.SetDeadline(time.Now().Add(5 * time.Second))
			// No unconfirmed unload may advance to restart discovery.
			expectLiveStartClosed(t, reader)
			post(200, `{"status":"`+tc.want+`"}`)
			db.checkAudit(t, "0/0", "requested")
			db.checkAudit(t, "0/0", tc.want)
			if len(db.audit) != 0 {
				t.Fatal("result polling created extra audits")
			}
			assertNoLiveDial(t, world)
		})
	}
}

func replyLiveControlWorld(t *testing.T, conn net.Conn, reader *bufio.Reader, command, reply string) {
	t.Helper()
	conn.SetDeadline(time.Now().Add(2 * time.Second))
	if line, err := reader.ReadString('\n'); err != nil || line != command+"\n" {
		t.Fatalf("World received %q (%v), expected %s", line, err, command)
	}
	if reply == "" {
		conn.Close()
		return
	}
	if _, err := fmt.Fprint(conn, reply+"\n\r> "); err != nil {
		t.Fatal(err)
	}
}

func TestLiveZoneControlRestart(t *testing.T) {
	for _, tc := range []struct{ name, want string }{
		{"wait for idle", "starting"},
		{"pending after disconnect", "starting"},
		{"existing reservation", "starting"},
		{"old boot token", "unknown"},
		{"invalid start token", "unknown"},
		{"browser left after dispatch", "running"},
		{"lost start reply", "unknown"},
		{"locked", "locked"},
		{"no idle worker", "no_capacity"},
		{"reservation still held", "unavailable"},
		{"other worker", "stale"},
		{"new boot", "stale"},
		{"player arrived", "occupied"},
		{"static", "static"},
		{"permission revoked", "disabled"},
		{"rule revoked", "disabled"},
		{"support lost", "disabled"},
		{"World disconnected", "unavailable"},
		{"malformed list", "unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, world, db := newLiveStartFixture(t)
			db.eventName = "SAGE_LIVE_ZONE_RESTART"
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			stop := liveControlEnvelope(`{"status":"stopped"}`)
			var results []string
			if tc.name == "pending after disconnect" {
				results = []string{liveControlEnvelope(livePending), stop}
				stop = liveControlEnvelope(livePending)
			}
			port := serveLiveControlZone(t, "stop", liveControlLogin, stop, func() {
				if len(db.audit) != 1 {
					t.Error("missing initial restart audit")
				}
				if tc.name == "browser left after dispatch" || tc.name == "pending after disconnect" {
					cancel()
				}
			}, results...)
			running := liveControlList(port)
			// Prime the shared cache with an obsolete offline answer. Neither
			// initial control nor the restart's idle check may use it.
			get := startHTTPRequest(t, a, http.MethodGet, liveStartInstances, "", nil)
			liveStartDiscovery(t, world, liveControlIdle)
			get(200, `{"actions":true,"can_start":true,"instances":[],"status":"ok"}`)
			if tc.name == "permission revoked" {
				db.revokeAdmin = db.admins + 3
			} else if tc.name == "rule revoked" {
				db.revokeWrite = db.rules + 3
			}
			a.cache.SetDefault("zoneserver_list", true)
			post := startHTTPRequest(t, a, http.MethodPost, liveControlPath, liveControlBody("restart"), func(c echo.Context) {
				liveStartAdmin(c)
				c.SetRequest(c.Request().WithContext(ctx))
			})
			conn := acceptLiveTest(t, world)
			reader := liveStartHandshake(t, conn, running)
			discover := func(list string) { replyLiveControlWorld(t, conn, reader, "api get_zone_list", list) }
			want := `{"status":"` + tc.want + `"}`
			switch tc.name {
			case "reservation still held":
				for range 6 {
					discover(running)
				}
			case "other worker":
				discover(liveControlList(port - 1))
			case "new boot":
				discover(strings.Replace(running, `"booting_up":false`, `"booting_up":true`, 1))
			case "player arrived":
				discover(strings.Replace(running, `"number_players":0`, `"number_players":1`, 1))
			case "static":
				discover(strings.Replace(running, `"is_static_zone":false`, `"is_static_zone":true`, 1))
			case "support lost":
				discover(liveStartOffline)
			case "permission revoked", "rule revoked":
				discover(liveControlIdle)
			case "World disconnected":
				discover("")
			case "malformed list":
				discover(`{"spire_zone_start":true,"spire_zone_control":true,"data":[{}]}`)
			default:
				if tc.name == "wait for idle" {
					discover(running)
					// Neither another Start nor a second Restart can overlap.
					postLiveStart(t, a, liveStartAdmin)(429, `{"status":"unavailable"}`)
					startHTTPRequest(t, a, http.MethodPost, liveControlPath, liveControlBody("restart"), nil)(429, `{"status":"unavailable"}`)
				}
				discover(liveControlIdle)
				ack := `{"zone":4,"status":"` + tc.want + `"}`
				switch tc.name {
				case "wait for idle", "pending after disconnect":
					ack = `{"zone":4,"status":"starting","token":"` + liveNextToken + `"}`
					want = `{"status":"starting","token":"` + liveNextToken + `"}`
				case "old boot token":
					ack = `{"zone":4,"status":"starting","token":"` + liveControlToken + `"}`
				case "invalid start token":
					ack = `{"zone":4,"status":"starting","token":null}`
				case "lost start reply":
					ack = ""
				}
				replyLiveControlWorld(t, conn, reader, "spirezonestart 4 tracked", ack)
			}
			if tc.name != "World disconnected" && tc.name != "lost start reply" {
				expectLiveStartClosed(t, reader)
			}
			partial := tc.want != "starting" && tc.want != "running"
			if partial {
				want = `{"status":"` + tc.want + `","previous_stopped":true}`
			}
			post(200, want)
			db.checkAudit(t, "2/0", "requested")
			db.checkZoneAudit(t, "2/0", tc.want, partial)
			if _, cached := a.cache.Get("zoneserver_list"); cached || len(db.audit) != 0 || !a.liveWorld.expires.IsZero() {
				t.Fatal("duplicate audit or stale cached zone state")
			}
			assertNoLiveDial(t, world)
		})
	}
}

func TestLiveZoneControlTunnel(t *testing.T) {
	tunnel, world, zone := liveTestListener(t), liveTestListener(t), liveTestListener(t)
	route := liveRoute{world: world.Addr().String(), tunnel: tunnel.Addr().String()}
	source, ok := route.zoneSource(liveZone{Zone: 4}, zone.Addr().(*net.TCPAddr).Port)
	if !ok || source.address != zone.Addr().String() || source.liveRoute != route {
		t.Fatal("selected the wrong game host")
	}
	done := make(chan error, 1)
	go func() {
		_, socket, err := source.dialZone(context.Background())
		if socket != nil {
			socket.Close()
		}
		done <- err
	}()
	conn := acceptLiveTunnel(t, tunnel, zone)
	conn.Write([]byte{5, 5, 0, 1, 127, 0, 0, 1, 0, 0})
	if err := <-done; err == nil {
		t.Fatal("ignored SOCKS5 refusal")
	}
	assertNoLiveDial(t, zone)
	assertNoLiveDial(t, tunnel)
}

func TestLiveZoneControlStopRetiresOnlyTheOldBase(t *testing.T) {
	a, world, db := newLiveStartFixture(t)
	db.eventName = "SAGE_LIVE_ZONE_STOP"
	port := serveLiveControlZone(t, "stop", liveControlLogin, liveControlEnvelope(`{"status":"stopped"}`), nil)
	route := liveRoute{world: world.Addr().String()}
	base, _ := route.zoneSource(liveZone{Zone: 4}, port)
	instance, remote := base, base
	instance.Instance = 8
	remote.tunnel = "127.0.0.1:1080"
	join := func(source liveSource, snapshot string) (chan []byte, func()) {
		t.Helper()
		ready := make(chan struct{})
		frames, leave := a.live.join(source, true, func(ctx context.Context, _ liveSource, _ func() liveDemand, publish func([]byte, []byte), _ <-chan liveCommand) {
			publish([]byte(snapshot), []byte(snapshot))
			close(ready)
			<-ctx.Done()
		})
		t.Cleanup(leave)
		select {
		case <-ready:
		case <-time.After(time.Second):
			t.Fatal("no baseline")
		}
		return frames, leave
	}
	old, leave := join(base, "stale")
	other, _ := join(instance, "instance")
	tunneled, _ := join(remote, "tunneled")
	a.liveWorld.route = route
	a.liveWorld.expires = time.Now().Add(time.Minute)
	post := startHTTPRequest(t, a, http.MethodPost, liveControlPath, liveControlBody("stop"), nil)
	liveStartDiscovery(t, world, liveControlList(port))
	post(200, `{"status":"stopped"}`)
	select {
	case _, open := <-old:
		if open {
			t.Fatal("old state remained queued after unload")
		}
	default:
		t.Fatal("old feed was not retired")
	}
	if !a.liveWorld.expires.IsZero() || a.live.extendPlay(base, old) {
		t.Fatal("stop retained a discovery snapshot or Play grant")
	}
	fresh, _ := join(base, "replacement")
	leave()
	if string(<-fresh) != "replacement" || string(<-other) != "instance" || string(<-tunneled) != "tunneled" {
		t.Fatal("stop affected the replacement, another instance or another route")
	}
}
