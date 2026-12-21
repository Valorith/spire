package eqemuserver

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"golang.org/x/net/websocket"
)

func TestLiveSnapshotReplacement(t *testing.T) {
	actor := `[8,1,0,0,0,0,"an \"orc\" ] , [ \\",55,66,54,2,1,6,3.75,9,10,3]`
	corpse := `[8,3,6,0,10,32,"orc",55,0,54,2,1,6,3.75,9,11,257]`
	fighting := strings.TrimSuffix(actor, "]") + ",1]"
	var state liveSnapshot
	for i, step := range []struct {
		full                bool
		rows, removed, want string
	}{
		{true, "[" + actor + "]", "[]", "[" + actor + "]"},
		{false, "[" + fighting + "]", "[]", "[" + fighting + "]"},
		{false, "[[8,5,6,7,8]]", "[]", "[" + strings.Replace(fighting, "0,0,0,0", "5,6,7,8", 1) + "]"},
		{false, "[" + actor + "]", "[]", "[" + actor + "]"},
		{false, "[[8,-3333.5,400,17.5,256]]", "[]", "[" + strings.Replace(actor, "0,0,0,0", "-3333.5,400,17.5,256", 1) + "]"},
		{false, "[[8,2,3,4,5]]", "[]", "[" + strings.Replace(actor, "0,0,0,0", "2,3,4,5", 1) + "]"},
		{false, "[" + corpse + "]", "[8]", "[" + corpse + "]"},
		{false, "[]", "[]", "[" + corpse + "]"},
		{false, "[" + actor + "]", "[]", "[" + actor + "]"},
		{false, "[]", "[8]", "[]"},
		{false, "[" + actor + "]", "[]", "[" + actor + "]"},
		{true, "[]", "[]", "[]"},
	} {
		frame := liveFrame{Status: "ok", Seq: uint32(i + 1), Full: step.full, Changes: json.RawMessage(step.rows), Removed: json.RawMessage(step.removed)}
		if _, err := encodeLiveFrame(frame); err != nil || !state.apply(frame) {
			t.Fatalf("step %d: rejected %s: %v", i, step.rows, err)
		}
		data, err := state.full(frame.Seq)
		var got liveFrame
		if err != nil || json.Unmarshal(data, &got) != nil || !got.Full || got.Seq != frame.Seq || got.Status != "ok" || string(got.Removed) != "[]" || string(got.Changes) != step.want || data[len(data)-1] != '\n' {
			t.Fatalf("step %d: expected %s, got %s (%v)", i, step.want, data, err)
		}
	}
}

func TestLiveSnapshotFrameLimit(t *testing.T) {
	// Size the fixture from the encoder, independently of snapshot accounting.
	// Two rows exercise the separator and the first name expands in JSON.
	const rows = `[[1,1,0,0,0,0,"A&B",55,66,36,2,1,6,3.75,9,10,3],[2,1,0,0,0,0,"",55,66,36,2,1,6,3.75,9,10,3]]`
	frame := liveFrame{Status: "ok", Seq: 9, Full: true, Changes: json.RawMessage(rows), Removed: json.RawMessage("[]")}
	base, err := encodeLiveFrame(frame)
	if err != nil {
		t.Fatal(err)
	}
	padding := strings.Repeat("x", liveFrameLimit-len(base)-1)
	frame.Changes = json.RawMessage(strings.Replace(rows, `""`, `"`+padding+`"`, 1))
	var s liveSnapshot
	if !s.apply(frame) {
		t.Fatal("rejected a baseline one byte below the limit")
	}
	if !s.apply(liveFrame{Seq: 9, Changes: json.RawMessage("[[1,10,0,0,0]]")}) {
		t.Fatal("rejected a baseline exactly at the limit")
	}
	if data, err := s.full(9); err != nil || len(data) != liveFrameLimit || data[len(data)-1] != '\n' {
		t.Fatalf("expected a complete %d-byte baseline, got %d: %v", liveFrameLimit, len(data), err)
	}
	if s.apply(liveFrame{Seq: 10, Changes: json.RawMessage("[]")}) {
		t.Fatal("ignored the extra sequence digit on a heartbeat")
	}
	if _, err := s.full(10); err == nil {
		t.Fatal("emitted a baseline one byte above the limit")
	}
	if s.apply(liveFrame{Seq: 9, Changes: json.RawMessage("[[1,100,0,0,0]]")}) {
		t.Fatal("accepted a movement that made the baseline too large")
	}
}

