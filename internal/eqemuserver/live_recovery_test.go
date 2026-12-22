package eqemuserver

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
)

func TestLiveDeniedSeparatesAFailedLookup(t *testing.T) {
	for _, failed := range []bool{false, true} {
		rec := httptest.NewRecorder()
		c := echo.New().NewContext(httptest.NewRequest(http.MethodGet, "/", nil), rec)
		c.Set(liveAccessFailed, failed)
		if err := liveResponse(c, liveDenied(c)); err != nil {
			t.Fatal(err)
		}
		want := http.StatusOK
		if failed {
			want = http.StatusServiceUnavailable
		}
		if rec.Code != want {
			t.Fatalf("failed=%v: got %d, want %d", failed, rec.Code, want)
		}
	}
}

// A renewing viewer rejoins the same zone connection. Any other departure
// still closes it at once.
func TestLiveRenewalKeepsTheFeed(t *testing.T) {
	source := liveSource{liveZone: liveZone{Zone: 4}, address: "127.0.0.1:7000"}
	starts := make(chan context.Context, 4)
	run := func(ctx context.Context, _ liveSource, _ func() liveDemand, publish func([]byte, []byte), _ <-chan liveCommand) {
		starts <- ctx
		<-ctx.Done()
	}
	var hub liveHub
	frames, leave, _ := hub.joinViewer(source, false, "", run)
	feed := <-starts
	hub.keepForRenewal(source, frames)
	leave()
	if feed.Err() != nil {
		t.Fatal("the feed closed during a renewal")
	}
	_, leave, _ = hub.joinViewer(source, false, "", run)
	time.Sleep(liveRenewalGrace + 200*time.Millisecond)
	if feed.Err() != nil || len(starts) != 0 {
		t.Fatal("the renewed viewer did not keep its feed")
	}
	leave()
	if feed.Err() == nil {
		t.Fatal("the feed outlived its last viewer")
	}

	frames, leave, _ = hub.joinViewer(source, false, "", run)
	feed = <-starts
	hub.keepForRenewal(source, frames)
	leave()
	select {
	case <-feed.Done():
	case <-time.After(liveRenewalGrace + time.Second):
		t.Fatal("an abandoned renewal leaked its feed")
	}
}
