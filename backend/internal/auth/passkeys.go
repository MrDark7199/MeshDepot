package auth

// Passkeys (WebAuthn): as the second factor after a password, and as a way in
// of their own, where the device checks its owner by PIN, finger or face and so
// brings both factors at once.

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"meshdepot/internal/dbutil"
	"meshdepot/internal/httpx"
	"meshdepot/internal/logx"
)

const (
	maxPasskeys           = 20
	maxPasskeyName        = 64
	defaultPasskeyName    = "Passkey"
	passkeyDisplayService = "MeshDepot"
)

// relyingParty is the address the browser is on, which is what a passkey is
// bound to. It is taken from Origin, which the browser sets and no proxy
// rewrites. That is safe to believe: the signature covers the origin the
// browser really saw and a hash of its host name, and both have to match.
//
// ok=false where browsers offer no passkeys: without https, except on
// localhost, and on a bare IP address.
func relyingParty(request *http.Request) (*webauthn.WebAuthn, bool) {
	origin, failure := url.Parse(request.Header.Get("Origin"))
	if failure != nil {
		return nil, false
	}
	host := strings.ToLower(origin.Hostname())
	local := host == "localhost" || strings.HasSuffix(host, ".localhost")
	if host == "" || net.ParseIP(host) != nil || (origin.Scheme != "https" && !(origin.Scheme == "http" && local)) {
		return nil, false
	}
	party, failure := webauthn.New(&webauthn.Config{
		RPID: host, RPDisplayName: passkeyDisplayService, RPOrigins: []string{origin.Scheme + "://" + origin.Host},
		AttestationPreference: protocol.PreferNoAttestation,
		// Password managers add outputs nobody asked for; none of them is used.
		ExtensionsUnsolicitedOutputPolicy: protocol.UnsolicitedOutputPolicyIgnore,
	})
	if failure != nil {
		logx.Warnf("[auth] passkeys at %q: %v", origin.Host, failure)
		return nil, false
	}
	return party, true
}

// PasskeysPossibleAt reports whether the browser behind a request could use one.
func PasskeysPossibleAt(request *http.Request) bool {
	_, ok := relyingParty(request)
	return ok
}

// PasskeysOffered reports whether the sign-in page has a use for the button.
func (service *Auth) PasskeysOffered() bool {
	policy, failure := service.Policy()
	if failure != nil || !policy.Passkeys {
		return false
	}
	var exists bool
	_ = service.db.QueryRow("SELECT EXISTS (SELECT 1 FROM user_passkeys)").Scan(&exists)
	return exists
}

// passkeyOwner is an account as the library wants to see it, with the passkeys
// made for one address.
type passkeyOwner struct {
	user        userRow
	credentials []webauthn.Credential
}

func (owner passkeyOwner) WebAuthnID() []byte { return []byte(owner.user.publicID) }
func (owner passkeyOwner) WebAuthnName() string {
	if owner.user.email.Valid && owner.user.email.String != "" {
		return owner.user.email.String
	}
	return owner.user.name
}
func (owner passkeyOwner) WebAuthnDisplayName() string                { return owner.user.name }
func (owner passkeyOwner) WebAuthnCredentials() []webauthn.Credential { return owner.credentials }

func (service *Auth) passkeyOwner(user userRow, party *webauthn.WebAuthn) (passkeyOwner, error) {
	owner := passkeyOwner{user: user}
	rows, failure := service.db.Query("SELECT credential FROM user_passkeys WHERE user_id = ? AND rp_id = ? ORDER BY id", user.id, party.Config.RPID)
	if failure != nil {
		return owner, failure
	}
	defer rows.Close()
	for rows.Next() {
		var stored string
		if failure := rows.Scan(&stored); failure != nil {
			return owner, failure
		}
		var credential webauthn.Credential
		if failure := json.Unmarshal([]byte(stored), &credential); failure != nil {
			return owner, failure
		}
		owner.credentials = append(owner.credentials, credential)
	}
	return owner, rows.Err()
}

