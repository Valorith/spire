package eqemuserver

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/EQEmuTools/spire/internal/logger"
)

func TestLiveTransportSettings(t *testing.T) {
	keys := []string{"SPIRE_LIVE_CONNECTION_ID", "SPIRE_LIVE_WORLD_PORT", "SPIRE_LIVE_SOCKS5_PORT"}
	for _, k := range keys {
		t.Setenv(k, "") // restore any inherited value when the test ends
		if err := os.Unsetenv(k); err != nil {
			t.Fatal(err)
		}
	}
	for _, userID := range []uint{0, 2} {
		if route, configured := hostedLiveRoute(userID, 0); configured || route != (liveRoute{}) {
			t.Fatalf("local default unexpectedly pinned: %+v", route)
		}
	}
	t.Run("missing session secret", func(t *testing.T) {
		t.Setenv("SPIRE_LIVE_CONNECTION_ID", "7")
		for _, key := range []string{"", " \t"} {
			t.Setenv("JWT_SECRET_KEY", key)
			if route, configured := hostedLiveRoute(2, 7); !configured || route != (liveRoute{}) {
				t.Fatalf("hosted connection allowed without a session secret: %+v", route)
			}
		}
	})
	t.Setenv("JWT_SECRET_KEY", "test-session-key")
	const absent = "-"
	for _, tc := range []struct {
		name, pin, world, socks string
		user, connection        uint
		want                    liveRoute
	}{
		{"default port", "7", absent, absent, 2, 7, liveRoute{world: "127.0.0.1:9000"}},
		{"direct", "7", "9100", absent, 2, 7, liveRoute{world: "127.0.0.1:9100"}},
		{"tunnel", "7", "9100", "1080", 2, 7, liveRoute{world: "127.0.0.1:9100", tunnel: "127.0.0.1:1080"}},
		{"anonymous", "7", absent, absent, 0, 7, liveRoute{}},
		{"wrong connection", "7", absent, absent, 7, 2, liveRoute{}},
		{"zero pin", "0", absent, absent, 2, 0, liveRoute{}},
		{"empty pin", "", absent, absent, 2, 7, liveRoute{}},
		{"bad pin", "7x", absent, absent, 2, 7, liveRoute{}},
		{"World only", absent, "9100", absent, 2, 7, liveRoute{}},
		{"tunnel only", absent, absent, "1080", 2, 7, liveRoute{}},
		{"empty World", "7", "", absent, 2, 7, liveRoute{}},
		{"invalid World with tunnel", "7", "65536", "1080", 2, 7, liveRoute{}},
		{"empty tunnel", "7", "9100", "", 2, 7, liveRoute{}},
		{"zero tunnel", "7", absent, "0", 2, 7, liveRoute{}},
		{"tunnel address", "7", absent, "localhost:1080", 2, 7, liveRoute{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for i, value := range []string{tc.pin, tc.world, tc.socks} {
				if value != absent {
					t.Setenv(keys[i], value)
				}
			}
			if route, configured := hostedLiveRoute(tc.user, tc.connection); !configured || route != tc.want {
				t.Fatalf("got %+v configured=%v, want %+v with local fallback disabled", route, configured, tc.want)
			}
		})
	}
}

func liveTestListener(t *testing.T) *net.TCPListener {
	t.Helper()
	l, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	return l
}

func acceptLiveTest(t *testing.T, l *net.TCPListener) net.Conn {
	t.Helper()
	l.SetDeadline(time.Now().Add(2 * time.Second))
	c, err := l.Accept()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	c.SetDeadline(time.Now().Add(2 * time.Second))
	return c
}

func assertNoLiveDial(t *testing.T, l *net.TCPListener) {
	t.Helper()
	l.SetDeadline(time.Now().Add(30 * time.Millisecond))
	c, err := l.Accept()
	if c != nil {
		c.Close()
		t.Fatal("unexpected direct connection")
	}
	if !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatal(err)
	}
}

// Inspect the SOCKS5 CONNECT bytes and stop at the proxy. No forwarding
// or DNS lookup is needed to prove the destination on the game host.
func acceptLiveTunnel(t *testing.T, tunnel, target *net.TCPListener) net.Conn {
	t.Helper()
	c := acceptLiveTest(t, tunnel)
	expect := func(want []byte) {
		t.Helper()
		got := make([]byte, len(want))
		if _, err := io.ReadFull(c, got); err != nil || !bytes.Equal(got, want) {
			t.Fatalf("SOCKS5 read %x (%v), want %x", got, err, want)
		}
	}
	expect([]byte{5, 1, 0})
	if _, err := c.Write([]byte{5, 0}); err != nil {
		t.Fatal(err)
	}
	port := target.Addr().(*net.TCPAddr).Port
	expect([]byte{5, 1, 0, 1, 127, 0, 0, 1, byte(port >> 8), byte(port)})
	return c
}

func TestLiveTransportTunnelFailure(t *testing.T) {
	for _, mode := range []string{"rejected", "canceled"} {
		t.Run(mode, func(t *testing.T) {
			tunnel, target := liveTestListener(t), liveTestListener(t)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			done := make(chan error, 1)
			go func() {
				c, err := dialLive(ctx, target.Addr().String(), tunnel.Addr().String())
				if c != nil {
					c.Close()
				}
				done <- err
			}()
			c := acceptLiveTunnel(t, tunnel, target)
			if mode == "canceled" {
				cancel() // leave the handshake pending
			} else if _, err := c.Write([]byte{5, 5, 0, 1, 127, 0, 0, 1, 0, 0}); err != nil {
				t.Fatal(err)
			}
			select {
			case err := <-done:
				if err == nil {
					t.Fatal("unexpected successful dial")
				}
			case <-time.After(time.Second):
				t.Fatal("tunnel dial did not exit before its own deadline")
			}
			assertNoLiveDial(t, target)
		})
	}
}

