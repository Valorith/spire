package eqemuserver

import (
	"sync"
	"testing"
	"time"
)

func admitLiveAt(t *testing.T, l *liveLimits, now time.Time, user uint, action string, want bool) func() {
	t.Helper()
	l.mu.Lock()
	release, ok := l.acquireLocked(user, action, now)
	l.mu.Unlock()
	if ok != want || (release != nil) != want {
		t.Fatalf("%s for account %d: admitted=%v release=%v, want %v", action, user, ok, release != nil, want)
	}
	return release
}

func TestLiveAdmissionLocalViewers(t *testing.T) {
	var l liveLimits
	now := time.Unix(1, 0)
	admitLiveAt(t, &l, now, 0, "invalid", false)
	for _, action := range []string{"check", "instances"} {
		var releases []func()
		for range 8 {
			releases = append(releases, admitLiveAt(t, &l, now, 0, action, true))
		}
		for _, release := range releases {
			release()
		}
	}
	var viewers [8]func()
	for i := range viewers {
		viewers[i] = admitLiveAt(t, &l, now, 0, "stream", true)
	}
	admitLiveAt(t, &l, now, 0, "command", true)()
	// Renew all eight views together after the lease expires.
	for _, leave := range viewers {
		leave()
		defer admitLiveAt(t, &l, now.Add(2*time.Minute), 0, "stream", true)()
	}
}

func TestLiveAdmissionConcurrency(t *testing.T) {
	for class, action := range []string{"instances", "stream", "command", "zone-start", "zone-control", "zone-status", "zone-keep"} {
		t.Run(action, func(t *testing.T) {
			var l liveLimits
			now := time.Unix(1, 0)
			b := liveBudgets[class]
			var releases []func()
			for i := range b.global.concurrent {
				// Hold requests across multiple sweeps so the concurrency
				// limits are tested independently of the start rate.
				user := uint(1 + i/b.account.concurrent)
				release := admitLiveAt(t, &l, now, user, action, true)
				releases = append(releases, release)
				now = now.Add(time.Second)
				if i+1 == b.account.concurrent {
					admitLiveAt(t, &l, now, user, action, false)
					if class == liveDiscovery {
						admitLiveAt(t, &l, now, user, "check", false)
						admitLiveAt(t, &l, now, user, "atlas", false)
					}
				}
			}
			admitLiveAt(t, &l, now, 999, action, false)
			releases[0]()
			releases[0]()
			defer admitLiveAt(t, &l, now, 999, action, true)()
			admitLiveAt(t, &l, now, 1000, action, false)
			for _, release := range releases[1:] {
				release()
			}
		})
	}
}

func TestLiveAdmissionStartRates(t *testing.T) {
	for class, action := range []string{"check", "stream", "command", "zone-start", "zone-control", "zone-status", "zone-keep"} {
		t.Run(action, func(t *testing.T) {
			var l liveLimits
			now := time.Unix(1, 0)
			b := liveBudgets[class]
			for range b.account.burst {
				admitLiveAt(t, &l, now, 1, action, true)()
			}
			// Rejected requests must leave the global allowance intact.
			for range b.global.burst {
				admitLiveAt(t, &l, now, 1, action, false)
			}
			for i := b.account.burst; i < b.global.burst; i++ {
				admitLiveAt(t, &l, now, uint(i+2), action, true)()
			}
			admitLiveAt(t, &l, now, 999, action, false)
			if l.accounts[999] != nil {
				t.Fatal("rejected request retained a new account")
			}
			other := "stream"
			if action == "stream" {
				other = "command"
			}
			admitLiveAt(t, &l, now, 1, other, true)()
			refill := time.Second
			if class == liveZoneStarts {
				refill = 5 * time.Second
				admitLiveAt(t, &l, now.Add(refill-time.Millisecond), 1, action, false)
			}
			admitLiveAt(t, &l, now.Add(refill), 1, action, true)()
		})
	}
}

func TestLiveZoneControlAdmission(t *testing.T) {
	var l liveLimits
	now := time.Unix(1, 0)
	start := admitLiveAt(t, &l, now, 1, "zone-start", true)
	admitLiveAt(t, &l, now, 2, "zone-control", false)
	start()
	for range liveBudgets[liveZoneChecks].account.burst {
		admitLiveAt(t, &l, now, 1, "zone-status", true)()
	}
	admitLiveAt(t, &l, now, 1, "zone-status", false)
	admitLiveAt(t, &l, now, 1, "zone-keep", true)()
	control := admitLiveAt(t, &l, now, 1, "zone-control", true)
	admitLiveAt(t, &l, now, 2, "zone-start", false)
	admitLiveAt(t, &l, now, 2, "zone-control", false)
	control()
	admitLiveAt(t, &l, now, 2, "zone-start", true)()
}

func TestLiveAdmissionPrunesIdleAccounts(t *testing.T) {
	var l liveLimits
	now := time.Unix(1, 0)
	release := admitLiveAt(t, &l, now, 0, "stream", true)
	for id := 1; id < liveAccountLimit; id++ {
		l.accounts[uint(id)] = &liveQuota{last: now}
	}
	admitLiveAt(t, &l, now, liveAccountLimit, "check", false)
	admitLiveAt(t, &l, now, 0, "check", true)()
	now = now.Add(liveAccountIdle)
	admitLiveAt(t, &l, now, liveAccountLimit, "check", true)()
	if len(l.accounts) != 2 || l.accounts[0] == nil {
		t.Fatal("idle sweep retained unused entries or dropped a live viewer")
	}
	release()
	admitLiveAt(t, &l, now.Add(liveAccountIdle), 1, "check", true)()
	if len(l.accounts) != 1 {
		t.Fatal("closed stream retained its account")
	}
}

func TestLiveAdmissionConcurrentStarts(t *testing.T) {
	var l liveLimits
	const attempts = 64
	results := make(chan func(), attempts)
	for range attempts {
		go func() {
			release, _ := l.acquire(1, "stream")
			results <- release
		}()
	}
	var releases []func()
	for range attempts {
		if release := <-results; release != nil {
			releases = append(releases, release)
		}
	}
	if len(releases) != liveBudgets[liveStreams].account.concurrent {
		t.Fatalf("admitted %d simultaneous streams", len(releases))
	}
	var wg sync.WaitGroup
	for _, release := range releases {
		wg.Add(1)
		go func() {
			defer wg.Done()
			release()
		}()
	}
	wg.Wait()
	if l.global.active[liveStreams] != 0 || l.accounts[1].active[liveStreams] != 0 {
		t.Fatal("released streams retained slots")
	}
}

func BenchmarkLiveAdmission(b *testing.B) {
	b.Run("admitted", func(b *testing.B) {
		var l liveLimits
		now := time.Unix(1, 0)
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			// Simulate a steady ten starts per second across eight viewers.
			now = now.Add(100 * time.Millisecond)
			l.mu.Lock()
			release, ok := l.acquireLocked(uint(i%8), "stream", now)
			l.mu.Unlock()
			if !ok {
				b.Fatal("unexpected rejection")
			}
			release()
		}
	})
	b.Run("saturated", func(b *testing.B) {
		var l liveLimits
		for range liveBudgets[liveCommands].account.concurrent {
			release, _ := l.acquire(1, "command")
			defer release()
		}
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			if _, ok := l.acquire(1, "command"); ok {
				b.Fatal("expected rejection")
			}
		}
	})
}
