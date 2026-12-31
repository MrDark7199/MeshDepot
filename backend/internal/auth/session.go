package auth

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"meshdepot/internal/dbutil"
	"net/http"
	"sync"
	"time"

	"meshdepot/internal/safego"
)

// sessionCookie keeps the name of the previous PHP session.
const sessionCookie = "PHPSESSID"

// Persistent sessions ("stay logged in") last a long time and slide on activity;
// temporary ones are a browser session cookie with a short idle timeout.
const (
	lifetimePersistent = 365 * 24 * time.Hour
	lifetimeTemporary  = 24 * time.Hour
	// persistThreshold limits DB writes during the sliding renewal: the expiry only
	// moves when it would move by more than this.
	persistThreshold = 5 * time.Minute
)

type sessionData struct {
	userID     int
	expires    time.Time
	persistent bool
	// sso: signed in through the provider, whose part a second factor is.
	sso     bool
	created time.Time
}

// freshSession is how long a sign-in counts as proof that its owner is still
// the one at the keyboard.
const freshSession = 10 * time.Minute

func (session sessionData) fresh() bool { return time.Since(session.created) < freshSession }

// SessionManager stores sessions in SQLite and so survives restarts, with an
// in-memory map as a cache in front.
type SessionManager struct {
	mutex    sync.Mutex
	db       *sql.DB
	sessions map[string]sessionData
	// endings counts how often sessions were ended. What was read from the DB
	// before the last time may be one of them.
	endings uint64
	secure  bool
}

// NewSessionManager: secure=true sets the Secure flag on the cookie.
func NewSessionManager(db *sql.DB, secure bool) *SessionManager {
	manager := &SessionManager{db: db, sessions: make(map[string]sessionData), secure: secure}
	safego.Go("session-sweeper", manager.sweep)
	return manager
}

func newID() string {
	randomBytes := make([]byte, 32)
	_, _ = rand.Read(randomBytes)
	return hex.EncodeToString(randomBytes)
}

// StartForUser persists a fresh session and sets the cookie. remember=true is a
// long-lived session, otherwise a browser session cookie.
func (manager *SessionManager) StartForUser(responseWriter http.ResponseWriter, userID int, remember bool) {
	manager.start(responseWriter, userID, remember, false)
}

// StartAfterSSO is StartForUser for a sign-in the provider vouched for.
func (manager *SessionManager) StartAfterSSO(responseWriter http.ResponseWriter, userID int, remember bool) {
	manager.start(responseWriter, userID, remember, true)
}

// Renew ends every session of a user and issues a new one on this response,
// which stays what the current one was: signed in by itself or by the provider.
func (manager *SessionManager) Renew(responseWriter http.ResponseWriter, request *http.Request, userID int) {
	current, _ := manager.lookup(request)
	manager.DeleteAllForUser(userID)
	manager.start(responseWriter, userID, false, current.sso)
}

func (manager *SessionManager) start(responseWriter http.ResponseWriter, userID int, remember, sso bool) {
	id := newID()
	lifetime := lifetimeTemporary
	if remember {
		lifetime = lifetimePersistent
	}
	now := time.Now()
	expiresAt := now.Add(lifetime)

	manager.mutex.Lock()
	before := manager.endings
	manager.mutex.Unlock()
	dbutil.ExecLogged(manager.db,
		"INSERT INTO sessions (id, user_id, persistent, expires_at, sso, created_at) VALUES (?, ?, ?, ?, ?, ?)",
		id, userID, boolInt(remember), formatDBTime(expiresAt), boolInt(sso), formatDBTime(now),
	)
	manager.mutex.Lock()
	// Otherwise it may have been ended already, and the DB is asked on its first use.
	if manager.endings == before {
		manager.sessions[id] = sessionData{userID: userID, expires: expiresAt, persistent: remember, sso: sso, created: now}
	}
	manager.mutex.Unlock()

	cookie := &http.Cookie{
		Name:     sessionCookie,
		Value:    id,
		Path:     "/",
		HttpOnly: true,
		Secure:   manager.secure,
		SameSite: http.SameSiteStrictMode,
	}
	// Only persistent sessions get a Max-Age.
	if remember {
		cookie.MaxAge = int(lifetime.Seconds())
	}
	http.SetCookie(responseWriter, cookie)
}

// UserID returns the account a request is signed in to.
func (manager *SessionManager) UserID(request *http.Request) (int, bool) {
	session, ok := manager.lookup(request)
	return session.userID, ok
}