func TestLiveSnapshotSubscriptionLimits(t *testing.T) {
	var hub liveHub
	run := func(ctx context.Context, _ liveSource, _ func() liveDemand, _ func([]byte, []byte), _ <-chan liveCommand) {
		<-ctx.Done()
	}
	source := func(n int) liveSource { return liveSource{liveZone: liveZone{Zone: uint32(n + 1)}} }
	var leaves []func()
	defer func() {
		for _, leave := range leaves {
			leave()
		}
	}()
	for i := 0; i < liveTotalViewers; i++ {
		stream, leave := hub.join(source(i/liveZoneViewers), false, run)
		if stream == nil || leave == nil {
			t.Fatalf("viewer %d rejected", i)
		}
		leaves = append(leaves, leave)
		if i+1 == liveZoneViewers {
			if ch, _ := hub.join(source(0), false, run); ch != nil {
				t.Fatal("per-zone limit not applied")
			}
		}
	}
	if ch, _ := hub.join(source(999), false, run); ch != nil {
		t.Fatal("total limit not applied")
	}
	hub.mu.Lock()
	unexpected := hub.feeds[source(999)]
	hub.mu.Unlock()
	if unexpected != nil {
		t.Fatal("started producer for rejected viewer")
	}
	leaves[0]()
	leaves[0]() // repeated cleanup must not free someone else's slot
	stream, leave := hub.join(source(999), false, run)
	if stream == nil {
		t.Fatal("slot not released")
	}
	defer leave()
	if ch, _ := hub.join(source(0), false, run); ch != nil {
		t.Fatal("double release")
	}
}

func TestLiveViewerQueue(t *testing.T) {
	var viewer liveViewer
	ch := make(chan []byte, liveViewerQueue)
	frame := make([]byte, liveFrameLimit/2)
	if !viewer.enqueue(ch, frame) || !viewer.enqueue(ch, frame) || viewer.enqueue(ch, []byte("extra")) {
		t.Fatal("viewer queue did not enforce its byte limit")
	}
	<-ch
	if !viewer.enqueue(ch, []byte("next")) {
		t.Fatal("bytes consumed by the reader still counted as queued")
	}
	<-ch
	if !viewer.enqueue(ch, frame) || viewer.enqueue(ch, frame) {
		t.Fatal("mixed frame sizes were not accounted in FIFO order")
	}
}

func TestLiveSnapshotRejectsBrokenDeltas(t *testing.T) {
	for _, changes := range []string{
		"[[99,1,2,3,4]]", // no matching ID
		"[[8,1,2,3]]",
		"[[8,1,null,0,4]]",
		"[[8,1,2,3,4,5]]",
		"[[8,1,2,3,4,5,[7],0,0,1,2,0,6,3,1,2,3]]",
		`[[8,1,0,0,0,0,"Rat",55,66,36,2,1,6,3.75,9,10,3,2]]`,
		`[[8,1,0,0,0,0,"Rat",55,66,36,2,1,6,3.75,9,10,3,true]]`,
		`[[8,1,0,0,0,0,"Rat",55,66,36,2,1,6,3.75,9,10,3,1,0]]`,
		`[[8,1,0,0,0,0,"Rat",55,66,36,2,1,6,3.75,9,10,3,10]]`,
		"[[8,0." + strings.Repeat("0", 128) + ",2,3,4]]",
	} {
		var state liveSnapshot
		if !state.apply(liveFrame{Full: true, Changes: json.RawMessage(`[[8,1,0,0,0,0,"Rat",55,66,36,2,1,6,3.75,9,10,3]]`)}) {
			t.Fatal("could not initialize baseline")
		}
		if state.apply(liveFrame{Changes: json.RawMessage(changes)}) {
			t.Fatalf("accepted %s", changes)
		}
	}
}

func TestLiveCommandOnDelayedSamples(t *testing.T) {
	const count = 4
	server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
		defer conn.Close()
		var request struct{ Method string }
		read := func(want string) bool {
			return websocket.JSON.Receive(conn, &request) == nil && request.Method == want
		}
		if !read("login") {
			return
		}
		websocket.Message.Send(conn, `{"method":"login","data":{"status":"Ok"}}`)
		for i := 0; i < count; i++ {
			if !read("get_live_positions") {
				return
			}
			time.Sleep(230 * time.Millisecond) // command and sample timer are both ready
			websocket.Message.Send(conn, `{"method":"get_live_positions","data":{"status":"ok","full":true,"seq":1,"rows":"[]","removed":[]}}`)
			if !read("live_action") {
				return
			}
			websocket.Message.Send(conn, `{"method":"live_action","data":{"status":"ok"}}`)
		}
		if read("get_live_positions") {
			websocket.Message.Send(conn, `{"method":"get_live_positions","data":{"status":"disabled"}}`)
		}
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	commands := make(chan liveCommand, count)
	replies := make(chan string, count)
	for i := 0; i < count; i++ {
		commands <- liveCommand{ctx: ctx, request: liveActionRequest{Action: "heal"}, reply: replies}
	}
	streamLiveZone(ctx, liveSource{address: server.Listener.Addr().String()}, func() liveDemand { return liveDemand{} }, func([]byte, []byte) {}, commands)
	if len(replies) != count {
		t.Fatalf("expected one action per delayed sample, received %d", len(replies))
	}
	for i := 0; i < count; i++ {
		if status := <-replies; status != "ok" {
			t.Fatalf("action %d failed: %s", i, status)
		}
	}
}

