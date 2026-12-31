package auth

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"meshdepot/internal/crypto"
	"meshdepot/internal/httpx"
)

type Auth struct {
	db       *sql.DB
	crypto   *crypto.Crypto
	sessions *SessionManager
	limiter  *rateLimiter
	pending  *ttlStore // totp_pending:{token} -> pendingSignIn, passkey_login:{token} -> challenge
	setup    *ttlStore // totp_setup:{userID}  -> secret, passkey_setup:{userID} -> challenge
	used     *ttlStore // totp_used:{userID}:{code} -> "1"
	// PasswordLoginAllowed says whether members may sign in with a password while
	// single sign-on is on. Administrators always may: somebody has to get in when
	// the provider is down. nil allows everyone.
	PasswordLoginAllowed func() bool
	secureCookies        bool
}

func New(db *sql.DB, cryptoHelper *crypto.Crypto, secureCookies bool) *Auth {
	return &Auth{
		db:       db,
		crypto:   cryptoHelper,
		sessions: NewSessionManager(db, secureCookies),
		limiter:  newRateLimiter(),
		pending:  newTTLStore(),
		setup:    newTTLStore(),
		used:     newTTLStore(),

		secureCookies: secureCookies,
	}
}

func (service *Auth) Sessions() *SessionManager { return service.sessions }

type userRow struct {
	id         int
	publicID   string
	email      sql.NullString
	hash       string
	name       string
	admin      int
	language   sql.NullString
	mustChange int
	temporary  int // the password is one an administrator handed out
	avatarPath sql.NullString
	totpSecret sql.NullString
	state      string
	customCSS  string
	dateFormat string
	afterSSO   int
}

const userColumns = "id, COALESCE(public_id, ''), email, hash, name, admin, language, must_change_password, password_temporary, avatar_path, totp_secret, state, COALESCE(custom_css, ''), COALESCE(date_format, ''), second_factor_after_sso"

func scanUser(row interface{ Scan(...any) error }) (userRow, error) {
	var user userRow
	failure := row.Scan(&user.id, &user.publicID, &user.email, &user.hash, &user.name, &user.admin, &user.language, &user.mustChange, &user.temporary, &user.avatarPath, &user.totpSecret, &user.state, &user.customCSS, &user.dateFormat, &user.afterSSO)
	return user, failure
}

// maxLoginCandidates bounds the password checks one login attempt can cost.
const maxLoginCandidates = 5

// loadCandidates loads the accounts an identifier may name, compared
// case-insensitively - only the password must match exactly. An email match
// rules out every name match: names were never unique, and a member who set
// their name to someone else's address must not stand between that person and
// their account. Deactivated accounts come back too, so Login can tell their
// owner why they are refused.
func (service *Auth) loadCandidates(identifier string) ([]userRow, error) {
	candidates, failure := service.queryUsers(
		"SELECT "+userColumns+" FROM users WHERE email = ? COLLATE NOCASE ORDER BY id LIMIT ?",
		identifier, maxLoginCandidates)
	if failure != nil || len(candidates) > 0 {
		return candidates, failure
	}
	return service.queryUsers(
		"SELECT "+userColumns+" FROM users WHERE name = ? COLLATE NOCASE ORDER BY id LIMIT ?",
		identifier, maxLoginCandidates)
}

func (service *Auth) queryUsers(query string, args ...any) ([]userRow, error) {
	rows, failure := service.db.Query(query, args...)
	if failure != nil {
		return nil, failure
	}
	defer rows.Close()
	var users []userRow
	for rows.Next() {
		user, failure := scanUser(rows)
		if failure != nil {
			return nil, failure
		}
		users = append(users, user)
	}
	return users, rows.Err()
}

func (service *Auth) loadByID(id int) (userRow, error) {
	return scanUser(service.db.QueryRow(
		"SELECT "+userColumns+" FROM users WHERE id = ? AND state = 'active' LIMIT 1", id,
	))
}

// payload builds the user envelope for API responses.
func payload(user userRow) map[string]any {
	languageCode := "en"
	if user.language.Valid && user.language.String != "" {
		languageCode = user.language.String
	}
	var avatarURL any
	if user.avatarPath.Valid && user.avatarPath.String != "" {
		avatarURL = "/api/v1/users/" + user.publicID + "/avatar"
	}
	var email any
	if user.email.Valid {
		email = user.email.String
	}
	return map[string]any{
		"id":                   user.publicID,
		"name":                 user.name,
		"email":                email,
		"admin":                user.admin == 1,
		"must_change_password": user.mustChange == 1,
		"language":             languageCode,
		"avatar_url":           avatarURL,
		"totp_enabled":         user.hasTotp(),
		// Travels with the session so the browser can apply it before the first paint;
		// in localStorage alone it was lost on every reload and every other device.
		"custom_css": user.customCSS,
		// Travels with the session for the same reason: reading it after the first paint
		// would show one format and then swap it for another.
		"date_format": user.dateFormat,
	}
}

