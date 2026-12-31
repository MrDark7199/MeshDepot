package auth

import (
	"sync"
	"testing"
	"time"
)

// A request that loads a session while it is being ended must not put it back
// into the cache, where it would go on working.
func TestASessionEndedWhileItIsLoadedStaysEnded(t *testing.T) {
	manager, userID := newTestSessionManager(t)
	for round := range 30 {
		// Only in the DB, so that the request has to load it.
		id := newID()
		if _, failure := manager.db.Exec("INSERT INTO sessions (id, user_id, persistent, expires_at) VALUES (?, ?, 0, datetime('now', '+1 day'))", id, userID); failure != nil {
			t.Fatal(failure)
		}
		// With the only connection taken both wait for it, and get it in either order.
		transaction, failure := manager.db.Begin()
		if failure != nil {
			t.Fatal(failure)
		}
		var running sync.WaitGroup
		running.Go(func() { manager.lookup(requestWithSession(id)) })
		running.Go(func() {
			if round%2 == 0 {
				manager.DeleteAllForUser(userID)
			} else {
				manager.remove(id)
			}
		})
		time.Sleep(5 * time.Millisecond)
		transaction.Rollback()
		running.Wait()
		if _, ok := manager.lookup(requestWithSession(id)); ok {
			t.Fatalf("round %d: the session still works", round)
		}
	}
}