// lookup reloads from the DB on a cache miss, after a restart for instance.
func (manager *SessionManager) lookup(request *http.Request) (sessionData, bool) {
	cookie, failure := request.Cookie(sessionCookie)
	if failure != nil {
		return sessionData{}, false
	}
	id := cookie.Value

	manager.mutex.Lock()
	session, ok := manager.sessions[id]
	manager.mutex.Unlock()
	if !ok {
		session, ok = manager.reload(id)
		if !ok {
			return sessionData{}, false
		}
	}

	if time.Now().After(session.expires) {
		manager.remove(id)
		return sessionData{}, false
	}

	// Sliding renewal - write the DB only on meaningful progress.
	lifetime := lifetimeTemporary
	if session.persistent {
		lifetime = lifetimePersistent
	}
	newExpiry := time.Now().Add(lifetime)
	if newExpiry.Sub(session.expires) > persistThreshold {
		session.expires = newExpiry
		manager.mutex.Lock()
		// Not put back if it was ended in the meantime.
		if _, alive := manager.sessions[id]; alive {
			manager.sessions[id] = session
		}
		manager.mutex.Unlock()
		dbutil.ExecLogged(manager.db, "UPDATE sessions SET expires_at=? WHERE id=?", formatDBTime(newExpiry), id)
	}
	return session, true
}

// reload puts a session from the DB into the cache, but never one that was ended
// while it was being read: it would go on working from there. The lock is not
// held during the query, since whoever has the only connection may want it.
func (manager *SessionManager) reload(id string) (sessionData, bool) {
	for {
		manager.mutex.Lock()
		before := manager.endings
		manager.mutex.Unlock()
		session, ok := manager.loadFromDB(id)
		if !ok {
			return sessionData{}, false
		}
		manager.mutex.Lock()
		current := manager.endings == before
		if current {
			manager.sessions[id] = session
		}
		manager.mutex.Unlock()
		if current {
			return session, true
		}
	}
}

func (manager *SessionManager) loadFromDB(id string) (sessionData, bool) {
	var userID, persistent, sso int
	var expiresRaw, createdRaw string
	if failure := manager.db.QueryRow(
		"SELECT user_id, persistent, expires_at, sso, created_at FROM sessions WHERE id=?", id,
	).Scan(&userID, &persistent, &expiresRaw, &sso, &createdRaw); failure != nil {
		return sessionData{}, false
	}
	expiresAt, ok := parseDBTime(expiresRaw)
	if !ok {
		return sessionData{}, false
	}
	// Unreadable leaves the zero time, which counts as long ago.
	created, _ := parseDBTime(createdRaw)
	return sessionData{userID: userID, expires: expiresAt, persistent: persistent == 1, sso: sso == 1, created: created}, true
}

func (manager *SessionManager) remove(id string) {
	// The DB first: until then a request could load it again.
	dbutil.ExecLogged(manager.db, "DELETE FROM sessions WHERE id=?", id)
	manager.mutex.Lock()
	manager.endings++
	delete(manager.sessions, id)
	manager.mutex.Unlock()
}

func (manager *SessionManager) Destroy(responseWriter http.ResponseWriter, request *http.Request) {
	if cookie, failure := request.Cookie(sessionCookie); failure == nil {
		manager.remove(cookie.Value)
	}
	http.SetCookie(responseWriter, &http.Cookie{
		Name: sessionCookie, Value: "", Path: "/", HttpOnly: true,
		Secure: manager.secure, SameSite: http.SameSiteStrictMode, MaxAge: -1,
	})
}

// DeleteAllForUser invalidates every session of a user in cache and DB, so none
// survives a deactivation, deletion or password change.
func (manager *SessionManager) DeleteAllForUser(userID int) {
	dbutil.ExecLogged(manager.db, "DELETE FROM sessions WHERE user_id = ?", userID)
	manager.mutex.Lock()
	manager.endings++
	for id, session := range manager.sessions {
		if session.userID == userID {
			delete(manager.sessions, id)
		}
	}
	manager.mutex.Unlock()
}

func (manager *SessionManager) sweep() {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for range ticker.C {
		now := time.Now()
		dbutil.ExecLogged(manager.db, "DELETE FROM sessions WHERE expires_at < ?", formatDBTime(now))
		manager.mutex.Lock()
		for id, session := range manager.sessions {
			if now.After(session.expires) {
				delete(manager.sessions, id)
			}
		}
		manager.mutex.Unlock()
	}
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

// sqliteTimeLayout is the format every other time column uses.
// sessions.expires_at was written as RFC3339, so a datetime() comparison across
// both formats silently produced wrong results.
const sqliteTimeLayout = "2006-01-02 15:04:05"

func formatDBTime(moment time.Time) string {
	return moment.UTC().Format(sqliteTimeLayout)
}

// parseDBTime still accepts RFC3339, so rows written before the format change
// stay readable.
func parseDBTime(raw string) (time.Time, bool) {
	if moment, failure := time.Parse(sqliteTimeLayout, raw); failure == nil {
		return moment.UTC(), true
	}
	if moment, failure := time.Parse(time.RFC3339, raw); failure == nil {
		return moment.UTC(), true
	}
	return time.Time{}, false
}
