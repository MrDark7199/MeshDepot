package auth

// The second factor: which ones there are, who has to have one, the step after
// the password, and the recovery codes. The factors themselves are in totp.go
// and passkeys.go.

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"meshdepot/internal/dbutil"
	"meshdepot/internal/httpx"
	"meshdepot/internal/logx"
)

const (
	totpAllowedKey     = "second_factor_totp"
	passkeysAllowedKey = "second_factor_passkeys"
	factorRequiredKey  = "second_factor_required"
)

const (
	secondStepLifetime = 5 * time.Minute
	// Wrong answers before the password has to be entered again.
	secondStepMax = 5

	secondStepCookie     = "meshdepot_second_step"
	secondStepCookiePath = "/api/v1/auth/second-factor"
)

// Policy is what the administrator allows and demands.
type Policy struct {
	Totp     bool `json:"totp"`
	Passkeys bool `json:"passkeys"`
	// Required: whoever signs in without the single sign-on provider needs a
	// second factor. Which of the allowed ones is up to them.
	Required bool `json:"required"`
}

// Policy reads the rules. An error means they could not be read, not that there
// are none.
func (service *Auth) Policy() (Policy, error) {
	policy := Policy{Totp: true, Passkeys: true}
	rows, failure := service.db.Query("SELECT key, COALESCE(value, '') FROM app_settings WHERE key IN (?, ?, ?)",
		totpAllowedKey, passkeysAllowedKey, factorRequiredKey)
	if failure != nil {
		return policy, failure
	}
	defer rows.Close()
	for rows.Next() {
		var key, value string
		if failure := rows.Scan(&key, &value); failure != nil {
			return policy, failure
		}
		switch key {
		case totpAllowedKey:
			policy.Totp = value != "0"
		case passkeysAllowedKey:
			policy.Passkeys = value != "0"
		case factorRequiredKey:
			policy.Required = value == "1"
		}
	}
	return policy, rows.Err()
}

func (service *Auth) SavePolicy(policy Policy) error {
	transaction, failure := service.db.Begin()
	if failure != nil {
		return failure
	}
	defer transaction.Rollback()
	for key, value := range map[string]bool{
		totpAllowedKey: policy.Totp, passkeysAllowedKey: policy.Passkeys, factorRequiredKey: policy.Required,
	} {
		if _, failure := transaction.Exec(
			"INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
			key, itoa(boolInt(value))); failure != nil {
			return failure
		}
	}
	return transaction.Commit()
}

func (service *Auth) loadPolicy(responseWriter http.ResponseWriter) (Policy, bool) {
	policy, failure := service.Policy()
	if failure != nil {
		logx.Errorf("[auth] second factor rules: %v", failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return policy, false
	}
	return policy, true
}

func (user userRow) hasTotp() bool { return user.totpSecret.Valid && user.totpSecret.String != "" }

// factors is what an account has set up, or what of it counts.
type factors struct {
	totp     bool
	passkeys int
}

func (own factors) any() bool { return own.totp || own.passkeys > 0 }

func (own factors) methods() []string {
	methods := []string{}
	if own.passkeys > 0 {
		methods = append(methods, "passkey")
	}
	if own.totp {
		methods = append(methods, "totp")
	}
	return methods
}

// under leaves out what the administrator has switched off.
func (own factors) under(policy Policy) factors {
	if !policy.Passkeys {
		own.passkeys = 0
	}
	own.totp = own.totp && policy.Totp
	return own
}

func (service *Auth) factorsOf(user userRow) (factors, error) {
	own := factors{totp: user.hasTotp()}
	failure := service.db.QueryRow("SELECT COUNT(*) FROM user_passkeys WHERE user_id = ?", user.id).Scan(&own.passkeys)
	return own, failure
}

func (service *Auth) usableFactors(responseWriter http.ResponseWriter, user userRow) (factors, bool) {
	policy, ok := service.loadPolicy(responseWriter)
	if !ok {
		return factors{}, false
	}
	own, failure := service.factorsOf(user)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return own, false
	}
	return own.under(policy), true
}

