package database

import (
	"sync"
	"testing"

	"github.com/EQEmuTools/spire/internal/models"
	gocache "github.com/patrickmn/go-cache"
	"gorm.io/gorm"
)

func TestBoundDatabaseUsesAuthorizedSnapshot(t *testing.T) {
	a, b := &gorm.DB{}, &gorm.DB{}
	user := models.User{ID: 2}
	conn := models.UserServerDatabaseConnection{
		ID: 1, UserId: 2, Active: 1, ServerDatabaseConnectionId: 17,
		ServerDatabaseConnection: models.ServerDatabaseConnection{ID: 17},
	}
	cache := gocache.New(gocache.NoExpiration, 0)
	cache.Set("active-connection-2", uint(18), gocache.NoExpiration)
	cache.Set("active-connection-2-eqemu_content", uint(18), gocache.NoExpiration)
	d := &Resolver{connections: NewConnections(nil, b, nil), cache: cache,
		remoteDatabases: map[string]map[uint]*gorm.DB{connectionTypeContent: {17: a, 18: b}}}
	if d.BoundDatabase(models.Zone{}, user, conn) != a {
		t.Fatal("attempted to use the newly active database")
	}
	if id, _ := cache.Get("active-connection-2"); id != uint(18) {
		t.Fatal("restored stale active connection")
	}
	if d.BoundDatabase(models.Zone{}, models.User{ID: 3}, conn) != nil {
		t.Fatal("accepted a different user")
	}
	conn.ServerDatabaseConnection.ID = 18
	if d.BoundDatabase(models.Zone{}, user, conn) != nil {
		t.Fatal("accepted a mismatched association")
	}
	conn.ServerDatabaseConnection.ID = 17
	conn.Active = 0
	if d.BoundDatabase(models.Zone{}, user, conn) != nil {
		t.Fatal("accepted an inactive association")
	}

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 100; i++ {
			d.connectionSnapshot()
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 100; i++ {
			d.PurgeDatabaseConnections()
		}
	}()
	wg.Wait()
	if len(d.connectionSnapshot()) != 0 {
		t.Fatal("purged connection still present")
	}
}
