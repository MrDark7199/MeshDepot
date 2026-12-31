package api

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/go-webauthn/webauthn/protocol/webauthncbor"
)

const testOrigin = "https://depot.example"

// device is an authenticator in software with one passkey on it.
type device struct {
	t          *testing.T
	key        *ecdsa.PrivateKey
	id         []byte
	userHandle string
	counter    uint32
	// verifies: the owner is checked by PIN or finger, not only touched.
	verifies bool
}

func newDevice(t *testing.T) *device {
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	id := make([]byte, 32)
	_, _ = rand.Read(id)
	return &device{t: t, key: key, id: id, verifies: true}
}

func base64url(raw []byte) string { return base64.RawURLEncoding.EncodeToString(raw) }

func (owned *device) authenticatorData(host string, extra []byte) []byte {
	hash := sha256.Sum256([]byte(host))
	flags := byte(0x01)
	if owned.verifies {
		flags |= 0x04
	}
	if extra != nil {
		flags |= 0x40
	}
	owned.counter++
	data := append(hash[:], flags)
	data = binary.BigEndian.AppendUint32(data, owned.counter)
	return append(data, extra...)
}

func clientData(kind, challenge, origin string) []byte {
	encoded, _ := json.Marshal(map[string]any{"type": kind, "challenge": challenge, "origin": origin, "crossOrigin": false})
	return encoded
}

func hostOf(origin string) string { return strings.TrimPrefix(origin, "https://") }

func (owned *device) create(options map[string]any, origin string) map[string]any {
	owned.t.Helper()
	owned.userHandle = options["user"].(map[string]any)["id"].(string)
	point, _ := owned.key.PublicKey.ECDH()
	raw := point.Bytes() // 0x04, x, y
	publicKey, failure := webauthncbor.Marshal(map[int]any{1: 2, 3: -7, -1: 1, -2: raw[1:33], -3: raw[33:]})
	if failure != nil {
		owned.t.Fatal(failure)
	}
	attested := append(make([]byte, 16), 0, byte(len(owned.id)))
	attested = append(append(attested, owned.id...), publicKey...)
	attestation, _ := webauthncbor.Marshal(map[string]any{
		"fmt": "none", "attStmt": map[string]any{}, "authData": owned.authenticatorData(hostOf(origin), attested),
	})
	return owned.credential(map[string]any{
		"clientDataJSON":    base64url(clientData("webauthn.create", options["challenge"].(string), origin)),
		"attestationObject": base64url(attestation),
	})
}

func (owned *device) get(options map[string]any, origin string) map[string]any {
	owned.t.Helper()
	client := clientData("webauthn.get", options["challenge"].(string), origin)
	data := owned.authenticatorData(hostOf(origin), nil)
	clientHash := sha256.Sum256(client)
	digest := sha256.Sum256(append(append([]byte{}, data...), clientHash[:]...))
	signature, _ := ecdsa.SignASN1(rand.Reader, owned.key, digest[:])
	return owned.credential(map[string]any{
		"clientDataJSON": base64url(client), "authenticatorData": base64url(data),
		"signature": base64url(signature), "userHandle": owned.userHandle,
	})
}

func (owned *device) credential(answer map[string]any) map[string]any {
	return map[string]any{"id": base64url(owned.id), "rawId": base64url(owned.id), "type": "public-key",
		"response": answer, "clientExtensionResults": map[string]any{}}
}

func (testHarness *harness) from(origin, token, method, path string, body any) response {
	testHarness.t.Helper()
	return testHarness.do(request{method: method, path: "/api/v1/auth/" + path, body: body, token: token,
		headers: map[string]string{"Origin": origin, "Sec-Fetch-Site": "same-origin"}})
}

func (testHarness *harness) at(token, path string, body any) response {
	testHarness.t.Helper()
	return testHarness.from(testOrigin, token, http.MethodPost, path, body)
}

func want(t *testing.T, answer response, status int, key string) response {
	t.Helper()
	if answer.status != status || (key != "" && answer.errorKey(t) != key) {
		t.Fatalf("expected %d %s, got %d %s", status, key, answer.status, answer.rawBody)
	}
	return answer
}