type loginBody struct {
	Email        string `json:"email"`
	Password     string `json:"password"`
	PendingToken string `json:"pending_token"`
	Code         string `json:"code"`
	Remember     bool   `json:"remember"`
}

// Login authenticates with identifier and password; with TOTP active it returns
// a pending_token instead of a session.
func (service *Auth) Login(responseWriter http.ResponseWriter, request *http.Request) {
	ip := httpx.ClientIP(request)
	var body loginBody
	_ = httpx.DecodeJSON(request, &body)
	identifier := strings.TrimSpace(body.Email)
	if identifier == "" || body.Password == "" {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.credentials_required")
		return
	}
	// Counted per name as well: signing in to an own account in between clears the
	// address, and must not buy new guesses at somebody else's password.
	nameKey := failureKey(ip, identifier)
	// Counted before the check, or attempts sent at the same time all get past it.
	allowed := service.limiter.Take(ip, rateLimitMax)
	if allowed && !service.limiter.Take(nameKey, rateLimitMax) {
		service.limiter.GiveBack(ip)
		allowed = false
	}
	if !allowed {
		httpx.Error(responseWriter, http.StatusTooManyRequests, "error.too_many_attempts")
		return
	}
	candidates, failure := service.loadCandidates(identifier)
	if failure != nil || len(candidates) == 0 {
		// Spend the same time as a real bcrypt check.
		VerifyDummyPassword(body.Password)
	}
	var user userRow
	matched := false
	for _, candidate := range candidates {
		// An account made by single sign-on has no password. Its check takes as long as
		// any other, so the time does not tell which accounts those are.
		if candidate.hash == "" {
			VerifyDummyPassword(body.Password)
			continue
		}
		if VerifyPassword(candidate.hash, body.Password) {
			user, matched = candidate, true
			break
		}
	}
	if failure != nil || !matched {
		httpx.Error(responseWriter, http.StatusUnauthorized, "error.invalid_credentials")
		return
	}
	service.limiter.GiveBack(ip)
	service.limiter.GiveBack(nameKey)
	// Only after the password checked out: "this account is deactivated" would
	// otherwise answer anyone who guesses a name, turning the login into a directory
	// of the members.
	if user.state != "active" {
		httpx.Error(responseWriter, http.StatusForbidden, "error.account_deactivated")
		return
	}
	// A temporary password is good either way: until it is replaced, single sign-on
	// is refused as well, and there would be no way in at all.
	if !service.ownSignInAllowed(user) && (user.mustChange != 1 || user.temporary != 1) {
		httpx.Error(responseWriter, http.StatusForbidden, "error.password_login_disabled")
		return
	}

	usable, ok := service.usableFactors(responseWriter, user)
	if !ok {
		return
	}
	if usable.any() {
		token := service.startSecondStep(pendingSignIn{UserID: user.id, Remember: body.Remember, Hash: user.hash})
		httpx.Success(responseWriter, map[string]any{
			"totp_required": true, "pending_token": token, "methods": usable.methods(),
		})
		return
	}
	service.finishSignIn(responseWriter, request, user, body.Remember, false)
}

// ownSignInAllowed reports whether the account may sign in without the single
// sign-on provider.
func (service *Auth) ownSignInAllowed(user userRow) bool {
	return user.admin == 1 || service.PasswordLoginAllowed == nil || service.PasswordLoginAllowed()
}

func failureKey(ip, identifier string) string { return ip + "|" + strings.ToLower(identifier) }

// finishSignIn issues the session once everything asked for was shown. Only
// here are the failures before it forgotten.
func (service *Auth) finishSignIn(responseWriter http.ResponseWriter, request *http.Request, user userRow, remember, sso bool) {
	ip := httpx.ClientIP(request)
	service.limiter.Clear(ip)
	service.limiter.Clear(failureKey(ip, user.name))
	if user.email.Valid {
		service.limiter.Clear(failureKey(ip, user.email.String))
	}
	if sso {
		service.sessions.StartAfterSSO(responseWriter, user.id, remember)
	} else {
		service.sessions.StartForUser(responseWriter, user.id, remember)
	}
	service.respondWithProfile(responseWriter, user, sso)
}

// SignIn issues a session for an account whose password was set just now.
func (service *Auth) SignIn(responseWriter http.ResponseWriter, request *http.Request, userID int, remember bool) {
	user, failure := service.loadByID(userID)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	service.finishSignIn(responseWriter, request, user, remember, false)
}