func credentialID(id []byte) string { return base64.RawURLEncoding.EncodeToString(id) }

// notePasskeyUse stores the counter the device has moved on.
func (service *Auth) notePasskeyUse(credential *webauthn.Credential) {
	if credential.Authenticator.CloneWarning {
		logx.Warnf("[auth] a passkey answered with an old counter, it may have been copied")
	}
	encoded, failure := json.Marshal(credential)
	if failure != nil {
		return
	}
	dbutil.ExecLogged(service.db, "UPDATE user_passkeys SET credential = ?, last_used_at = CURRENT_TIMESTAMP WHERE credential_id = ?",
		string(encoded), credentialID(credential.ID))
}

type passkeyBody struct {
	loginBody
	Name       string          `json:"name"`
	Flow       string          `json:"flow"`
	Credential json.RawMessage `json:"credential"`
}

// passkeyRequest reads the body and checks that passkeys are allowed and
// possible here. ok=false means it answered.
func (service *Auth) passkeyRequest(responseWriter http.ResponseWriter, request *http.Request) (*webauthn.WebAuthn, passkeyBody, bool) {
	var body passkeyBody
	if httpx.DecodeJSON(request, &body) != nil {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_request")
		return nil, body, false
	}
	policy, ok := service.loadPolicy(responseWriter)
	if !ok {
		return nil, body, false
	}
	if !policy.Passkeys {
		httpx.Error(responseWriter, http.StatusForbidden, "error.second_factor_method_off")
		return nil, body, false
	}
	party, ok := relyingParty(request)
	if !ok {
		httpx.Error(responseWriter, http.StatusConflict, "error.passkey_unavailable")
		return nil, body, false
	}
	return party, body, true
}

// keepChallenge remembers what the browser was asked. takeChallenge returns it
// once: a challenge answers a single request.
func keepChallenge(store *ttlStore, key string, session *webauthn.SessionData) {
	encoded, _ := json.Marshal(session)
	store.Set(key, string(encoded), secondStepLifetime)
}

func takeChallenge(store *ttlStore, key string) (webauthn.SessionData, bool) {
	var session webauthn.SessionData
	stored, ok := store.Take(key)
	return session, ok && json.Unmarshal([]byte(stored), &session) == nil
}

// - Setting one up -