// addPasskey sets one up and returns the device and the recovery codes shown.
func (testHarness *harness) addPasskey(token, password string) (*device, []any) {
	testHarness.t.Helper()
	owned := newDevice(testHarness.t)
	options := want(testHarness.t, testHarness.at(token, "passkeys/options", map[string]any{"password": password}), 200, "")
	added := want(testHarness.t, testHarness.at(token, "passkeys", map[string]any{
		"name": " My  phone ", "credential": owned.create(options.data(testHarness.t), testOrigin),
	}), 200, "")
	codes, _ := added.data(testHarness.t)["recovery_codes"].([]any)
	return owned, codes
}

func (testHarness *harness) firstStep(password string) response {
	testHarness.t.Helper()
	return testHarness.at("", "login", map[string]any{"email": "user@example.org", "password": password})
}

func (testHarness *harness) pendingToken() string {
	testHarness.t.Helper()
	return want(testHarness.t, testHarness.firstStep(testPassword), 200, "").data(testHarness.t)["pending_token"].(string)
}

func (testHarness *harness) policy(totp, passkeys, required bool) response {
	testHarness.t.Helper()
	return testHarness.do(request{method: http.MethodPut, path: "/api/v1/admin/sign-in-security", token: testHarness.adminToken,
		body: map[string]any{"totp": totp, "passkeys": passkeys, "required": required}})
}

func (testHarness *harness) signInWithPasskey(owned *device, origin string) response {
	testHarness.t.Helper()
	begun := want(testHarness.t, testHarness.from(origin, "", http.MethodPost, "passkeys/login/options", map[string]any{}), 200, "").data(testHarness.t)
	return testHarness.from(origin, "", http.MethodPost, "passkeys/login", map[string]any{
		"flow": begun["flow"], "credential": owned.get(begun["options"].(map[string]any), origin),
	})
}

func TestPasskeyIsTheSecondStepAfterThePassword(t *testing.T) {
	testHarness := newHarness(t)
	owned, codes := testHarness.addPasskey(testHarness.userToken, "")
	if len(codes) != 10 {
		t.Fatalf("the first factor brings the recovery codes, got %v", codes)
	}
	first := want(t, testHarness.firstStep(testPassword), 200, "")
	if first.sessionCookie() != "" || first.data(t)["methods"].([]any)[0] != "passkey" {
		t.Fatalf("the password alone must not sign in: %s", first.rawBody)
	}
	token := first.data(t)["pending_token"]
	owned.verifies = false // touching it is enough when the password came before
	options := want(t, testHarness.at("", "second-factor/passkey/options", map[string]any{"pending_token": token}), 200, "").data(t)
	body := map[string]any{"pending_token": token, "credential": owned.get(options, testOrigin)}
	if want(t, testHarness.at("", "second-factor/passkey", body), 200, "").sessionCookie() == "" {
		t.Fatal("no session")
	}
	want(t, testHarness.at("", "second-factor/passkey", body), 401, "error.totp_expired")

	security := testHarness.asUser(http.MethodGet, "/api/v1/auth/security", nil).data(t)
	passkey := security["passkeys"].([]any)[0].(map[string]any)
	if passkey["name"] != "My phone" || passkey["address"] != "depot.example" || passkey["last_used_at"] == nil {
		t.Fatalf("got %v", passkey)
	}
}

func TestPasskeySignsInOnItsOwn(t *testing.T) {
	testHarness := newHarness(t)
	offered := func() any {
		return testHarness.anonymous(http.MethodGet, "/api/v1/auth/sso", nil).data(t)["passkeys"]
	}
	if offered() != false {
		t.Fatal("offered before there is one")
	}
	owned, _ := testHarness.addPasskey(testHarness.userToken, "")
	if offered() != true {
		t.Fatal("not offered")
	}
	signedIn := want(t, testHarness.signInWithPasskey(owned, testOrigin), 200, "")
	if signedIn.sessionCookie() == "" || signedIn.data(t)["name"] != "member" {
		t.Fatalf("got %s", signedIn.rawBody)
	}

	// Without the owner being checked it is only one factor.
	owned.verifies = false
	want(t, testHarness.signInWithPasskey(owned, testOrigin), 401, "error.passkey_failed")
	owned.verifies = true

	stranger := newDevice(t)
	stranger.id, stranger.userHandle = owned.id, owned.userHandle
	want(t, testHarness.signInWithPasskey(stranger, testOrigin), 401, "error.passkey_failed")

	testHarness.database.Exec("UPDATE users SET state = 'inactive' WHERE id = ?", testHarness.userID)
	want(t, testHarness.signInWithPasskey(owned, testOrigin), 403, "error.account_deactivated")
}

