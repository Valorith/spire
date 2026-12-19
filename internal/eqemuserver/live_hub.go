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

const liveCloseGrace = 150 * time.Millisecond

type liveSource struct {
	liveZone
	address string
}

type liveHub struct {
	mu    sync.Mutex
	feeds map[liveSource]*liveFeed
}

type liveFeed struct {
	cancel   context.CancelFunc
	viewers  map[chan []byte]bool // true until this viewer receives a full snapshot
	commands chan liveCommand
	done     <-chan struct{}
}

type liveProducer func(context.Context, liveSource, func() bool, func([]byte, bool), <-chan liveCommand)

// Serialize only membership and non-blocking sends. A dropped delta would
// leave ghost actors, so terminate lagging streams rather than queue history.
func (h *liveHub) join(source liveSource, run liveProducer) (<-chan []byte, func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.feeds == nil {
		h.feeds = make(map[liveSource]*liveFeed)
	}
	f := h.feeds[source]
	if f == nil {
		ctx, cancel := context.WithCancel(context.Background())
		f = &liveFeed{cancel: cancel, viewers: make(map[chan []byte]bool), commands: make(chan liveCommand), done: ctx.Done()}
		h.feeds[source] = f
		needsSnapshot := func() bool {
			h.mu.Lock()
			defer h.mu.Unlock()
			for _, waiting := range f.viewers {
				if waiting {
					return true
				}
			}
			return false
		}
		publish := func(frame []byte, full bool) {
			h.mu.Lock()
			defer h.mu.Unlock()
			for ch, waiting := range f.viewers {
				if waiting && !full {
					continue
				}
				select {
				case ch <- frame:
					f.viewers[ch] = false
				default:
					delete(f.viewers, ch)
					close(ch)
				}
			}
			if len(f.viewers) == 0 {
				// A replacement viewer must never inherit a cancelled producer,
				// even while the old socket is still closing.
				if h.feeds[source] == f {
					delete(h.feeds, source)
				}
				cancel()
			}
		}
		go func() {
			defer cancel()
			run(ctx, source, needsSnapshot, publish, f.commands)
			h.mu.Lock()
			defer h.mu.Unlock()
			if h.feeds[source] == f {
				delete(h.feeds, source)
			}
			for ch := range f.viewers {
				close(ch)
			}
		}()
	}
	ch := make(chan []byte, 3)
	f.viewers[ch] = true
	return ch, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(f.viewers, ch)
		if len(f.viewers) == 0 && h.feeds[source] == f {
			delete(h.feeds, source)
			f.cancel()
		}
	}
}

type liveFrame struct {
	Status  string          `json:"status"`
	Seq     uint32          `json:"seq"`
	Full    bool            `json:"full"`
	Rows    string          `json:"rows,omitempty"`
	Changes json.RawMessage `json:"changes,omitempty"`
	Removed json.RawMessage `json:"removed"`
}

func streamLiveZone(ctx context.Context, source liveSource, needsSnapshot func() bool, publish func([]byte, bool), commands <-chan liveCommand) {
	addr := source.address
	config, err := websocket.NewConfig("ws://"+addr+"/", "http://"+addr)
	if err != nil {
		return
	}
	dialer := net.Dialer{Timeout: 2 * time.Second}
	socket, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return
	}
	defer socket.Close()
	if socket.SetDeadline(time.Now().Add(2*time.Second)) != nil {
		return
	}
	conn, err := websocket.NewClient(config, socket)
	if err != nil {
		return
	}
	interrupted := make(chan struct{})
	stop := context.AfterFunc(ctx, func() {
		socket.SetDeadline(time.Now())
		close(interrupted)
	})
	defer func() {
		if !stop() {
			<-interrupted
		}
		// Conn.Close tears down TCP immediately, cancelling EQEmu's close
		// acknowledgement. Give the loopback peer a bounded chance to reply.
		if socket.SetDeadline(time.Now().Add(liveCloseGrace)) == nil && conn.WriteClose(1000) == nil {
			io.Copy(io.Discard, conn)
		}
	}()
	conn.MaxPayloadBytes = 4 << 20

	call := func(method string, params any) (liveFrame, bool) {
		var reply struct {
			Data  liveFrame `json:"data"`
			Error string    `json:"error"`
		}
		req := struct {
			Method string `json:"method"`
			Params any    `json:"params"`
		}{method, params}
		if conn.SetDeadline(time.Now().Add(3*time.Second)) != nil || ctx.Err() != nil ||
			websocket.JSON.Send(conn, req) != nil || websocket.JSON.Receive(conn, &reply) != nil {
			return liveFrame{}, false
		}
		// A complete method error consumes the reply. The next positions
		// request is still safe on this socket, even if a GM action failed.
		if reply.Error != "" {
			return liveFrame{Status: "failed"}, true
		}
		return reply.Data, true
	}
	if login, ok := call("login", []string{"admin", ""}); !ok || login.Status != "Ok" {
		return
	}

	req := struct {
		liveZone
		Since uint32 `json:"since"`
	}{liveZone: source.liveZone}
	// One outstanding request, no catch-up burst after a busy zone. The
	// server also enforces a per-process minimum interval.
	var lastSent time.Time
	for ctx.Err() == nil {
		if needsSnapshot() {
			req.Since = 0
		}
		frame, ok := call("get_live_positions", req)
		if !ok {
			return
		}
		switch frame.Status {
		case "disabled":
			publish([]byte("{\"status\":\"disabled\"}\n"), true)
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
			// Empty deltas need only a periodic heartbeat to detect disconnects.
			if !frame.Full && string(frame.Changes) == "[]" && string(frame.Removed) == "[]" && time.Since(lastSent) < 2*time.Second {
				break
			}
			lastSent = time.Now()
			data, err := json.Marshal(frame)
			if err != nil {
				return
			}
			publish(append(data, '\n'), frame.Full)
		default:
			return
		}
		// The producer owns the socket. Service at most one explicit GM
		// request between samples, without starting another stream or
		// pushing back the next sample for a quick action.
		next := time.After(200 * time.Millisecond)
		select {
		case <-ctx.Done():
			return
		case <-next:
			continue
		case cmd := <-commands:
			if cmd.ctx.Err() == nil && ctx.Err() == nil {
				reply, ok := call("live_action", cmd.request)
				if !ok {
					// A dropped response can mean the action already ran.
					// Do not retry it or read the next frame on this socket.
					cmd.reply <- "unknown"
					return
				}
				cmd.reply <- reply.Status
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-next:
		}
	}
}