// owesSecondFactor reports whether the account has to set one up before
// anything else. A session the provider vouched for never does: how people
// prove who they are is decided there.
func (service *Auth) owesSecondFactor(user userRow, sso bool) (bool, error) {
	if sso {
		return false, nil
	}
	policy, failure := service.Policy()
	if failure != nil || !policy.Required {
		return false, failure
	}
	own, failure := service.factorsOf(user)
	return !own.under(policy).any(), failure
}

// - The step after the password -

// pendingSignIn is a sign-in that lacks only the second factor.
type pendingSignIn struct {
	UserID   int  `json:"user"`
	Remember bool `json:"remember"`
	SSO      bool `json:"sso"`
	// Hash is the password as it stood when the sign-in began. Once it is reset,
	// a step opened with the old one is worth nothing.
	Hash string `json:"hash"`
}

func (service *Auth) startSecondStep(signIn pendingSignIn) string {
	token := randomHex(32)
	encoded, _ := json.Marshal(signIn)
	service.pending.Set("totp_pending:"+token, string(encoded), secondStepLifetime)
	return token
}

// secondStep finds the sign-in a token stands for. ok=false means it answered.
func (service *Auth) secondStep(responseWriter http.ResponseWriter, request *http.Request, token string) (userRow, pendingSignIn, bool) {
	var signIn pendingSignIn
	ip := httpx.ClientIP(request)
	if service.limiter.Exceeded(ip) {
		httpx.Error(responseWriter, http.StatusTooManyRequests, "error.too_many_attempts")
		return userRow{}, signIn, false
	}
	stored, ok := service.pending.Get("totp_pending:" + token)
	if !ok || json.Unmarshal([]byte(stored), &signIn) != nil {
		service.limiter.Record(ip)
		httpx.Error(responseWriter, http.StatusUnauthorized, "error.totp_expired")
		return userRow{}, signIn, false
	}
	user, failure := service.loadByID(signIn.UserID)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusUnauthorized, "error.invalid_credentials")
		return user, signIn, false
	}
	if user.hash != signIn.Hash {
		service.pending.Del("totp_pending:" + token)
		httpx.Error(responseWriter, http.StatusUnauthorized, "error.totp_expired")
		return user, signIn, false
	}
	return user, signIn, true
}

// verifySecondStep checks one answer and completes the sign-in. Attempts count
// against the token and against the account, which whoever knows the password
// would otherwise get new tokens for without end.
func (service *Auth) verifySecondStep(responseWriter http.ResponseWriter, request *http.Request, body loginBody, answered bool, check func(userRow, Policy) (bool, string)) {
	token := strings.TrimSpace(body.PendingToken)
	if token == "" || !answered {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.credentials_required")
		return
	}
	user, signIn, ok := service.secondStep(responseWriter, request, token)
	if !ok {
		return
	}
	policy, ok := service.loadPolicy(responseWriter)
	if !ok {
		return
	}
	accountKey, tokenKey := "second_step:"+itoa(user.id), "second_step_token:"+token
	if !service.limiter.Take(accountKey, rateLimitMax) {
		httpx.Error(responseWriter, http.StatusTooManyRequests, "error.too_many_attempts")
		return
	}
	if !service.limiter.Take(tokenKey, secondStepMax) {
		service.pending.Del("totp_pending:" + token)
		httpx.Error(responseWriter, http.StatusUnauthorized, "error.totp_expired")
		return
	}
	right, reason := check(user, policy)
	if !right {
		service.limiter.Record(httpx.ClientIP(request))
		httpx.Error(responseWriter, http.StatusUnauthorized, reason)
		return
	}
	// Taken rather than deleted: of two right answers at once only one signs in.
	if _, open := service.pending.Take("totp_pending:" + token); !open {
		httpx.Error(responseWriter, http.StatusUnauthorized, "error.totp_expired")
		return
	}
	service.limiter.Clear(accountKey)
	service.limiter.Clear(tokenKey)
	service.finishSignIn(responseWriter, request, user, body.Remember || signIn.Remember, signIn.SSO)
}