func TestPasskeyChallengeIsGoodOnce(t *testing.T) {
	testHarness := newHarness(t)
	owned, _ := testHarness.addPasskey(testHarness.userToken, "")
	begun := testHarness.at("", "passkeys/login/options", map[string]any{}).data(t)
	body := map[string]any{"flow": begun["flow"], "credential": owned.get(begun["options"].(map[string]any), testOrigin)}
	want(t, testHarness.at("", "passkeys/login", body), 200, "")
	want(t, testHarness.at("", "passkeys/login", body), 401, "error.passkey_expired")
}

func TestPasskeyWorksOnlyAtItsAddress(t *testing.T) {
	testHarness := newHarness(t)
	owned, _ := testHarness.addPasskey(testHarness.userToken, "")
	want(t, testHarness.signInWithPasskey(owned, "https://other.example"), 401, "error.passkey_failed")

	// An answer made for one address is not taken from another.
	begun := testHarness.at("", "passkeys/login/options", map[string]any{}).data(t)
	want(t, testHarness.at("", "passkeys/login", map[string]any{
		"flow": begun["flow"], "credential": owned.get(begun["options"].(map[string]any), "https://other.example"),
	}), 401, "error.passkey_failed")

	// Elsewhere the second step stays closed rather than being skipped.
	want(t, testHarness.from("https://other.example", "", http.MethodPost, "second-factor/passkey/options",
		map[string]any{"pending_token": testHarness.pendingToken()}), 409, "error.passkey_other_address")

	for _, origin := range []string{"http://192.168.1.5:9000", "https://192.168.1.5", "http://depot.example", "null", ""} {
		want(t, testHarness.from(origin, testHarness.adminToken, http.MethodPost, "passkeys/options", map[string]any{}), 409, "error.passkey_unavailable")
	}
	want(t, testHarness.from("http://localhost:9000", testHarness.adminToken, http.MethodPost, "passkeys/options", map[string]any{}), 200, "")
}

func TestRecoveryCodesAreGoodOnce(t *testing.T) {
	testHarness := newHarness(t)
	_, codes := testHarness.addPasskey(testHarness.userToken, "")
	typed := strings.ToLower(strings.ReplaceAll(codes[0].(string), "-", " "))
	recover := func(code string) response {
		return testHarness.at("", "second-factor/recovery", map[string]any{"pending_token": testHarness.pendingToken(), "code": code})
	}
	if want(t, recover(typed), 200, "").sessionCookie() == "" {
		t.Fatal("no session")
	}
	want(t, recover(typed), 401, "error.recovery_code_invalid")

	want(t, testHarness.at(testHarness.userToken, "recovery-codes", map[string]any{"password": "wrong"}), 422, "error.wrong_password")
	renewed := want(t, testHarness.at(testHarness.userToken, "recovery-codes", map[string]any{"password": testPassword}), 200, "").data(t)["recovery_codes"].([]any)
	want(t, recover(codes[1].(string)), 401, "error.recovery_code_invalid")
	want(t, recover(renewed[0].(string)), 200, "")
}

func TestSecondStepCannotBeGuessedWithoutEnd(t *testing.T) {
	testHarness := newHarness(t)
	testHarness.addPasskey(testHarness.userToken, "")
	guess := func(token string) response {
		return testHarness.do(request{method: http.MethodPost, path: "/api/v1/auth/second-factor/recovery",
			body: map[string]any{"pending_token": token, "code": "nope"}})
	}
	token := testHarness.pendingToken()
	for attempt := 0; attempt < 5; attempt++ {
		want(t, guess(token), 401, "error.recovery_code_invalid")
	}
	want(t, guess(token), 401, "error.totp_expired")
	// Another address every time: the limit belongs to the account.
	statuses := map[int]int{}
	for attempt := 0; attempt < 12; attempt++ {
		answer := testHarness.do(request{method: http.MethodPost, path: "/api/v1/auth/login",
			body: map[string]any{"email": "user@example.org", "password": testPassword}, remoteAddr: "198.51.100." + strconv.Itoa(attempt+1) + ":1"})
		if answer.status != 200 {
			t.Fatalf("the password step: %s", answer.rawBody)
		}
		next := testHarness.do(request{method: http.MethodPost, path: "/api/v1/auth/second-factor/recovery",
			body: map[string]any{"pending_token": answer.data(t)["pending_token"], "code": "nope"}, remoteAddr: "198.51.100." + strconv.Itoa(attempt+1) + ":1"})
		statuses[next.status]++
	}
	if statuses[401] > 5 || statuses[429] < 7 {
		t.Fatalf("new tokens bought new guesses: %v", statuses)
	}
}