// respondWithProfile answers with the account, and whether it still owes a
// second factor.
func (service *Auth) respondWithProfile(responseWriter http.ResponseWriter, user userRow, sso bool) {
	owed, failure := service.owesSecondFactor(user, sso)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	profile := payload(user)
	profile["second_factor_setup_required"] = owed
	httpx.Success(responseWriter, profile)
}

func (service *Auth) TotpVerify(responseWriter http.ResponseWriter, request *http.Request) {
	var body loginBody
	_ = httpx.DecodeJSON(request, &body)
	code := strings.TrimSpace(body.Code)
	service.verifySecondStep(responseWriter, request, body, code != "", func(user userRow, policy Policy) (bool, string) {
		if !policy.Totp || !user.hasTotp() {
			return false, "error.invalid_credentials"
		}
		secret, readable := service.crypto.Decrypt(user.totpSecret.String, user.id)
		return readable && service.verifyTotp(secret, code, user.id), "error.totp_invalid"
	})
}

func (service *Auth) TotpSetup(responseWriter http.ResponseWriter, request *http.Request) {
	user, session, ok := service.settledSession(responseWriter, request)
	if !ok {
		return
	}
	policy, ok := service.loadPolicy(responseWriter)
	if !ok {
		return
	}
	if !policy.Totp {
		httpx.Error(responseWriter, http.StatusForbidden, "error.second_factor_method_off")
		return
	}
	var body loginBody
	_ = httpx.DecodeJSON(request, &body)
	if !service.confirmAdding(responseWriter, user, session, body.Password) {
		return
	}
	secret := generateTotpSecret()
	rawName := user.name
	if user.email.Valid && user.email.String != "" {
		rawName = user.email.String
	}
	label := rawurlencode("MeshDepot:" + rawName)
	uri := "otpauth://totp/" + label + "?secret=" + secret + "&issuer=MeshDepot&algorithm=SHA1&digits=6&period=30"
	service.setup.Set("totp_setup:"+itoa(user.id), secret, 600*time.Second)
	httpx.Success(responseWriter, map[string]any{"secret": secret, "uri": uri})
}

func (service *Auth) TotpEnable(responseWriter http.ResponseWriter, request *http.Request) {
	user, ok := service.currentUser(responseWriter, request)
	if !ok {
		return
	}
	var body loginBody
	_ = httpx.DecodeJSON(request, &body)
	code := strings.TrimSpace(body.Code)
	secret, ok := service.setup.Get("totp_setup:" + itoa(user.id))
	if !ok {
		httpx.Error(responseWriter, http.StatusBadRequest, "error.totp_setup_expired")
		return
	}
	if !service.verifyTotp(secret, code, user.id) {
		httpx.Error(responseWriter, http.StatusBadRequest, "error.totp_invalid")
		return
	}
	encrypted, failure := service.crypto.Encrypt(secret, user.id)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	// Without a password the only way in is the provider, so the code would never
	// be asked for unless it is after that.
	if _, failure := service.db.Exec(`UPDATE users SET totp_secret = ?,
		second_factor_after_sso = CASE WHEN hash = '' THEN 1 ELSE second_factor_after_sso END WHERE id = ?`, encrypted, user.id); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	service.setup.Del("totp_setup:" + itoa(user.id))
	service.respondWithNewCodes(responseWriter, user.id)
}

func (service *Auth) TotpDisable(responseWriter http.ResponseWriter, request *http.Request) {
	user, session, ok := service.settledSession(responseWriter, request)
	if !ok {
		return
	}
	var body loginBody
	_ = httpx.DecodeJSON(request, &body)
	if !service.confirmChange(responseWriter, user, session, body.Password) ||
		!service.guardLastFactor(responseWriter, user, session, func(left *factors) { left.totp = false }) {
		return
	}
	if _, failure := service.db.Exec("UPDATE users SET totp_secret = NULL WHERE id = ?", user.id); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	service.dropUselessCodes(user.id)
	httpx.SuccessMessage(responseWriter, nil, "Two-factor authentication disabled")
}

func (service *Auth) Logout(responseWriter http.ResponseWriter, request *http.Request) {
	service.sessions.Destroy(responseWriter, request)
	httpx.SuccessMessage(responseWriter, nil, "Logged out")
}

func (service *Auth) Me(responseWriter http.ResponseWriter, request *http.Request) {
	user, session, ok := service.currentSession(responseWriter, request)
	if !ok {
		return
	}
	service.respondWithProfile(responseWriter, user, session.sso)
}

type ctxKey int

const (
	userIDKey ctxKey = iota
	// publicIDKey carries the outward identifier alongside the numeric one. Both
	// come from the query the middleware already runs, so a handler can build a
	// storage path without a second lookup.
	publicIDKey
)

func (service *Auth) currentUser(responseWriter http.ResponseWriter, request *http.Request) (userRow, bool) {
	user, _, ok := service.settledSession(responseWriter, request)
	return user, ok
}

