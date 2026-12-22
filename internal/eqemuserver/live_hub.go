package eqemuserver

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"sync"
	"time"

	"golang.org/x/net/websocket"
)

const (
	liveZoneCallTimeout = 3 * time.Second
	liveCloseGrace      = 150 * time.Millisecond
	liveZoneViewers     = 64
	liveTotalViewers    = 256
	livePlayRecheck     = 10 * time.Second
	livePlayGrantTTL    = livePlayRecheck + 3*time.Second
	// Frames are shared across viewers. Absorb short network pauses (1.6 s
	// at 5 Hz) without ever dropping an individual movement or removal.
	liveViewerQueue = 8
)

type liveSource struct {
	liveZone
	liveRoute
	address string
}

type liveHub struct {
	mu      sync.Mutex
	feeds   map[liveSource]*liveFeed
	viewers int
}

type liveFeed struct {
	cancel   context.CancelFunc
	viewers  map[chan []byte]*liveViewer
	commands chan liveCommand
	done     <-chan struct{}
	// A viewer renewing its lease comes straight back. Dropping the zone
	// connection in between would freeze every actor until it is rebuilt.
	keepUntil time.Time
}

const liveRenewalGrace = 3 * time.Second

func (h *liveHub) retireIdleLocked(source liveSource, f *liveFeed) {
	if len(f.viewers) == 0 && !time.Now().Before(f.keepUntil) {
		h.retireLocked(source, f)
	}
}

// Call before a renewing viewer leaves.
func (h *liveHub) keepForRenewal(source liveSource, ch chan []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	f := h.feeds[source]
	if f == nil || f.viewers[ch] == nil {
		return
	}
	f.keepUntil = time.Now().Add(liveRenewalGrace)
	time.AfterFunc(liveRenewalGrace, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		h.retireIdleLocked(source, f)
	})
}

type liveViewer struct {
	waiting   bool      // no baseline delivered yet
	playUntil time.Time // a blocked HTTP writer or permission lookup cannot keep a zone awake
	playBoot  string    // immutable for this viewer's grant, empty for legacy Play
	sizes     [liveViewerQueue]int
}

// One publisher writes to each FIFO, so its pending entries are precisely
// the last len(ch) frames. Cap their total size as well as the frame count.
func (v *liveViewer) enqueue(ch chan []byte, data []byte) bool {
	queued := len(data)
	for _, size := range v.sizes[:len(ch)] {
		queued += size
	}
	if queued > liveFrameLimit {
		return false
	}
	select {
	case ch <- data:
		v.waiting = false
		copy(v.sizes[1:], v.sizes[:])
		v.sizes[0] = len(data)
		return true
	default:
		return false
	}
}

type liveDemand struct {
	snapshot bool
	play     bool
	playBoot string
}

// Bound grants take precedence over legacy Play regardless of map order.
// Derive the token from current viewers so it leaves with the last holder.
func (f *liveFeed) demandLocked(now time.Time) liveDemand {
	var d liveDemand
	for _, viewer := range f.viewers {
		d.snapshot = d.snapshot || viewer.waiting
		if now.Before(viewer.playUntil) {
			d.play = true
			if viewer.playBoot != "" {
				d.playBoot = viewer.playBoot
			}
		}
		if d.snapshot && d.playBoot != "" {
			break
		}
	}
	return d
}

// Publishing two nil frames ends the feed before any socket close handshake.
type liveProducer func(context.Context, liveSource, func() liveDemand, func([]byte, []byte), <-chan liveCommand)

func (h *liveHub) retireLocked(source liveSource, f *liveFeed) {
	if h.feeds[source] != f {
		return // A new producer may already own this source.
	}
	delete(h.feeds, source)
	f.cancel()
	h.viewers -= len(f.viewers)
	for ch := range f.viewers {
		close(ch)
	}
	clear(f.viewers)
}

// A dynamic worker can boot again on the very same port. Its old baseline,
// actor tokens and Play grants belong to the previous lifetime.
func (h *liveHub) retireZone(route liveRoute, zone liveZone) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for source, f := range h.feeds {
		if source.liveRoute == route && source.liveZone == zone {
			for ch := range f.viewers {
				h.dropViewerLocked(f, ch)
			}
			h.retireLocked(source, f)
		}
	}
}