func TestLivePlayAcknowledgements(t *testing.T) {
	demands := []liveDemand{
		{snapshot: true},
		{snapshot: true, play: true},
		{snapshot: true, play: true, playBoot: liveControlToken},
		{snapshot: true, play: true, playBoot: liveControlToken},
		{snapshot: true},
	}
	server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
		defer conn.Close()
		var login any
		if websocket.JSON.Receive(conn, &login) != nil {
			return
		}
		websocket.Message.Send(conn, `{"method":"login","data":{"status":"Ok"}}`)
		active := true
		for i, want := range demands {
			var request struct {
				Method string
				Params struct {
					Play     bool
					PlayBoot *string `json:"play_boot"`
					Since    int
				}
			}
			if websocket.JSON.Receive(conn, &request) != nil {
				return
			}
			p := request.Params
			if request.Method != "get_live_positions" || p.Since != i || p.Play != want.play ||
				(p.PlayBoot != nil) != (want.playBoot != "") || (p.PlayBoot != nil && *p.PlayBoot != want.playBoot) {
				t.Errorf("unexpected position cursor or Play binding on sample %d", i)
			}
			frame := liveFrame{Status: "ok", Full: i == 0, Seq: uint32(i + 1), Rows: "[]", Removed: json.RawMessage("[]")}
			// No acknowledgement from an older zone, then an active one,
			// then an expired grant and a map alone. No actor moved.
			if i == 2 || i == 3 {
				active = i == 2
				frame.PlayActive = &active
			}
			websocket.JSON.Send(conn, map[string]any{"method": "get_live_positions", "data": frame})
		}
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	samples, received := 0, 0
	streamLiveZone(ctx, liveSource{address: server.Listener.Addr().String()}, func() liveDemand {
		samples++
		if samples > len(demands) {
			return liveDemand{}
		}
		return demands[samples-1]
	}, func(data, fresh []byte) {
		if data == nil && fresh == nil {
			return
		}
		received++
		for _, bytes := range [][]byte{data, fresh} {
			var frame liveFrame
			if err := json.Unmarshal(bytes, &frame); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if strings.Contains(string(bytes), liveControlToken) || strings.Contains(string(bytes), "play_boot") {
				t.Fatal("relayed a private Play binding")
			}
			if (frame.PlayActive != nil) != demands[received-1].play || (frame.PlayActive != nil && *frame.PlayActive != (received == 3)) {
				t.Fatalf("sample %d: %s", received, bytes)
			}
		}
	}, nil)
	if received != len(demands) {
		t.Fatalf("received %d Play transitions", received)
	}
}

