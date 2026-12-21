package eqemuserver

import (
	"sync"
	"time"

	"golang.org/x/time/rate"
)

const (
	liveDiscovery = iota
	liveStreams
	liveCommands
	liveZoneStarts
	liveZoneControls
	liveZoneChecks
	liveZoneKeeps
	liveClasses
)

const (
	liveAccountLimit = 4096
	liveAccountIdle  = 30 * time.Second
)

type liveBudget struct {
	concurrent int
	perSecond  rate.Limit
	burst      int
}

// Limit both outstanding work and starts. Discovery includes the scene
// preflight, atlas, instance list and inspections. Busy requests must leave
// room for stream renewals, including several viewers in local mode.
var liveBudgets = [liveClasses]struct{ account, global liveBudget }{
	liveDiscovery: {liveBudget{8, 6, 24}, liveBudget{32, 24, 64}},
	liveStreams:   {liveBudget{16, 4, 16}, liveBudget{256, 16, 64}},
	liveCommands:  {liveBudget{2, 5, 8}, liveBudget{16, 16, 24}},
	// Serialize explicit boots for the single configured World. Give each
	// operator one attempt per five seconds, independent of ordinary GM actions.
	liveZoneStarts: {liveBudget{1, rate.Every(5 * time.Second), 1}, liveBudget{1, 1, 2}},
	// A start must leave room for a subsequent explicit stop or restart.
	// Status refreshes and active hold renewals cannot exhaust either budget.
	liveZoneControls: {liveBudget{1, 1, 2}, liveBudget{1, 2, 4}},
	liveZoneChecks:   {liveBudget{2, 2, 4}, liveBudget{8, 8, 16}},
	liveZoneKeeps:    {liveBudget{2, 1, 3}, liveBudget{8, 4, 8}},
}

type liveQuota struct {
	active [liveClasses]int
	starts [liveClasses]*rate.Limiter
	last   time.Time
}

func (q *liveQuota) available(class int, budget liveBudget, now time.Time) bool {
	return q.active[class] < budget.concurrent &&
		(q.starts[class] == nil || q.starts[class].TokensAt(now) >= 1)
}

func (q *liveQuota) start(class int, budget liveBudget, now time.Time) {
	if q.starts[class] == nil {
		q.starts[class] = rate.NewLimiter(budget.perSecond, budget.burst)
	}
	// Both quotas were checked under the same lock at this instant.
	q.starts[class].AllowN(now, 1)
	q.active[class]++
	q.last = now
}

type liveLimits struct {
	mu       sync.Mutex
	global   liveQuota
	accounts map[uint]*liveQuota
	sweep    time.Time
}

// Charge only admitted requests, before any rule, World or audit work.
// The caller holds the slot for the HTTP request, including the entire
// lifetime of a stream. Anonymous viewers share account zero.
func (l *liveLimits) acquire(userID uint, action string) (func(), bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.acquireLocked(userID, action, time.Now())
}

func (l *liveLimits) acquireLocked(userID uint, action string, now time.Time) (func(), bool) {
	var class int
	switch action {
	case "check", "instances", "inspect", "atlas":
		class = liveDiscovery
	case "stream":
		class = liveStreams
	case "command":
		class = liveCommands
	case "zone-start":
		class = liveZoneStarts
	case "zone-control":
		class = liveZoneControls
	case "zone-status":
		class = liveZoneChecks
	case "zone-keep":
		class = liveZoneKeeps
	default:
		return nil, false
	}
	// Start and control have separate rate limits but share one World.
	// A restart owns its slot through both stop and the single new boot.
	if (class == liveZoneStarts || class == liveZoneControls) &&
		(l.global.active[liveZoneStarts] != 0 || l.global.active[liveZoneControls] != 0) {
		return nil, false
	}

	if l.accounts == nil {
		l.accounts = make(map[uint]*liveQuota)
	}
	if !now.Before(l.sweep) {
		for id, q := range l.accounts {
			if q.active == [liveClasses]int{} && now.Sub(q.last) >= liveAccountIdle {
				delete(l.accounts, id)
			}
		}
		l.sweep = now.Add(liveAccountIdle / 2)
	}
	b := liveBudgets[class]
	if !l.global.available(class, b.global, now) {
		return nil, false
	}
	q := l.accounts[userID]
	if q == nil {
		if len(l.accounts) >= liveAccountLimit {
			return nil, false
		}
		q = &liveQuota{}
		l.accounts[userID] = q
	}
	if !q.available(class, b.account, now) {
		return nil, false
	}
	q.start(class, b.account, now)
	l.global.start(class, b.global, now)
	return sync.OnceFunc(func() {
		l.mu.Lock()
		q.active[class]--
		l.global.active[class]--
		l.mu.Unlock()
	}), true
}