// SecondStepAfterSSO opens the second step for a sign-in the provider has
// already accepted, when the member asked for that. The browser arrives through
// a redirect, so its half of the step travels in a cookie, not in the address.
func (service *Auth) SecondStepAfterSSO(responseWriter http.ResponseWriter, userID int, remember bool) (bool, error) {
	user, failure := service.loadByID(userID)
	if failure != nil || user.afterSSO != 1 {
		return false, failure
	}
	policy, failure := service.Policy()
	if failure != nil {
		return false, failure
	}
	own, failure := service.factorsOf(user)
	if failure != nil || !own.under(policy).any() {
		return false, failure
	}
	service.setSecondStepCookie(responseWriter, service.startSecondStep(pendingSignIn{UserID: userID, Remember: remember, SSO: true, Hash: user.hash}))
	return true, nil
}

func (service *Auth) setSecondStepCookie(responseWriter http.ResponseWriter, token string) {
	maxAge := int(secondStepLifetime.Seconds())
	if token == "" {
		maxAge = -1
	}
	http.SetCookie(responseWriter, &http.Cookie{
		Name: secondStepCookie, Value: token, Path: secondStepCookiePath, MaxAge: maxAge,
		HttpOnly: true, Secure: service.secureCookies, SameSite: http.SameSiteStrictMode,
	})
}

// SecondStepOpen hands the sign-in page the step that single sign-on opened.
func (service *Auth) SecondStepOpen(responseWriter http.ResponseWriter, request *http.Request) {
	token := ""
	if cookie, failure := request.Cookie(secondStepCookie); failure == nil {
		token = cookie.Value
	}
	service.setSecondStepCookie(responseWriter, "")
	user, signIn, ok := service.secondStep(responseWriter, request, token)
	if !ok {
		return
	}
	usable, ok := service.usableFactors(responseWriter, user)
	if !ok {
		return
	}
	httpx.Success(responseWriter, map[string]any{"pending_token": token, "methods": usable.methods(), "remember": signIn.Remember})
}

// - Changing the own factors -

type SecurityBody struct {
	Password string `json:"password"`
	Enabled  bool   `json:"enabled"`
}

// confirmChange makes sure it is the owner who takes protection away or
// replaces it: a session alone must not be enough. An account without a
// password shows it by having signed in just now. ok=false means it answered.
func (service *Auth) confirmChange(responseWriter http.ResponseWriter, user userRow, session sessionData, password string) bool {
	if user.hash == "" {
		if !session.fresh() {
			// Not 401, which would end the session in the browser.
			httpx.Error(responseWriter, http.StatusForbidden, "error.sign_in_again")
			return false
		}
		return true
	}
	return service.ConfirmPassword(responseWriter, user.id, user.hash, password)
}

// ConfirmPassword checks the current password of somebody who is signed in. It
// is limited like the sign-in: a stolen session must not serve to guess it.
// ok=false means it answered.
func (service *Auth) ConfirmPassword(responseWriter http.ResponseWriter, userID int, hash, password string) bool {
	key := "confirm:" + itoa(userID)
	if !service.limiter.Take(key, rateLimitMax) {
		httpx.Error(responseWriter, http.StatusTooManyRequests, "error.too_many_attempts")
		return false
	}
	if !VerifyPassword(hash, password) {
		// Not 401, which would end the session in the browser.
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.wrong_password")
		return false
	}
	service.limiter.Clear(key)
	return true
}

// ConfirmOwner is confirmChange for a change made outside this package.
func (service *Auth) ConfirmOwner(responseWriter http.ResponseWriter, request *http.Request, password string) bool {
	user, session, ok := service.settledSession(responseWriter, request)
	return ok && service.confirmChange(responseWriter, user, session, password)
}

// confirmAdding asks for less while there is nothing to protect yet: right
// after signing in, the first factor needs no password a second time.
func (service *Auth) confirmAdding(responseWriter http.ResponseWriter, user userRow, session sessionData, password string) bool {
	own, failure := service.factorsOf(user)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return false
	}
	if password == "" && !own.any() && session.fresh() {
		return true
	}
	return service.confirmChange(responseWriter, user, session, password)
}