func TestSignInRulesLeaveSomethingToMeetThemWith(t *testing.T) {
	testHarness := newHarness(t)
	rules := testHarness.asAdmin(http.MethodGet, "/api/v1/admin/sign-in-security", nil).data(t)
	if rules["totp"] != true || rules["passkeys"] != true || rules["required"] != false {
		t.Fatalf("got %v", rules)
	}
	want(t, testHarness.policy(false, false, true), 422, "error.second_factor_no_method")
	want(t, testHarness.policy(false, true, true), 409, "error.second_factor_passkeys_only") // no https here
	want(t, testHarness.policy(false, false, false), 200, "")
	want(t, testHarness.asUser(http.MethodGet, "/api/v1/admin/sign-in-security", nil), 403, "")
	want(t, testHarness.at(testHarness.userToken, "totp/setup", map[string]any{}), 403, "error.second_factor_method_off")
	want(t, testHarness.at(testHarness.userToken, "passkeys/options", map[string]any{}), 403, "error.second_factor_method_off")
}

func TestSwitchingAMethodOffStopsAskingForIt(t *testing.T) {
	testHarness := newHarness(t)
	owned, _ := testHarness.addPasskey(testHarness.userToken, "")
	want(t, testHarness.policy(true, false, false), 200, "")
	if testHarness.firstStep(testPassword).sessionCookie() == "" {
		t.Fatal("asked for a factor that is switched off")
	}
	want(t, testHarness.at("", "passkeys/login/options", map[string]any{}), 403, "error.second_factor_method_off")
	want(t, testHarness.policy(true, true, false), 200, "")
	want(t, testHarness.signInWithPasskey(owned, testOrigin), 200, "")
}

func TestDemandedSecondFactorComesBeforeEverythingElse(t *testing.T) {
	testHarness := newHarness(t)
	want(t, testHarness.policy(true, true, true), 200, "")
	designs := func(token string) response {
		return testHarness.do(request{method: http.MethodGet, path: "/api/v1/designs", token: token})
	}
	want(t, designs(testHarness.userToken), 403, "error.second_factor_setup_required")
	want(t, testHarness.asAdmin(http.MethodGet, "/api/v1/admin/users", nil), 403, "error.second_factor_setup_required")
	if testHarness.asUser(http.MethodGet, "/api/v1/auth/me", nil).data(t)["second_factor_setup_required"] != true {
		t.Fatal("the app is not told")
	}

	_, _ = testHarness.addPasskey(testHarness.userToken, "")
	want(t, designs(testHarness.userToken), 200, "")
	id := testHarness.scalar("SELECT id FROM user_passkeys")
	want(t, testHarness.at(testHarness.userToken, "passkeys/"+id+"/delete", map[string]any{"password": testPassword}), 409, "error.second_factor_last")

	testHarness.database.Exec("UPDATE app_settings SET value = '0' WHERE key = 'second_factor_required'")
	want(t, testHarness.at(testHarness.userToken, "passkeys/"+id+"/delete", map[string]any{"password": "wrong"}), 422, "error.wrong_password")
	want(t, testHarness.at(testHarness.adminToken, "passkeys/"+id+"/delete", map[string]any{"password": testPassword}), 404, "")
	want(t, testHarness.at(testHarness.userToken, "passkeys/"+id+"/delete", map[string]any{"password": testPassword}), 200, "")
	if left := testHarness.count("SELECT COUNT(*) FROM user_recovery_codes"); left != 0 {
		t.Fatalf("%d codes outlived the factor", left)
	}
}

func TestAddingAFactorAsksForThePasswordOnceItMatters(t *testing.T) {
	testHarness := newHarness(t)
	testHarness.addPasskey(testHarness.userToken, "")
	want(t, testHarness.at(testHarness.userToken, "passkeys/options", map[string]any{}), 422, "error.wrong_password")
	if _, codes := testHarness.addPasskey(testHarness.userToken, testPassword); len(codes) != 0 {
		t.Fatal("a second factor must not replace the codes")
	}
}

