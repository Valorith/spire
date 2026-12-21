package eqemuserver

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"golang.org/x/net/websocket"
)

func TestLiveCancelDuringZoneUpgrade(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release // No WebSocket response until after the client disconnects.
	}))
	defer server.Close()
	defer close(release)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		streamLiveZone(ctx, liveSource{address: server.Listener.Addr().String()}, nil, nil, nil)
	}()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("no WebSocket handshake")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("cancellation left the handshake waiting for the zone")
	}
}

func TestLiveSampleCadence(t *testing.T) {
	// Three ordinary remote replies, a stall spanning multiple intervals,
	// then one quick reply. The sixth request terminates the stream.
	const remote = 150 * time.Millisecond
	latency := []time.Duration{remote, remote, remote, 530 * time.Millisecond, 0}
	server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
		defer conn.Close()
		var req struct{ Method string }
		if websocket.JSON.Receive(conn, &req) != nil || req.Method != "login" {
			return
		}
		websocket.Message.Send(conn, `{"method":"login","data":{"status":"Ok"}}`)
		for _, delay := range latency {
			if websocket.JSON.Receive(conn, &req) != nil || req.Method != "get_live_positions" {
				return
			}
			time.Sleep(delay)
			websocket.Message.Send(conn, `{"method":"get_live_positions","data":{"status":"ok","full":true,"seq":1,"rows":"[]","removed":[]}}`)
		}
		if websocket.JSON.Receive(conn, &req) == nil {
			websocket.Message.Send(conn, `{"method":"get_live_positions","data":{"status":"disabled"}}`)
		}
	}))
	defer server.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var starts []time.Time
	// Observe each request at the sender, excluding network jitter on receipt.
	streamLiveZone(ctx, liveSource{address: server.Listener.Addr().String()}, func() liveDemand {
		starts = append(starts, time.Now())
		return liveDemand{snapshot: true}
	}, func([]byte, []byte) {}, nil)
	if len(starts) != len(latency)+1 {
		t.Fatalf("got %d requests, expected %d", len(starts), len(latency)+1)
	}
	best := time.Second
	for i, delay := range latency {
		gap := starts[i+1].Sub(starts[i])
		if gap < max(delay, 180*time.Millisecond) {
			t.Fatalf("sample %d started after only %v", i+1, gap)
		}
		if delay == remote {
			best = min(best, gap)
		}
	}
	// A timer started after the reply would take at least 350 ms every time.
	// Allow individual samples to be late on a busy test host.
	if best >= 330*time.Millisecond {
		t.Fatalf("request latency added to every sample interval, shortest was %v", best)
	}
}