// guardLastFactor refuses to take away the one that is demanded.
func (service *Auth) guardLastFactor(responseWriter http.ResponseWriter, user userRow, session sessionData, remove func(*factors)) bool {
	policy, ok := service.loadPolicy(responseWriter)
	if !ok {
		return false
	}
	own, failure := service.factorsOf(user)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return false
	}
	before := own.under(policy).any()
	remove(&own)
	if policy.Required && !session.sso && before && !own.under(policy).any() {
		httpx.Error(responseWriter, http.StatusConflict, "error.second_factor_last")
		return false
	}
	return true
}

// Security is what the account page shows about signing in.
func (service *Auth) Security(responseWriter http.ResponseWriter, request *http.Request) {
	user, session, ok := service.currentSession(responseWriter, request)
	if !ok {
		return
	}
	policy, ok := service.loadPolicy(responseWriter)
	if !ok {
		return
	}
	passkeys, failure := dbutil.QueryMaps(service.db,
		"SELECT id, name, rp_id AS address, created_at, last_used_at FROM user_passkeys WHERE user_id = ? ORDER BY id", user.id)
	var codes int
	if failure == nil {
		failure = service.db.QueryRow("SELECT COUNT(*) FROM user_recovery_codes WHERE user_id = ?", user.id).Scan(&codes)
	}
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	own := factors{totp: user.hasTotp(), passkeys: len(passkeys)}
	if passkeys == nil {
		passkeys = []map[string]any{}
	}
	httpx.Success(responseWriter, map[string]any{
		"allowed":        policy,
		"totp_enabled":   user.hasTotp(),
		"passkeys":       passkeys,
		"recovery_codes": codes,
		"after_sso":      user.afterSSO == 1,
		"has_password":   user.hash != "",
		// Whether adding one asks for the password.
		"confirm_adding": user.hash != "" && (own.any() || !session.fresh()),
	})
}

// SetAfterSSO decides whether the own second factor is also asked for after
// single sign-on. Switching it off takes protection away and is confirmed.
func (service *Auth) SetAfterSSO(responseWriter http.ResponseWriter, request *http.Request) {
	user, session, ok := service.settledSession(responseWriter, request)
	if !ok {
		return
	}
	var body SecurityBody
	if httpx.DecodeJSON(request, &body) != nil {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_request")
		return
	}
	if !body.Enabled && user.afterSSO == 1 && !service.confirmChange(responseWriter, user, session, body.Password) {
		return
	}
	if _, failure := service.db.Exec("UPDATE users SET second_factor_after_sso = ? WHERE id = ?", boolInt(body.Enabled), user.id); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	httpx.Success(responseWriter, nil)
}

// ResetSecondFactor takes every factor of an account away, for a member who has
// lost theirs, and ends its sessions.
func (service *Auth) ResetSecondFactor(userID int) error {
	transaction, failure := service.db.Begin()
	if failure != nil {
		return failure
	}
	defer transaction.Rollback()
	for _, statement := range []string{
		"UPDATE users SET totp_secret = NULL, second_factor_after_sso = 0 WHERE id = ?",
		"DELETE FROM user_passkeys WHERE user_id = ?",
		"DELETE FROM user_recovery_codes WHERE user_id = ?",
	} {
		if _, failure := transaction.Exec(statement, userID); failure != nil {
			return failure
		}
	}
	if failure := transaction.Commit(); failure != nil {
		return failure
	}
	service.sessions.DeleteAllForUser(userID)
	return nil
}

// - Recovery codes -

const (
	recoveryCodeCount  = 10
	recoveryCodeLength = 12 // of 32 letters and digits: 60 bits
	recoveryCodeGroup  = 4
)

func newRecoveryCode() string {
	random := make([]byte, recoveryCodeLength)
	_, _ = rand.Read(random)
	var code strings.Builder
	for index, value := range random {
		if index > 0 && index%recoveryCodeGroup == 0 {
			code.WriteByte('-')
		}
		code.WriteByte(base32Alphabet[int(value)&31])
	}
	return code.String()
}