func TestSSOIsExcusedUnlessTheMemberWantsBoth(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, nil)
	testHarness.linkSSO(provider, testHarness.userToken, testHarness.userID, testPassword)
	owned, _ := testHarness.addPasskey(testHarness.userToken, "")
	want(t, testHarness.policy(true, true, true), 200, "")
	testHarness.database.Exec("DELETE FROM user_passkeys")

	answer := testHarness.signInWithSSO(provider)
	expectReturn(t, answer, "sso", "session")
	token := answer.sessionCookie()
	want(t, testHarness.do(request{method: http.MethodGet, path: "/api/v1/designs", token: token}), 200, "")
	// The same account with its password is not excused.
	password := want(t, testHarness.firstStep(testPassword), 200, "")
	if password.data(t)["second_factor_setup_required"] != true {
		t.Fatal("the password sign-in was excused too")
	}

	// Changing the password keeps the session what it was.
	changed := want(t, testHarness.do(request{method: http.MethodPost, path: "/api/v1/users/" + testHarness.publicID(testHarness.userID) + "/change-password",
		token: token, body: map[string]any{"current_password": testPassword, "new_password": testPassword + "!"}}), 200, "")
	token = changed.sessionCookie()
	want(t, testHarness.do(request{method: http.MethodGet, path: "/api/v1/designs", token: token}), 200, "")

	owned, _ = testHarness.addPasskey(token, "")
	want(t, testHarness.from(testOrigin, token, http.MethodPut, "after-sso", map[string]any{"enabled": true}), 200, "")
	answer = testHarness.signInWithSSO(provider)
	if location := answer.recorder.Header().Get("Location"); location != "/?sso=second_factor" {
		t.Fatalf("sent to %q", location)
	}
	if answer.sessionCookie() != "" {
		t.Fatal("signed in before the second step")
	}
	step := ""
	for _, cookie := range answer.recorder.Result().Cookies() {
		if cookie.Name == "meshdepot_second_step" && cookie.HttpOnly {
			step = cookie.Value
		}
	}
	open := want(t, testHarness.do(request{method: http.MethodGet, path: "/api/v1/auth/second-factor",
		headers: map[string]string{"Cookie": "meshdepot_second_step=" + step}}), 200, "").data(t)
	options := testHarness.at("", "second-factor/passkey/options", map[string]any{"pending_token": open["pending_token"]}).data(t)
	done := want(t, testHarness.at("", "second-factor/passkey", map[string]any{
		"pending_token": open["pending_token"], "credential": owned.get(options, testOrigin)}), 200, "")
	if done.data(t)["second_factor_setup_required"] != false || testHarness.scalarInt("SELECT sso FROM sessions WHERE id = ?", done.sessionCookie()) != 1 {
		t.Fatal("the session no longer counts as single sign-on")
	}
	want(t, testHarness.from(testOrigin, token, http.MethodPut, "after-sso", map[string]any{"enabled": false}), 422, "error.wrong_password")
}

func TestAnAccountWithoutAPasswordConfirmsByAFreshSignIn(t *testing.T) {
	testHarness := newHarness(t)
	testHarness.addPasskey(testHarness.userToken, "")
	testHarness.database.Exec("UPDATE users SET hash = '' WHERE id = ?", testHarness.userID)
	want(t, testHarness.at(testHarness.userToken, "recovery-codes", map[string]any{}), 200, "")
	// A session from an hour ago, as another process would find it.
	testHarness.insertRow("INSERT INTO sessions (id, user_id, persistent, expires_at, created_at) VALUES ('old', ?, 0, datetime('now', '+1 day'), datetime('now', '-1 hour'))", testHarness.userID)
	want(t, testHarness.at("old", "recovery-codes", map[string]any{}), 403, "error.sign_in_again")
}

func TestPasskeysDoNotOpenWhatPasswordsMayNot(t *testing.T) {
	testHarness := newHarness(t)
	testHarness.configureSSO(newFakeProvider(t), map[string]any{"password_login": false})
	member, _ := testHarness.addPasskey(testHarness.userToken, "")
	admin, _ := testHarness.addPasskey(testHarness.adminToken, "")
	want(t, testHarness.signInWithPasskey(member, testOrigin), 403, "error.password_login_disabled")
	want(t, testHarness.signInWithPasskey(admin, testOrigin), 200, "")
}

