package eqemuserver

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/EQEmuTools/spire/internal/env"
	"github.com/EQEmuTools/spire/internal/telnet"
	"golang.org/x/net/proxy"
	"golang.org/x/sync/singleflight"
)

type liveRoute struct {
	world  string
	tunnel string
}

func (r liveRoute) discoveryKey() string { return r.world + "/" + r.tunnel }

// Telnet reads up to a prompt. Bound the total bytes from one Live console,
// including the handful of zone lists a restart can request on that socket.
type liveWorldSocket struct {
	net.Conn
	reader io.Reader
}

func (s *liveWorldSocket) Read(p []byte) (int, error) { return s.reader.Read(p) }

func (r liveRoute) dialWorld(ctx context.Context) (net.Conn, error) {
	conn, err := dialLive(ctx, r.world, r.tunnel)
	if err != nil {
		return nil, err
	}
	return &liveWorldSocket{Conn: conn, reader: io.LimitReader(conn, 32<<20)}, nil
}

// Keep the original request boundary with the rows, including for callers
// that join an in-flight request or reuse the result after it completes.
type liveWorldSnapshot struct {
	WorldZoneList
	started time.Time
}

// Keep one short-lived World reply per controller. Joining users still
// resolve grants, rules and instance versions against their own databases.
type liveWorldCache struct {
	group      singleflight.Group
	mu         sync.Mutex
	route      liveRoute
	snapshot   liveWorldSnapshot
	expires    time.Time
	generation uint64
}

// An in-flight lookup can predate a start or stop. Let its original readers
// finish, but never cache it or offer controls from its rows.
func (d *liveWorldCache) invalidate(route liveRoute) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.generation++
	if d.route == route {
		d.expires = time.Time{}
	}
	d.group.Forget(route.discoveryKey())
}

func (a *Controller) discoverLive(ctx context.Context, route liveRoute) (liveWorldSnapshot, error) {
	if err := ctx.Err(); err != nil {
		return liveWorldSnapshot{}, err
	}
	d := &a.liveWorld
	d.mu.Lock()
	if d.route == route && time.Now().Before(d.expires) {
		snapshot := d.snapshot
		d.mu.Unlock()
		return snapshot, nil
	}
	d.mu.Unlock()
	result := d.group.DoChan(route.discoveryKey(), func() (any, error) {
		d.mu.Lock()
		if d.route == route && time.Now().Before(d.expires) {
			snapshot := d.snapshot
			d.mu.Unlock()
			return snapshot, nil
		}
		generation := d.generation
		d.mu.Unlock()
		// No viewer owns the shared call. Dial and console deadlines bound
		// its lifetime even if the original viewer closes the tab.
		console := telnet.NewClientWithDial(a.logger, func() (net.Conn, error) {
			return route.dialWorld(context.Background())
		})
		defer console.Close()
		started := time.Now()
		zones, err := readZoneList(console)
		snapshot := liveWorldSnapshot{WorldZoneList: zones, started: started}
		if err == nil {
			d.mu.Lock()
			if generation == d.generation {
				d.route, d.snapshot, d.expires = route, snapshot, time.Now().Add(2*time.Second)
			} else {
				snapshot.spireZoneStart = false
				snapshot.spireZoneControl = false
			}
			d.mu.Unlock()
		}
		return snapshot, err
	})
	select {
	case <-ctx.Done():
		return liveWorldSnapshot{}, ctx.Err()
	case r := <-result:
		if r.Err != nil {
			return liveWorldSnapshot{}, r.Err
		}
		return r.Val.(liveWorldSnapshot), nil
	}
}

// Commands use the exact live socket. Reopening the World console just to
// find the same port adds several round trips on a remote installation.
func (h *liveHub) source(route liveRoute, zone liveZone) (liveSource, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	var selected liveSource
	for s := range h.feeds {
		if s.liveRoute == route && s.liveZone == zone {
			if selected.address != "" {
				return liveSource{}, false // ambiguous during a zone restart
			}
			selected = s
		}
	}
	return selected, selected.address != ""
}

// A hosted installation explicitly binds one Spire database connection to
// World. A partial or invalid configuration must never fall back to a
// different installation. Neither hosts nor ports come from the browser.
func hostedLiveRoute(userID, connectionID uint) (route liveRoute, configured bool) {
	want, pinned := env.LiveConnectionID()
	world, hasWorld := os.LookupEnv("SPIRE_LIVE_WORLD_PORT")
	tunnel, hasTunnel := os.LookupEnv("SPIRE_LIVE_SOCKS5_PORT")
	if !pinned && !hasWorld && !hasTunnel {
		return liveRoute{}, false
	}
	// The hosted sign-in middleware reads this separately from APP_KEY.
	// Never authorize a game connection without a configured session secret.
	if strings.TrimSpace(os.Getenv("JWT_SECRET_KEY")) == "" {
		return liveRoute{}, true
	}
	if userID == 0 || want == 0 || want != uint64(connectionID) || (hasWorld && world == "") {
		return liveRoute{}, true
	}
	route.world = liveAddress("127.0.0.1", world)
	if route.world == "" {
		return liveRoute{}, true
	}
	if hasTunnel {
		route.tunnel = liveAddress("127.0.0.1", tunnel)
		if tunnel == "" || route.tunnel == "" {
			return liveRoute{}, true
		}
	}
	return route, true
}

// Both addresses are loopback. With SSH dynamic forwarding the destination
// is loopback on the game host. Never retry a failed tunnel as a direct dial.
func dialLive(ctx context.Context, address, tunnel string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	var dialer proxy.ContextDialer = &net.Dialer{}
	if tunnel != "" {
		forward, err := proxy.SOCKS5("tcp", tunnel, nil, nil)
		if err != nil {
			return nil, err
		}
		var ok bool
		dialer, ok = forward.(proxy.ContextDialer)
		if !ok {
			return nil, errors.New("Live tunnel requires a context-aware dialer")
		}
	}
	return dialer.DialContext(ctx, "tcp", address)
}