// hashRecoveryCode forgives how a code is typed. The codes are random, so the
// hash needs neither salt nor stretching.
func hashRecoveryCode(code string) string {
	code = strings.NewReplacer("-", "", " ", "").Replace(strings.ToUpper(code))
	sum := sha256.Sum256([]byte(code))
	return hex.EncodeToString(sum[:])
}

// replaceRecoveryCodes returns the new codes, which are shown this once.
func (service *Auth) replaceRecoveryCodes(userID int) ([]string, error) {
	transaction, failure := service.db.Begin()
	if failure != nil {
		return nil, failure
	}
	defer transaction.Rollback()
	if _, failure := transaction.Exec("DELETE FROM user_recovery_codes WHERE user_id = ?", userID); failure != nil {
		return nil, failure
	}
	codes := make([]string, recoveryCodeCount)
	for index := range codes {
		codes[index] = newRecoveryCode()
		if _, failure := transaction.Exec("INSERT INTO user_recovery_codes (user_id, code_hash) VALUES (?, ?)",
			userID, hashRecoveryCode(codes[index])); failure != nil {
			return nil, failure
		}
	}
	return codes, transaction.Commit()
}

// respondWithNewCodes answers the setup of a factor. The first one brings the
// recovery codes along; with codes left, the list stays empty.
func (service *Auth) respondWithNewCodes(responseWriter http.ResponseWriter, userID int) {
	var left int
	codes := []string{}
	failure := service.db.QueryRow("SELECT COUNT(*) FROM user_recovery_codes WHERE user_id = ?", userID).Scan(&left)
	if failure == nil && left == 0 {
		codes, failure = service.replaceRecoveryCodes(userID)
	}
	if failure != nil {
		logx.Errorf("[auth] recovery codes: %v", failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	httpx.Success(responseWriter, map[string]any{"recovery_codes": codes})
}

// dropUselessCodes removes the codes once there is no factor they stand in for.
func (service *Auth) dropUselessCodes(userID int) {
	dbutil.ExecLogged(service.db, `DELETE FROM user_recovery_codes WHERE user_id = ?
		AND NOT EXISTS (SELECT 1 FROM user_passkeys p WHERE p.user_id = user_recovery_codes.user_id)
		AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = user_recovery_codes.user_id AND COALESCE(u.totp_secret, '') != '')`, userID)
}

func (service *Auth) RenewRecoveryCodes(responseWriter http.ResponseWriter, request *http.Request) {
	user, session, ok := service.settledSession(responseWriter, request)
	if !ok {
		return
	}
	var body SecurityBody
	_ = httpx.DecodeJSON(request, &body)
	own, failure := service.factorsOf(user)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if !own.any() {
		httpx.Error(responseWriter, http.StatusConflict, "error.second_factor_none")
		return
	}
	if !service.confirmChange(responseWriter, user, session, body.Password) {
		return
	}
	codes, failure := service.replaceRecoveryCodes(user.id)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	httpx.Success(responseWriter, map[string]any{"recovery_codes": codes})
}

// RecoveryVerify completes a sign-in with a recovery code in place of the
// second factor. Each is good once.
func (service *Auth) RecoveryVerify(responseWriter http.ResponseWriter, request *http.Request) {
	var body loginBody
	_ = httpx.DecodeJSON(request, &body)
	code := strings.TrimSpace(body.Code)
	service.verifySecondStep(responseWriter, request, body, code != "", func(user userRow, _ Policy) (bool, string) {
		result, failure := service.db.Exec("DELETE FROM user_recovery_codes WHERE user_id = ? AND code_hash = ?", user.id, hashRecoveryCode(code))
		return deletedOne(result, failure), "error.recovery_code_invalid"
	})
}

func deletedOne(result sql.Result, failure error) bool {
	if failure != nil {
		return false
	}
	count, failure := result.RowsAffected()
	return failure == nil && count == 1
}
