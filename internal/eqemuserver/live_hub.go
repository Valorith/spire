package eqemuserver

import (
	"context"
	"encoding/json"
	"io"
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
}

type liveViewer struct {
	waiting   bool      // no baseline delivered yet
	playUntil time.Time // a blocked HTTP writer or permission lookup cannot keep a zone awake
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

// Publishing two nil frames ends the feed before any socket close handshake.
type liveDemand struct {
	snapshot bool
	play     bool
}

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

// Serialize only membership and non-blocking sends. A dropped delta would
// leave ghost actors, so terminate lagging streams rather than queue history.
func (h *liveHub) join(source liveSource, play bool, run liveProducer) (chan []byte, func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	f := h.feeds[source]
	if h.viewers >= liveTotalViewers || (f != nil && len(f.viewers) >= liveZoneViewers) {
		return nil, nil
	}
	if h.feeds == nil {
		h.feeds = make(map[liveSource]*liveFeed)
	}
	if f == nil {
		ctx, cancel := context.WithCancel(context.Background())
		f = &liveFeed{cancel: cancel, viewers: make(map[chan []byte]*liveViewer), commands: make(chan liveCommand), done: ctx.Done()}
		h.feeds[source] = f
		// Aggregate both flags under the existing membership lock. A map
		// viewer can share this socket without keeping an empty zone awake.
		demand := func() liveDemand {
			h.mu.Lock()
			defer h.mu.Unlock()
			var d liveDemand
			for _, viewer := range f.viewers {
				d.snapshot = d.snapshot || viewer.waiting
				if !d.play && !viewer.playUntil.IsZero() && time.Now().Before(viewer.playUntil) {
					d.play = true
				}
				if d.snapshot && d.play {
					break
				}
			}
			return d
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
					delete(f.viewers, ch)
					h.viewers--
					close(ch)
					// A disconnected viewer must not play back stale positions.
					for range ch {
					}
				}
			}
			if len(f.viewers) == 0 {
				h.retireLocked(source, f)
			}
		}
		go func() {
			defer publish(nil, nil) // Covers failures before the WebSocket upgrade.
			run(ctx, source, demand, publish, f.commands)
		}()
	}
	ch := make(chan []byte, liveViewerQueue)
	viewer := &liveViewer{waiting: true}
	if play {
		viewer.playUntil = time.Now().Add(livePlayGrantTTL)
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
		if len(f.viewers) == 0 {
			h.retireLocked(source, f)
		}
	}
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

func streamLiveZone(ctx context.Context, source liveSource, demand func() liveDemand, publish func([]byte, []byte), commands <-chan liveCommand) {
	addr := source.address
	config, err := websocket.NewConfig("ws://"+addr+"/", "http://"+addr)
	if err != nil {
		return
	}
	config.Header.Set("X-Spire-Live", "1")
	socket, err := dialLive(ctx, addr, source.tunnel)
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
		// Conn.Close tears down TCP immediately, cancelling EQEmu's close
		// acknowledgement. Give the peer a bounded chance to reply.
		if socket.SetDeadline(time.Now().Add(liveCloseGrace)) == nil && conn.WriteClose(1000) == nil {
			io.Copy(io.Discard, conn)
		}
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
		Since uint32 `json:"since"`
		Play  bool   `json:"play,omitempty"`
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
		req.Play = d.play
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
		// The producer owns the socket. Service at most one explicit GM
		// request between samples, without starting another stream or
		// pushing back the next sample for a quick action. If this sample
		// exhausted the interval, a queued command must still get a turn.
		var cmd liveCommand
		select {
		case cmd = <-commands:
		default:
			select {
			case <-ctx.Done():
				return
			case <-next:
				continue
			case cmd = <-commands:
			}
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
		select {
		case <-ctx.Done():
			return
		case <-next:
		}
	}
}