func TestAdministratorsResetALostSecondFactor(t *testing.T) {
	testHarness := newHarness(t)
	testHarness.addPasskey(testHarness.userToken, "")
	path := func(id int) string { return "/api/v1/admin/users/" + testHarness.publicID(id) }
	hasOne := func() any {
		return testHarness.asAdmin(http.MethodGet, path(testHarness.userID)+"/detail", nil).data(t)["second_factor"]
	}
	if hasOne() != float64(1) {
		t.Fatalf("got %v", hasOne())
	}
	want(t, testHarness.asUser(http.MethodDelete, path(testHarness.userID)+"/second-factor", nil), 403, "")
	want(t, testHarness.asAdmin(http.MethodDelete, path(testHarness.adminID)+"/second-factor", nil), 409, "error.second_factor_own_reset")
	want(t, testHarness.asAdmin(http.MethodDelete, path(testHarness.userID)+"/second-factor", nil), 200, "")
	if hasOne() != float64(0) || testHarness.firstStep(testPassword).sessionCookie() == "" {
		t.Fatal("still locked")
	}
	want(t, testHarness.asUser(http.MethodGet, "/api/v1/auth/me", nil), 401, "")
}

func TestOwnSignInsDoNotBuyGuessesAtSomebodyElse(t *testing.T) {
	testHarness := newHarness(t)
	guess := func() int {
		return testHarness.at("", "login", map[string]any{"email": "administrator", "password": "nope"}).status
	}
	for attempt := 0; attempt < 10; attempt++ {
		if status := guess(); status != 401 {
			t.Fatalf("attempt %d: %d", attempt, status)
		}
		want(t, testHarness.firstStep(testPassword), 200, "")
	}
	if status := guess(); status != 429 {
		t.Fatalf("still guessing: %d", status)
	}
}

func TestAResetPasswordComesBeforePasskeys(t *testing.T) {
	testHarness := newHarness(t)
	owned, _ := testHarness.addPasskey(testHarness.userToken, "")
	reset := map[string]any{"new_password": "temporary-one"}
	want(t, testHarness.asAdmin(http.MethodPost, "/api/v1/admin/users/"+testHarness.publicID(testHarness.userID)+"/reset-password", reset), 200, "")
	want(t, testHarness.signInWithPasskey(owned, testOrigin), 403, "error.passkey_password_first")

	first := want(t, testHarness.firstStep("temporary-one"), 200, "").data(t)
	options := want(t, testHarness.at("", "second-factor/passkey/options", map[string]any{"pending_token": first["pending_token"]}), 200, "").data(t)
	session := want(t, testHarness.at("", "second-factor/passkey", map[string]any{
		"pending_token": first["pending_token"], "credential": owned.get(options, testOrigin),
	}), 200, "").sessionCookie()
	password := map[string]any{"password": "temporary-one"}
	for _, path := range []string{"passkeys/options", "passkeys", "totp/setup", "totp/enable", "totp/disable", "recovery-codes"} {
		want(t, testHarness.at(session, path, password), 403, "error.password_change_required")
	}
	changed := want(t, testHarness.do(request{method: http.MethodPost, token: session,
		path: "/api/v1/users/" + testHarness.publicID(testHarness.userID) + "/force-password",
		body: map[string]any{"new_password": "the-final-one"}}), 200, "")
	want(t, testHarness.at(changed.sessionCookie(), "passkeys/options", map[string]any{"password": "the-final-one"}), 200, "")
	want(t, testHarness.signInWithPasskey(owned, testOrigin), 200, "")
}

func TestAResetEndsASignInHalfDone(t *testing.T) {
	testHarness := newHarness(t)
	owned, _ := testHarness.addPasskey(testHarness.userToken, "")
	first := want(t, testHarness.firstStep(testPassword), 200, "").data(t)
	pending := map[string]any{"pending_token": first["pending_token"]}
	options := want(t, testHarness.at("", "second-factor/passkey/options", pending), 200, "").data(t)
	want(t, testHarness.asAdmin(http.MethodPost, "/api/v1/admin/users/"+testHarness.publicID(testHarness.userID)+"/reset-password",
		map[string]any{"new_password": "temporary-one"}), 200, "")
	want(t, testHarness.at("", "second-factor/passkey", map[string]any{
		"pending_token": first["pending_token"], "credential": owned.get(options, testOrigin),
	}), 401, "error.totp_expired")
	want(t, testHarness.at("", "second-factor/passkey/options", pending), 401, "error.totp_expired")
}