func (h *liveHub) dropViewerLocked(f *liveFeed, ch chan []byte) {
	delete(f.viewers, ch)
	h.viewers--
	close(ch)
	// A disconnected viewer must not play back stale positions.
	for range ch {
	}
}

// Serialize only membership and non-blocking sends. A dropped delta would
// leave ghost actors, so terminate lagging streams rather than queue history.
func (h *liveHub) joinViewer(source liveSource, play bool, boot string, run liveProducer) (frames chan []byte, leave func(), stale bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	f := h.feeds[source]
	now := time.Now()
	// A stale tab may reconnect on a reused port. It cannot displace a
	// current holder or receive that holder's Play acknowledgement.
	if play && boot != "" && f != nil {
		if active := f.demandLocked(now).playBoot; active != "" && active != boot {
			return nil, nil, true
		}
	}
	if h.viewers >= liveTotalViewers || (f != nil && len(f.viewers) >= liveZoneViewers) {
		return nil, nil, false
	}
	if h.feeds == nil {
		h.feeds = make(map[liveSource]*liveFeed)
	}
	if f == nil {
		ctx, cancel := context.WithCancel(context.Background())
		f = &liveFeed{cancel: cancel, viewers: make(map[chan []byte]*liveViewer), commands: make(chan liveCommand), done: ctx.Done()}
		h.feeds[source] = f
		demand := func() liveDemand {
			h.mu.Lock()
			defer h.mu.Unlock()
			return f.demandLocked(time.Now())
		}
		publish := func(frame, snapshot []byte) {
			h.mu.Lock()
			defer h.mu.Unlock()
			if frame == nil && snapshot == nil {
				h.retireLocked(source, f)
				return
			}
			for ch, viewer := range f.viewers {
				data := frame
				if viewer.waiting {
					data = snapshot
				}
				if data == nil {
					continue // A join raced the producer. Never send a delta first.
				}
				if !viewer.enqueue(ch, data) {
					h.dropViewerLocked(f, ch)
				}
			}
			h.retireIdleLocked(source, f)
		}
		go func() {
			defer publish(nil, nil) // Covers failures before the WebSocket upgrade.
			run(ctx, source, demand, publish, f.commands)
		}()
	}
	ch := make(chan []byte, liveViewerQueue)
	viewer := &liveViewer{waiting: true}
	if play {
		viewer.playUntil = now.Add(livePlayGrantTTL)
		viewer.playBoot = boot
	}
	f.viewers[ch] = viewer
	h.viewers++
	return ch, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if _, ok := f.viewers[ch]; !ok {
			return
		}
		delete(f.viewers, ch)
		h.viewers--
		h.retireIdleLocked(source, f)
	}, false
}

// A successful recheck may extend an existing grant, never promote a
// viewer, revive a closed request or transfer a grant to a new feed.
func (h *liveHub) extendPlay(source liveSource, ch chan []byte) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if f := h.feeds[source]; f != nil {
		now := time.Now()
		if v := f.viewers[ch]; v != nil && now.Before(v.playUntil) {
			v.playUntil = now.Add(livePlayGrantTTL)
			return true
		}
	}
	return false
}

type liveFrame struct {
	Status     string          `json:"status"`
	Seq        uint32          `json:"seq"`
	Full       bool            `json:"full"`
	Rows       string          `json:"rows,omitempty"`
	Changes    json.RawMessage `json:"changes,omitempty"`
	Removed    json.RawMessage `json:"removed"`
	PlayActive *bool           `json:"play_active,omitempty"`
}

func (source liveSource) dialZone(ctx context.Context) (*websocket.Config, net.Conn, error) {
	addr := source.address
	config, err := websocket.NewConfig("ws://"+addr+"/", "http://"+addr)
	if err != nil {
		return nil, nil, err
	}
	config.Header.Set("X-Spire-Live", "1")
	socket, err := dialLive(ctx, addr, source.tunnel)
	return config, socket, err
}

// Conn.Close tears down TCP immediately, cancelling EQEmu's close
// acknowledgement. Give the peer a bounded chance to reply.
func closeLiveZone(conn *websocket.Conn) {
	if conn.SetDeadline(time.Now().Add(liveCloseGrace)) == nil && conn.WriteClose(1000) == nil {
		io.Copy(io.Discard, conn)
	}
}