func TestLiveSnapshotJoinKeepsCursor(t *testing.T) {
	const actor = `[8,1,0,0,0,0,"Rat",55,66,36,2,1,6,3.75,9,10,3,1]`
	server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
		defer conn.Close()
		var login any
		if websocket.JSON.Receive(conn, &login) != nil {
			return
		}
		websocket.Message.Send(conn, `{"method":"login","data":{"status":"Ok"}}`)
		for i, rows := range []string{"[" + actor + "]", "[[8,7,6,5,4]]", "[]", "[]"} {
			var request struct {
				Params struct {
					Since  int
					Combat bool
				}
			}
			if websocket.JSON.Receive(conn, &request) != nil {
				return
			}
			if !request.Params.Combat {
				t.Error("shared stream did not request combat updates")
			}
			if request.Params.Since != i {
				t.Errorf("request %d used cursor %d", i+1, request.Params.Since)
			}
			status := "ok"
			if i == 3 {
				status = "disabled"
			}
			websocket.JSON.Send(conn, map[string]any{"method": "get_live_positions", "data": liveFrame{Status: status, Full: i == 0, Seq: uint32(i + 1), Rows: rows, Removed: json.RawMessage("[]")}})
		}
	}))
	defer server.Close()
	read := func(stream <-chan []byte) liveFrame {
		t.Helper()
		var frame liveFrame
		select {
		case data := <-stream:
			if json.Unmarshal(data, &frame) != nil {
				t.Fatalf("bad frame %q", data)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("waiting for live frame")
		}
		return frame
	}
	var hub liveHub
	source := liveSource{address: server.Listener.Addr().String()}
	// Keep the two joins at their intended sample boundaries even when
	// the test goroutine is descheduled for more than one interval.
	joined := make(chan struct{}, 2)
	first, leave := hub.join(source, false, func(ctx context.Context, src liveSource, waiting func() liveDemand, publish func([]byte, []byte), commands <-chan liveCommand) {
		sample := 0
		streamLiveZone(ctx, src, func() liveDemand {
			sample++
			if sample == 2 || sample == 3 {
				select {
				case <-ctx.Done():
					return liveDemand{}
				case <-joined:
				}
			}
			return waiting()
		}, publish, commands)
	})
	defer leave()
	if got := read(first); !got.Full || got.Seq != 1 {
		t.Fatal(got)
	}
	second, leaveSecond := hub.join(source, false, streamLiveZone)
	defer leaveSecond()
	joined <- struct{}{}
	if got := read(first); got.Full || got.Seq != 2 || string(got.Changes) != "[[8,7,6,5,4]]" {
		t.Fatal(got)
	}
	moved := "[" + strings.Replace(actor, "0,0,0,0", "7,6,5,4", 1) + "]"
	if got := read(second); !got.Full || got.Seq != 2 || string(got.Changes) != moved {
		t.Fatal(got)
	}
	third, leaveThird := hub.join(source, false, streamLiveZone)
	defer leaveThird()
	joined <- struct{}{}
	if got := read(third); !got.Full || got.Seq != 3 || string(got.Changes) != moved {
		t.Fatal(got)
	}
	for _, stream := range []<-chan []byte{first, second, third} {
		got := read(stream)
		// A scheduling pause can make the idle third sample a heartbeat.
		// Existing viewers may get that empty delta, never a full snapshot.
		if stream != third && got.Status == "ok" && got.Seq == 3 && !got.Full &&
			string(got.Changes) == "[]" && string(got.Removed) == "[]" {
			got = read(stream)
		}
		if got.Status != "disabled" {
			t.Fatalf("unexpected rebroadcast: %+v", got)
		}
	}
}

func BenchmarkLiveSnapshot(b *testing.B) {
	for _, size := range []struct{ total, moving int }{{1000, 50}, {3000, 3000}} {
		b.Run(fmt.Sprintf("%d-%d-moving", size.total, size.moving), func(b *testing.B) {
			var all, moving []string
			for id := 1; id <= size.total; id++ {
				all = append(all, fmt.Sprintf(`[%d,1,19.5,-235,3.75,256,"guard %04d",55,66,54,2,1,6,3.75,9,10,3]`, id, id))
				if id <= size.moving {
					moving = append(moving, fmt.Sprintf("[%d,31.5,-235.55,12.75,133.25]", id))
				}
			}
			full := liveFrame{Status: "ok", Full: true, Seq: 1, Changes: json.RawMessage("[" + strings.Join(all, ",") + "]"), Removed: json.RawMessage("[]")}
			delta := liveFrame{Status: "ok", Seq: 2, Changes: json.RawMessage("[" + strings.Join(moving, ",") + "]"), Removed: json.RawMessage("[]")}
			var state liveSnapshot
			if !state.apply(full) || !state.apply(delta) {
				b.Fatal("could not seed live snapshot")
			}
			b.Run("relay", func(b *testing.B) {
				b.ReportAllocs()
				for i := 0; i < b.N; i++ {
					if _, err := encodeLiveFrame(delta); err != nil {
						b.Fatal(err)
					}
				}
			})
			b.Run("apply", func(b *testing.B) {
				b.ReportAllocs()
				for i := 0; i < b.N; i++ {
					if !state.apply(delta) {
						b.Fatal("delta rejected")
					}
				}
			})
			b.Run("join", func(b *testing.B) {
				b.ReportAllocs()
				for i := 0; i < b.N; i++ {
					if _, err := state.full(delta.Seq); err != nil {
						b.Fatal(err)
					}
				}
			})
			b.Run("replace", func(b *testing.B) {
				b.ReportAllocs()
				for i := 0; i < b.N; i++ {
					if !state.apply(full) {
						b.Fatal("replacement rejected")
					}
				}
			})
		})
	}
}