func (service *Auth) PasskeySetup(responseWriter http.ResponseWriter, request *http.Request) {
	user, session, ok := service.settledSession(responseWriter, request)
	if !ok {
		return
	}
	party, body, ok := service.passkeyRequest(responseWriter, request)
	if !ok || !service.confirmAdding(responseWriter, user, session, body.Password) {
		return
	}
	own, failure := service.factorsOf(user)
	if failure == nil && own.passkeys >= maxPasskeys {
		httpx.Error(responseWriter, http.StatusConflict, "error.passkey_limit")
		return
	}
	owner, ownerFailure := service.passkeyOwner(user, party)
	if failure != nil || ownerFailure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	options, challenge, failure := party.BeginRegistration(owner,
		webauthn.WithAuthenticatorSelection(protocol.AuthenticatorSelection{
			ResidentKey: protocol.ResidentKeyRequirementPreferred, UserVerification: protocol.VerificationPreferred,
		}),
		webauthn.WithExclusions(webauthn.Credentials(owner.credentials).CredentialDescriptors()))
	if failure != nil {
		logx.Errorf("[auth] passkey setup: %v", failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	keepChallenge(service.setup, "passkey_setup:"+itoa(user.id), challenge)
	httpx.Success(responseWriter, options.Response)
}

func (service *Auth) PasskeyAdd(responseWriter http.ResponseWriter, request *http.Request) {
	user, ok := service.currentUser(responseWriter, request)
	if !ok {
		return
	}
	party, body, ok := service.passkeyRequest(responseWriter, request)
	if !ok {
		return
	}
	challenge, ok := takeChallenge(service.setup, "passkey_setup:"+itoa(user.id))
	if !ok {
		httpx.Error(responseWriter, http.StatusBadRequest, "error.passkey_expired")
		return
	}
	parsed, failure := protocol.ParseCredentialCreationResponseBytes(body.Credential)
	var credential *webauthn.Credential
	if failure == nil {
		credential, failure = party.CreateCredential(passkeyOwner{user: user}, challenge, parsed)
	}
	if failure != nil {
		logPasskeyFailure("setup", failure)
		httpx.Error(responseWriter, http.StatusBadRequest, "error.passkey_failed")
		return
	}
	encoded, failure := json.Marshal(credential)
	if failure == nil {
		_, failure = service.db.Exec("INSERT INTO user_passkeys (user_id, rp_id, credential_id, credential, name) VALUES (?, ?, ?, ?, ?)",
			user.id, party.Config.RPID, credentialID(credential.ID), string(encoded), cleanPasskeyName(body.Name))
	}
	if failure != nil {
		logx.Errorf("[auth] store passkey: %v", failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	service.respondWithNewCodes(responseWriter, user.id)
}

func cleanPasskeyName(raw string) string {
	name := []rune(strings.Join(strings.Fields(raw), " "))
	if len(name) == 0 {
		return defaultPasskeyName
	}
	return string(name[:min(len(name), maxPasskeyName)])
}

func (service *Auth) PasskeyDelete(responseWriter http.ResponseWriter, request *http.Request) {
	user, session, ok := service.settledSession(responseWriter, request)
	if !ok {
		return
	}
	var body loginBody
	_ = httpx.DecodeJSON(request, &body)
	if !service.confirmChange(responseWriter, user, session, body.Password) ||
		!service.guardLastFactor(responseWriter, user, session, func(left *factors) { left.passkeys-- }) {
		return
	}
	result, failure := service.db.Exec("DELETE FROM user_passkeys WHERE id = ? AND user_id = ?", atoi(request.PathValue("id")), user.id)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if !deletedOne(result, nil) {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	service.dropUselessCodes(user.id)
	httpx.Success(responseWriter, nil)
}

// - Signing in with nothing but a passkey -

func (service *Auth) PasskeyLoginOptions(responseWriter http.ResponseWriter, request *http.Request) {
	if service.limiter.Exceeded(httpx.ClientIP(request)) {
		httpx.Error(responseWriter, http.StatusTooManyRequests, "error.too_many_attempts")
		return
	}
	party, _, ok := service.passkeyRequest(responseWriter, request)
	if !ok {
		return
	}
	// Required, because nothing else is asked for: a stolen key alone must not do.
	options, challenge, failure := party.BeginDiscoverableLogin(webauthn.WithUserVerification(protocol.VerificationRequired))
	if failure != nil {
		logx.Errorf("[auth] passkey sign-in: %v", failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	flow := randomHex(32)
	keepChallenge(service.pending, "passkey_login:"+flow, challenge)
	httpx.Success(responseWriter, map[string]any{"flow": flow, "options": options.Response})
}

func (service *Auth) PasskeyLogin(responseWriter http.ResponseWriter, request *http.Request) {
	ip := httpx.ClientIP(request)
	if service.limiter.Exceeded(ip) {
		httpx.Error(responseWriter, http.StatusTooManyRequests, "error.too_many_attempts")
		return
	}
	party, body, ok := service.passkeyRequest(responseWriter, request)
	if !ok {
		return
	}
	challenge, ok := takeChallenge(service.pending, "passkey_login:"+body.Flow)
	if !ok {
		service.limiter.Record(ip)
		httpx.Error(responseWriter, http.StatusUnauthorized, "error.passkey_expired")
		return
	}
	var found passkeyOwner
	parsed, failure := protocol.ParseCredentialRequestResponseBytes(body.Credential)
	var credential *webauthn.Credential
	if failure == nil {
		_, credential, failure = party.ValidatePasskeyLogin(func(_, handle []byte) (webauthn.User, error) {
			users, failure := service.queryUsers("SELECT "+userColumns+" FROM users WHERE public_id = ? AND public_id != ''", string(handle))
			if failure != nil {
				return nil, failure
			}
			if len(users) != 1 {
				return nil, errors.New("no such account")
			}
			found, failure = service.passkeyOwner(users[0], party)
			return found, failure
		}, challenge, parsed)
	}
	if failure != nil {
		logPasskeyFailure("sign-in", failure)
		service.limiter.Record(ip)
		httpx.Error(responseWriter, http.StatusUnauthorized, "error.passkey_failed")
		return
	}
	service.notePasskeyUse(credential)
	if found.user.state != "active" {
		httpx.Error(responseWriter, http.StatusForbidden, "error.account_deactivated")
		return
	}
	// Whoever closed the password form wants everyone to come through the provider.
	if !service.ownSignInAllowed(found.user) {
		httpx.Error(responseWriter, http.StatusForbidden, "error.password_login_disabled")
		return
	}
	// The new password is set without asking for the old one, so the temporary one
	// has to be shown first: a passkey may be from whoever the reset locks out.
	if found.user.mustChange == 1 && found.user.hash != "" {
		httpx.Error(responseWriter, http.StatusForbidden, "error.passkey_password_first")
		return
	}
	service.finishSignIn(responseWriter, request, found.user, body.Remember, false)
}

// - As the second factor -

func (service *Auth) PasskeyStepOptions(responseWriter http.ResponseWriter, request *http.Request) {
	party, body, ok := service.passkeyRequest(responseWriter, request)
	if !ok {
		return
	}
	user, _, ok := service.secondStep(responseWriter, request, body.PendingToken)
	if !ok {
		return
	}
	owner, failure := service.passkeyOwner(user, party)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if len(owner.credentials) == 0 {
		httpx.Error(responseWriter, http.StatusConflict, "error.passkey_other_address")
		return
	}
	options, challenge, failure := party.BeginLogin(owner, webauthn.WithUserVerification(protocol.VerificationPreferred))
	if failure != nil {
		logx.Errorf("[auth] passkey step: %v", failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	keepChallenge(service.pending, "passkey_step:"+body.PendingToken, challenge)
	httpx.Success(responseWriter, options.Response)
}

func (service *Auth) PasskeyVerify(responseWriter http.ResponseWriter, request *http.Request) {
	party, body, ok := service.passkeyRequest(responseWriter, request)
	if !ok {
		return
	}
	service.verifySecondStep(responseWriter, request, body.loginBody, len(body.Credential) > 0, func(user userRow, _ Policy) (bool, string) {
		challenge, ok := takeChallenge(service.pending, "passkey_step:"+strings.TrimSpace(body.PendingToken))
		if !ok {
			return false, "error.passkey_expired"
		}
		owner, failure := service.passkeyOwner(user, party)
		var parsed *protocol.ParsedCredentialAssertionData
		if failure == nil {
			parsed, failure = protocol.ParseCredentialRequestResponseBytes(body.Credential)
		}
		var credential *webauthn.Credential
		if failure == nil {
			credential, failure = party.ValidateLogin(owner, challenge, parsed)
		}
		if failure != nil {
			logPasskeyFailure("step", failure)
			return false, "error.passkey_failed"
		}
		service.notePasskeyUse(credential)
		return true, ""
	})
}

// logPasskeyFailure keeps the library's details, which name the check that
// failed and nothing secret.
func logPasskeyFailure(where string, failure error) {
	var known *protocol.Error
	if errors.As(failure, &known) {
		logx.Warnf("[auth] passkey %s: %s (%s)", where, known.Details, known.DevInfo)
		return
	}
	logx.Warnf("[auth] passkey %s: %v", where, failure)
}