func streamLiveZone(ctx context.Context, source liveSource, demand func() liveDemand, publish func([]byte, []byte), commands <-chan liveCommand) {
	config, socket, err := source.dialZone(ctx)
	if err != nil {
		return
	}
	defer socket.Close()
	if socket.SetDeadline(time.Now().Add(2*time.Second)) != nil {
		return
	}
	// The last viewer can leave while a remote zone is still upgrading.
	interrupted := make(chan struct{})
	interrupt := func() {
		socket.SetDeadline(time.Now())
		close(interrupted)
	}
	stop := context.AfterFunc(ctx, interrupt)
	conn, err := websocket.NewClient(config, socket)
	if err != nil {
		stop()
		return
	}
	defer func() {
		if !stop() {
			<-interrupted
		}
		if publish != nil && ctx.Err() == nil {
			publish(nil, nil)
		}
		closeLiveZone(conn)
	}()
	conn.MaxPayloadBytes = liveFrameLimit

	call := func(method string, params any) (liveFrame, bool) {
		var reply struct {
			Data   liveFrame `json:"data"`
			Error  string    `json:"error"`
			Method string    `json:"method"`
		}
		req := struct {
			Method string `json:"method"`
			Params any    `json:"params"`
		}{method, params}
		if conn.SetDeadline(time.Now().Add(liveZoneCallTimeout)) != nil || ctx.Err() != nil {
			return liveFrame{Status: "stale"}, false
		}
		if websocket.JSON.Send(conn, req) != nil || websocket.JSON.Receive(conn, &reply) != nil {
			return liveFrame{Status: "unknown"}, false
		}
		// EQEmu omits the method on exceptions. Successful replies echo
		// it, so a positions frame can never acknowledge a GM command.
		if reply.Error != "" && (reply.Method == "" || reply.Method == method) {
			return liveFrame{Status: "failed"}, true
		}
		if reply.Method != method || reply.Data.Status == "" {
			return liveFrame{Status: "unknown"}, false
		}
		return reply.Data, true
	}
	callRaw := func(method string, params any) (liveCallResult, bool) {
		var reply struct {
			Data   json.RawMessage `json:"data"`
			Error  string          `json:"error"`
			Method string          `json:"method"`
		}
		req := struct {
			Method string `json:"method"`
			Params any    `json:"params"`
		}{method, params}
		if conn.SetDeadline(time.Now().Add(liveZoneCallTimeout)) != nil || ctx.Err() != nil {
			return liveCallResult{status: "stale"}, false
		}
		if websocket.JSON.Send(conn, req) != nil || websocket.JSON.Receive(conn, &reply) != nil {
			return liveCallResult{status: "unknown"}, false
		}
		if reply.Error != "" && (reply.Method == "" || reply.Method == method) {
			return liveCallResult{status: "failed"}, true
		}
		var header struct {
			Status string `json:"status"`
		}
		if reply.Method != method || len(reply.Data) == 0 || json.Unmarshal(reply.Data, &header) != nil || header.Status == "" {
			return liveCallResult{status: "unknown"}, false
		}
		return liveCallResult{status: header.Status, data: reply.Data}, true
	}
	if login, ok := call("login", []string{"admin", ""}); !ok || login.Status != "Ok" {
		return
	}

	req := struct {
		liveZone
		Since    uint32 `json:"since"`
		Play     bool   `json:"play,omitempty"`
		PlayBoot string `json:"play_boot,omitempty"`
		// Ask for combat only on this shared connection. Older zone
		// servers ignore the field and continue to return normal rows.
		Combat bool `json:"combat"`
	}{liveZone: source.liveZone, Combat: true}
	var lastSent time.Time
	var snapshot liveSnapshot
	interval := 200 * time.Millisecond
	if source.tunnel != "" {
		// Tunnel jitter can deliver successive requests inside the zone's
		// 180 ms guard. Leave more headroom to avoid missing a whole sample.
		interval = 230 * time.Millisecond
	}
	for ctx.Err() == nil {
		d := demand()
		waiting := d.snapshot
		req.Play, req.PlayBoot = d.play, ""
		if d.play {
			req.PlayBoot = d.playBoot
		}
		// Count the round trip toward this sample's budget. Start a
		// fresh interval on every request so a slow zone never builds up
		// missed ticks to replay. The zone also enforces its 180 ms limit.
		next := time.After(interval)
		frame, ok := call("get_live_positions", req)
		if !ok {
			return
		}
		switch frame.Status {
		case "disabled":
			end := []byte("{\"status\":\"disabled\"}\n")
			publish(end, end)
			return
		case "busy":
			// A recently closed connection may have used this sample slot.
		case "ok":
			// EQEmu packs rows once to avoid building a large JSON tree on
			// the game loop. Marshal validates the array before relaying it.
			frame.Changes = json.RawMessage(frame.Rows)
			frame.Rows = ""
			if frame.Seq == 0 || (!frame.Full && (req.Since == 0 || frame.Seq != req.Since+1)) ||
				len(frame.Changes) == 0 || frame.Changes[0] != '[' || len(frame.Removed) == 0 || frame.Removed[0] != '[' {
				return
			}
			req.Since = frame.Seq
			// An older worker can serve positions but cannot acknowledge
			// Play. A socket opened for a map alone has no Play state.
			if !req.Play {
				frame.PlayActive = nil
			} else if frame.PlayActive == nil {
				frame.PlayActive = new(bool)
			}
			// An idle join still needs a baseline, but other viewers need
			// only a periodic heartbeat to detect disconnects.
			quiet := !frame.Full && string(frame.Changes) == "[]" && string(frame.Removed) == "[]" &&
				snapshot.samePlayState(frame.PlayActive) && time.Since(lastSent) < 2*time.Second
			if quiet && !waiting {
				break
			}
			var data, fresh []byte
			if !quiet {
				data, err = encodeLiveFrame(frame)
				if err != nil || !snapshot.apply(frame) {
					return
				}
				lastSent = time.Now()
			}
			if frame.Full {
				fresh = data
			} else if waiting {
				fresh, err = snapshot.full(frame.Seq)
				if err != nil {
					return
				}
			}
			publish(data, fresh)
		default:
			return
		}
		// The producer owns the socket. Service queued commands between
		// samples without starting another stream or pushing back the next
		// sample indefinitely, while ensuring at least one queued command
		// gets a turn even when a sample exhausted the interval.
		const maxCommandsPerTick = 8
		for serviced := 0; serviced < maxCommandsPerTick; serviced++ {
			var cmd liveCommand
			haveCmd := false
			if serviced == 0 {
				select {
				case cmd = <-commands:
					haveCmd = true
				default:
				}
			} else {
				// Always prioritize a due sample over draining additional commands.
				select {
				case <-ctx.Done():
					return
				case <-next:
					serviced = maxCommandsPerTick
					continue
				default:
				}
			}
			if !haveCmd {
				select {
				case <-ctx.Done():
					return
				case <-next:
					serviced = maxCommandsPerTick
					continue
				case cmd = <-commands:
					haveCmd = true
				}
			}
			if !haveCmd {
				continue
			}
			sendResult := func(res liveCallResult) {
				if cmd.result != nil {
					cmd.result <- res
				} else if cmd.reply != nil {
					cmd.reply <- res.status
				}
			}
			if cmd.ctx.Err() != nil {
				sendResult(liveCallResult{status: "queue_busy"})
			} else if !stop() {
				sendResult(liveCallResult{status: "stale"})
				return
			} else {
				// Keep the socket deadline, but a departing viewer must not
				// interrupt an action once it has been sent. The final context
				// check inside call still prevents dispatch to a retired feed.
				method := cmd.method
				if method == "" {
					method = "live_action"
				}
				var ok bool
				if cmd.result != nil {
					var res liveCallResult
					res, ok = callRaw(method, cmd.request)
					stop = context.AfterFunc(ctx, interrupt)
					sendResult(res)
				} else {
					var reply liveFrame
					reply, ok = call(method, cmd.request)
					stop = context.AfterFunc(ctx, interrupt)
					sendResult(liveCallResult{status: reply.Status})
				}
				if !ok {
					// A dropped response can mean the action already ran.
					// Do not retry it or read the next frame on this socket.
					return
				}
			}
			if serviced+1 == maxCommandsPerTick {
				select {
				case <-ctx.Done():
					return
				case <-next:
				}
			}
		}
	}
}
