package controllers

import (
	"github.com/EQEmuTools/spire/internal/models"
	"testing"
)

func TestSpawnArchive(t *testing.T) {
	var a spawnArchive
	owner := spawnOwner{1, 2}
	key := a.add(owner, models.Spawn2{ID: 77})
	for _, other := range []spawnOwner{{1, 3}, {2, 2}} {
		if _, ok := a.take(other, key); ok {
			t.Fatal("wrong owner")
		}
	}
	if row, ok := a.take(owner, key); !ok || row.ID != 77 {
		t.Fatal("missing original row")
	}
	if _, ok := a.take(owner, key); ok {
		t.Fatal("concurrent restore")
	}
	a.release(key, false)
	if _, ok := a.take(owner, key); !ok {
		t.Fatal("failed transaction should permit retry")
	}
	a.release(key, true)
	if _, ok := a.take(owner, key); ok {
		t.Fatal("reused receipt")
	}
}