func (service *Auth) currentSession(responseWriter http.ResponseWriter, request *http.Request) (userRow, sessionData, bool) {
	session, ok := service.sessions.lookup(request)
	if !ok {
		httpx.Error(responseWriter, http.StatusUnauthorized, "error.unauthorized")
		return userRow{}, session, false
	}
	user, failure := service.loadByID(session.userID)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusUnauthorized, "error.unauthorized")
		return userRow{}, session, false
	}
	return user, session, true
}

// settledSession is currentSession for changing how the account signs in. As
// long as a new password is owed, whoever holds the temporary one could leave
// something behind that outlives it.
func (service *Auth) settledSession(responseWriter http.ResponseWriter, request *http.Request) (userRow, sessionData, bool) {
	user, session, ok := service.currentSession(responseWriter, request)
	if ok && user.mustChange == 1 {
		httpx.Error(responseWriter, http.StatusForbidden, "error.password_change_required")
		return userRow{}, session, false
	}
	return user, session, ok
}

// Require enforces a valid session and puts the user ID into the context.
func (service *Auth) Require(next http.Handler) http.Handler {
	return service.require(next, false)
}

func (service *Auth) RequireAdmin(next http.Handler) http.Handler {
	return service.require(next, true)
}

func (service *Auth) require(next http.Handler, adminOnly bool) http.Handler {
	return http.HandlerFunc(func(responseWriter http.ResponseWriter, request *http.Request) {
		session, ok := service.sessions.lookup(request)
		if !ok {
			httpx.Error(responseWriter, http.StatusUnauthorized, "error.unauthorized")
			return
		}
		// Re-checked on every request, or a valid cookie outlives the account it belongs
		// to.
		user, failure := service.loadByID(session.userID)
		if adminOnly && (failure != nil || user.admin != 1) {
			httpx.Error(responseWriter, http.StatusForbidden, "error.forbidden")
			return
		}
		if failure != nil {
			httpx.Error(responseWriter, http.StatusUnauthorized, "error.unauthorized")
			return
		}
		if !passwordChangeAllowed(request, user.mustChange) {
			httpx.Error(responseWriter, http.StatusForbidden, "error.password_change_required")
			return
		}
		// After the password, which comes first: setting it up is done under /auth,
		// which does not pass through here. An error reading the rules is no reason to
		// let the request through.
		if user.mustChange != 1 {
			owed, failure := service.owesSecondFactor(user, session.sso)
			if failure != nil {
				httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
				return
			}
			if owed {
				httpx.Error(responseWriter, http.StatusForbidden, "error.second_factor_setup_required")
				return
			}
		}
		serveAs(next, responseWriter, request, user.id, user.publicID)
	})
}

// passwordChangeAllowed reports whether a request may proceed while the account
// still owes a password change. The blocking modal only covers the screen, so
// every endpoint stayed usable for anyone who closed it or skipped the UI. Now
// nothing but setting the new password gets through.
func passwordChangeAllowed(request *http.Request, mustChange int) bool {
	if mustChange != 1 {
		return true
	}
	return strings.HasSuffix(request.URL.Path, "/force-password")
}

// serveAs hands the request on with its identity. That makes a copy of it, and
// Go removes the temporary files of an upload only for the original. Without
// this every large upload would stay in the temporary directory.
func serveAs(next http.Handler, responseWriter http.ResponseWriter, request *http.Request, id int, publicID string) {
	identified := withIdentity(request, id, publicID)
	defer func() {
		if identified.MultipartForm != nil {
			_ = identified.MultipartForm.RemoveAll()
		}
	}()
	next.ServeHTTP(responseWriter, identified)
}

func withIdentity(request *http.Request, id int, publicID string) *http.Request {
	ctx := context.WithValue(request.Context(), userIDKey, id)
	return request.WithContext(context.WithValue(ctx, publicIDKey, publicID))
}

func PublicIDFromContext(ctx context.Context) (string, bool) {
	publicID, ok := ctx.Value(publicIDKey).(string)
	return publicID, ok && publicID != ""
}

func UserIDFromContext(ctx context.Context) (int, bool) {
	id, ok := ctx.Value(userIDKey).(int)
	return id, ok
}

func randomHex(length int) string {
	randomBytes := make([]byte, length)
	_, _ = rand.Read(randomBytes)
	return hex.EncodeToString(randomBytes)
}

// rawurlencode percent-encodes per RFC 3986: a space becomes %20, not '+'.
func rawurlencode(value string) string {
	return strings.ReplaceAll(url.QueryEscape(value), "+", "%20")
}

func itoa(value int) string { return strconv.Itoa(value) }

func atoi(text string) int {
	number, _ := strconv.Atoi(text)
	return number
}