func replyLiveWorld(t *testing.T, c net.Conn, port int) {
	t.Helper()
	defer c.Close()
	fmt.Fprint(c, "assuming admin\n\r> ")
	lines := bufio.NewReader(c)
	for _, command := range []string{"echo off", "acceptmessages off", "api get_zone_list"} {
		line, err := lines.ReadString('\n')
		if err != nil || !strings.HasSuffix(line, command+"\n") {
			t.Fatalf("World received %q (%v), want %s", line, err, command)
		}
		if command == "api get_zone_list" {
			fmt.Fprintf(c, `{"data":[{"zone_id":4,"client_port":%d}]}`+"\n\r", port)
		}
		fmt.Fprint(c, "> ")
	}
}

func TestLiveTransportDiscovery(t *testing.T) {
	world, tunnel := liveTestListener(t), liveTestListener(t)
	route := liveRoute{world: world.Addr().String()}
	a := Controller{logger: logger.NewAppLogger()}
	type result struct {
		list liveWorldSnapshot
		err  error
	}
	start := func(ctx context.Context, route liveRoute) <-chan result {
		done := make(chan result, 1)
		go func() {
			list, err := a.discoverLive(ctx, route)
			done <- result{list, err}
		}()
		return done
	}
	check := func(done <-chan result, port int, wantErr error) time.Time {
		t.Helper()
		select {
		case r := <-done:
			if !errors.Is(r.err, wantErr) || (wantErr == nil && (len(r.list.Data) != 1 || r.list.Data[0].ClientPort != port)) {
				t.Fatalf("got %+v (%v), want port %d (%v)", r.list, r.err, port, wantErr)
			}
			return r.list.started
		case <-time.After(time.Second):
			t.Fatal("World lookup blocked")
			return time.Time{}
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	check(start(ctx, route), 0, context.Canceled)
	assertNoLiveDial(t, world)

	// Cancel the viewer that triggered discovery before World replies.
	// The remaining callers must all get the same single response.
	ctx, cancel = context.WithCancel(context.Background())
	defer cancel()
	before := time.Now()
	first := start(ctx, route)
	c := acceptLiveTest(t, world)
	accepted := time.Now()
	var viewers [8]<-chan result
	for i := range viewers {
		viewers[i] = start(context.Background(), route)
	}
	cancel()
	check(first, 0, context.Canceled)
	replyLiveWorld(t, c, 7001)
	started := check(viewers[0], 7001, nil)
	if started.Before(before) || started.After(accepted) {
		t.Fatal("snapshot must be dated before the original World dial")
	}
	for _, done := range viewers[1:] {
		if check(done, 7001, nil) != started {
			t.Fatal("joining viewer re-dated the World reply")
		}
	}
	if check(start(context.Background(), route), 7001, nil) != started {
		t.Fatal("cache hit re-dated the World reply")
	}
	assertNoLiveDial(t, world)

	// Same World address, different tunnel. A cached local port is unsafe.
	remote := liveRoute{world: route.world, tunnel: tunnel.Addr().String()}
	answer := func(c net.Conn, port int) {
		t.Helper()
		if _, err := c.Write([]byte{5, 0, 0, 1, 127, 0, 0, 1, 0, 0}); err != nil {
			t.Fatal(err)
		}
		replyLiveWorld(t, c, port)
	}
	done := start(context.Background(), remote)
	answer(acceptLiveTunnel(t, tunnel, world), 7002)
	check(done, 7002, nil)
	check(start(context.Background(), remote), 7002, nil)
	assertNoLiveDial(t, world)

	// Expire the entry directly without waiting for the cache interval.
	a.liveWorld.mu.Lock()
	a.liveWorld.expires = time.Time{}
	a.liveWorld.mu.Unlock()
	done = start(context.Background(), remote)
	c = acceptLiveTunnel(t, tunnel, world)
	// A second World sharing this proxy must not join the in-flight request.
	other := liveTestListener(t)
	second := start(context.Background(), liveRoute{world: other.Addr().String(), tunnel: remote.tunnel})
	answer(acceptLiveTunnel(t, tunnel, other), 7004)
	check(second, 7004, nil)
	answer(c, 7003)
	check(done, 7003, nil)
}

func TestLiveTransportCommandSource(t *testing.T) {
	zone := liveZone{Zone: 4, Instance: 7}
	route := liveRoute{world: "127.0.0.1:9000", tunnel: "127.0.0.1:1080"}
	source := liveSource{liveZone: zone, liveRoute: route, address: "127.0.0.1:7001"}
	h := liveHub{feeds: map[liveSource]*liveFeed{source: {}}}
	if got, ok := h.source(route, zone); !ok || got != source {
		t.Fatal("failed to select the subscribed zone")
	}
	if _, ok := h.source(liveRoute{world: route.world}, zone); ok {
		t.Fatal("command crossed tunnels")
	}
	if _, ok := h.source(route, liveZone{Zone: zone.Zone}); ok {
		t.Fatal("command crossed instances")
	}
	other := source
	other.address = "127.0.0.1:7002"
	h.feeds[other] = &liveFeed{}
	if _, ok := h.source(route, zone); ok {
		t.Fatal("selected an ambiguous zone during restart")
	}
}
