package api

import (
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"golang.org/x/oauth2"

	"meshdepot/internal/config"
	"meshdepot/internal/sso"
)

const (
	testClientID     = "meshdepot"
	testClientSecret = "client secret for tests"
)

// fakeProvider is an OpenID Connect provider with one person at the keyboard,
// who signs in without being asked. The fields say what it answers.
type fakeProvider struct {
	t        *testing.T
	server   *httptest.Server
	key      *rsa.PrivateKey
	claims   map[string]any // of the id_token, on top of the required ones
	userInfo map[string]any // nil answers 500
	signWith *rsa.PrivateKey
	// Of the last request to sign in.
	nonce, challenge, redirect string
}

func newFakeProvider(t *testing.T) *fakeProvider {
	t.Helper()
	key, failure := rsa.GenerateKey(rand.Reader, 2048)
	if failure != nil {
		t.Fatal(failure)
	}
	provider := &fakeProvider{t: t, key: key, signWith: key, claims: map[string]any{}, userInfo: map[string]any{}}
	reply := func(responseWriter http.ResponseWriter, value any) {
		responseWriter.Header().Set("Content-Type", "application/json")
		json.NewEncoder(responseWriter).Encode(value)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /.well-known/openid-configuration", func(responseWriter http.ResponseWriter, _ *http.Request) {
		reply(responseWriter, map[string]any{
			"issuer": provider.server.URL, "authorization_endpoint": provider.server.URL + "/authorize",
			"token_endpoint": provider.server.URL + "/token", "jwks_uri": provider.server.URL + "/keys",
			"userinfo_endpoint":                     provider.server.URL + "/userinfo",
			"id_token_signing_alg_values_supported": []string{"RS256"},
		})
	})
	mux.HandleFunc("GET /keys", func(responseWriter http.ResponseWriter, _ *http.Request) {
		reply(responseWriter, jose.JSONWebKeySet{Keys: []jose.JSONWebKey{{Key: &key.PublicKey, KeyID: "k", Algorithm: "RS256", Use: "sig"}}})
	})
	mux.HandleFunc("POST /token", func(responseWriter http.ResponseWriter, request *http.Request) {
		id, secret, _ := request.BasicAuth()
		id, _ = url.QueryUnescape(id)
		secret, _ = url.QueryUnescape(secret)
		if id != testClientID || secret != testClientSecret || request.FormValue("code") != "the-code" ||
			request.FormValue("redirect_uri") != provider.redirect ||
			oauth2.S256ChallengeFromVerifier(request.FormValue("code_verifier")) != provider.challenge {
			responseWriter.WriteHeader(http.StatusBadRequest)
			return
		}
		reply(responseWriter, map[string]any{"access_token": "token", "token_type": "Bearer", "id_token": provider.idToken()})
	})
	mux.HandleFunc("GET /userinfo", func(responseWriter http.ResponseWriter, _ *http.Request) {
		if provider.userInfo == nil {
			responseWriter.WriteHeader(http.StatusInternalServerError)
			return
		}
		answer := map[string]any{"sub": provider.allClaims()["sub"]}
		for key, value := range provider.userInfo {
			answer[key] = value
		}
		reply(responseWriter, answer)
	})
	provider.server = httptest.NewServer(mux)
	t.Cleanup(provider.server.Close)
	return provider
}

func (provider *fakeProvider) allClaims() map[string]any {
	claims := map[string]any{
		"iss": provider.server.URL, "aud": testClientID, "sub": "person-1", "nonce": provider.nonce,
		"iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix(),
	}
	for key, value := range provider.claims {
		claims[key] = value
	}
	return claims
}

func (provider *fakeProvider) idToken() string {
	signer, failure := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: jose.JSONWebKey{Key: provider.signWith, KeyID: "k"}}, nil)
	if failure != nil {
		provider.t.Fatal(failure)
	}
	payload, _ := json.Marshal(provider.allClaims())
	signed, failure := signer.Sign(payload)
	if failure != nil {
		provider.t.Fatal(failure)
	}
	token, _ := signed.CompactSerialize()
	return token
}

// configureSSO switches single sign-on on, with changes on top.
func (testHarness *harness) configureSSO(provider *fakeProvider, changes map[string]any) {
	testHarness.t.Helper()
	body := map[string]any{
		"enabled": true, "name": "Test ID", "issuer": provider.server.URL,
		"client_id": testClientID, "client_secret": testClientSecret, "password_login": true,
	}
	for key, value := range changes {
		body[key] = value
	}
	if answer := testHarness.asAdmin(http.MethodPut, "/api/v1/admin/sso", body); answer.status != http.StatusOK {
		testHarness.t.Fatalf("configure: %d %s", answer.status, answer.rawBody)
	}
}

func flowCookie(answer response) string {
	for _, cookie := range answer.recorder.Result().Cookies() {
		if cookie.Name == ssoCookie {
			return cookie.Value
		}
	}
	return ""
}

// visit goes to the address the app sent the browser to, and returns the state.
func (provider *fakeProvider) visit(address string) string {
	provider.t.Helper()
	parsed, failure := url.Parse(address)
	if failure != nil || !strings.HasPrefix(address, provider.server.URL+"/authorize") {
		provider.t.Fatalf("sent to %q", address)
	}
	query := parsed.Query()
	provider.nonce, provider.challenge, provider.redirect = query.Get("nonce"), query.Get("code_challenge"), query.Get("redirect_uri")
	if query.Get("code_challenge_method") != "S256" || provider.nonce == "" {
		provider.t.Fatalf("no PKCE or nonce in %q", address)
	}
	return query.Get("state")
}

func (testHarness *harness) callback(cookie, query string) response {
	testHarness.t.Helper()
	return testHarness.do(request{method: http.MethodGet, path: ssoCallbackPath + "?" + query, headers: map[string]string{"Cookie": ssoCookie + "=" + cookie}})
}

func (testHarness *harness) signInWithSSO(provider *fakeProvider) response {
	testHarness.t.Helper()
	start := testHarness.anonymous(http.MethodGet, "/api/v1/auth/sso/login", nil)
	state := provider.visit(start.recorder.Header().Get("Location"))
	return testHarness.callback(flowCookie(start), "code=the-code&state="+state)
}

func (testHarness *harness) linkSSO(provider *fakeProvider, token string, userID int, password string) response {
	testHarness.t.Helper()
	start := testHarness.do(request{method: http.MethodPost, token: token,
		path: "/api/v1/users/" + testHarness.publicID(userID) + "/sso", body: map[string]any{"password": password}})
	if start.status != http.StatusOK {
		return start
	}
	state := provider.visit(start.data(testHarness.t)["url"].(string))
	return testHarness.callback(flowCookie(start), "code=the-code&state="+state)
}

func expectReturn(t *testing.T, answer response, key, value string) {
	t.Helper()
	want := "/?" + url.Values{key: {value}}.Encode()
	if got := answer.recorder.Header().Get("Location"); answer.status != http.StatusSeeOther || got != want {
		t.Fatalf("answered %d to %q, want %q", answer.status, got, want)
	}
	if signedIn := answer.sessionCookie() != ""; signedIn != (key == "sso" && value != "linked") {
		t.Fatalf("session issued: %v at %q", signedIn, want)
	}
}

// me returns the account a sign-in ended in.
func (testHarness *harness) me(answer response) map[string]any {
	testHarness.t.Helper()
	return testHarness.do(request{method: http.MethodGet, path: "/api/v1/auth/me", token: answer.sessionCookie()}).data(testHarness.t)
}

func TestSSOIsOffByDefault(t *testing.T) {
	testHarness := newHarness(t)
	info := testHarness.anonymous(http.MethodGet, "/api/v1/auth/sso", nil).data(t)
	if info["enabled"] != false || info["password_login"] != true {
		t.Fatalf("got %v", info)
	}
	expectReturn(t, testHarness.anonymous(http.MethodGet, "/api/v1/auth/sso/login", nil), "sso_error", "error.sso_disabled")
}

func TestSSOCreatesAnAccountOnlyWhenAllowed(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	provider.claims = map[string]any{"preferred_username": "member", "email": "new@example.org"}
	testHarness.configureSSO(provider, nil)
	expectReturn(t, testHarness.signInWithSSO(provider), "sso_error", "error.sso_no_account")

	testHarness.configureSSO(provider, map[string]any{"auto_create": true})
	first := testHarness.signInWithSSO(provider)
	expectReturn(t, first, "sso", "session")
	account := testHarness.me(first)
	// "member" is taken in the harness, and a name signs in too.
	if account["name"] != "member 2" || account["email"] != "new@example.org" || account["admin"] != false {
		t.Fatalf("created %v", account)
	}
	provider.claims["email"] = "moved@example.org"
	if again := testHarness.me(testHarness.signInWithSSO(provider)); again["id"] != account["id"] {
		t.Fatal("the same person got a second account")
	}
	// No password matches the account, not even an empty one.
	for _, password := range []string{"", " ", testPassword} {
		if answer := testHarness.anonymous(http.MethodPost, "/api/v1/auth/login", map[string]any{"email": "member 2", "password": password}); answer.status == http.StatusOK {
			t.Fatalf("signed in with %q", password)
		}
	}
}

func TestSSOLinksByEmailOnlyWhenAllowedAndVerified(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	provider.claims = map[string]any{"email": "USER@example.org", "email_verified": true}
	testHarness.configureSSO(provider, map[string]any{"auto_create": true})
	expectReturn(t, testHarness.signInWithSSO(provider), "sso_error", "error.sso_email_taken")

	testHarness.configureSSO(provider, map[string]any{"auto_create": true, "link_by_email": true})
	provider.claims["email_verified"] = false
	expectReturn(t, testHarness.signInWithSSO(provider), "sso_error", "error.sso_email_taken")
	// Vouched for elsewhere, so not for the address in the id_token.
	delete(provider.claims, "email_verified")
	provider.userInfo = map[string]any{"email": "other@example.org", "email_verified": true}
	expectReturn(t, testHarness.signInWithSSO(provider), "sso_error", "error.sso_email_taken")

	provider.claims["email_verified"] = true
	answer := testHarness.signInWithSSO(provider)
	expectReturn(t, answer, "sso", "session")
	if id := testHarness.me(answer)["id"]; id != testHarness.publicID(testHarness.userID) {
		t.Fatalf("signed in to %v", id)
	}
	// A second person with the same address does not get in as well.
	provider.claims["sub"] = "person-2"
	expectReturn(t, testHarness.signInWithSSO(provider), "sso_error", "error.sso_already_linked")
}

func TestSSOLinkingTheOwnAccount(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, nil)
	own := "/api/v1/users/" + testHarness.publicID(testHarness.userID) + "/sso"

	if answer := testHarness.linkSSO(provider, testHarness.userToken, testHarness.userID, "wrong"); answer.status != http.StatusUnprocessableEntity {
		t.Fatalf("a wrong password answered %d", answer.status)
	}
	expectReturn(t, testHarness.linkSSO(provider, testHarness.userToken, testHarness.userID, testPassword), "sso", "linked")
	if state := testHarness.asUser(http.MethodGet, own, nil).data(t); state["linked"] != true || state["can_unlink"] != true {
		t.Fatalf("got %v", state)
	}
	if id := testHarness.me(testHarness.signInWithSSO(provider))["id"]; id != testHarness.publicID(testHarness.userID) {
		t.Fatalf("signed in to %v", id)
	}
	expectReturn(t, testHarness.linkSSO(provider, testHarness.adminToken, testHarness.adminID, testPassword), "sso_error", "error.sso_already_linked")

	if answer := testHarness.asUser(http.MethodDelete, own, nil); answer.status != http.StatusOK {
		t.Fatalf("disconnect answered %d", answer.status)
	}
	expectReturn(t, testHarness.signInWithSSO(provider), "sso_error", "error.sso_no_account")
}

func TestSSOKeepsTheOnlyWayIn(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	provider.claims = map[string]any{"preferred_username": "nora"}
	testHarness.configureSSO(provider, map[string]any{"auto_create": true})
	answer := testHarness.signInWithSSO(provider)
	own := "/api/v1/users/" + testHarness.me(answer)["id"].(string) + "/sso"
	if refused := testHarness.do(request{method: http.MethodDelete, path: own, token: answer.sessionCookie()}); refused.status != http.StatusConflict {
		t.Fatalf("disconnect answered %d", refused.status)
	}
}

func TestSSORefusesADeactivatedAccount(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, nil)
	testHarness.linkSSO(provider, testHarness.userToken, testHarness.userID, testPassword)
	testHarness.database.Exec("UPDATE users SET state = 'inactive' WHERE id = ?", testHarness.userID)
	expectReturn(t, testHarness.signInWithSSO(provider), "sso_error", "error.account_deactivated")
}

func TestSSOSkipsTheOwnSecondFactorAndRemembers(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, nil)
	testHarness.linkSSO(provider, testHarness.userToken, testHarness.userID, testPassword)
	secret, _ := testHarness.server.Crypto.Encrypt("JBSWY3DPEHPK3PXP", testHarness.userID)
	testHarness.database.Exec("UPDATE users SET totp_secret = ? WHERE id = ?", secret, testHarness.userID)

	start := testHarness.anonymous(http.MethodGet, "/api/v1/auth/sso/login?remember=1", nil)
	state := provider.visit(start.recorder.Header().Get("Location"))
	expectReturn(t, testHarness.callback(flowCookie(start), "code=the-code&state="+state), "sso", "remember")
}

// Everything that makes an answer untrustworthy ends without a session.
func TestSSORefusesForgedAnswers(t *testing.T) {
	stranger, _ := rsa.GenerateKey(rand.Reader, 2048)
	for name, forge := range map[string]func(*fakeProvider){
		"signature":     func(provider *fakeProvider) { provider.signWith = stranger },
		"audience":      func(provider *fakeProvider) { provider.claims["aud"] = "another-app" },
		"issuer":        func(provider *fakeProvider) { provider.claims["iss"] = "https://evil.example" },
		"expired":       func(provider *fakeProvider) { provider.claims["exp"] = time.Now().Add(-time.Hour).Unix() },
		"nonce":         func(provider *fakeProvider) { provider.claims["nonce"] = "from another sign-in" },
		"other subject": func(provider *fakeProvider) { provider.userInfo["sub"] = "person-9" },
	} {
		t.Run(name, func(t *testing.T) {
			testHarness := newHarness(t)
			provider := newFakeProvider(t)
			testHarness.configureSSO(provider, map[string]any{"auto_create": true})
			forge(provider)
			expectReturn(t, testHarness.signInWithSSO(provider), "sso_error", "error.sso_failed")
		})
	}
}

func TestSSOCallbackNeedsTheBrowserThatStarted(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, map[string]any{"auto_create": true})
	start := testHarness.anonymous(http.MethodGet, "/api/v1/auth/sso/login", nil)
	state := provider.visit(start.recorder.Header().Get("Location"))
	other := testHarness.anonymous(http.MethodGet, "/api/v1/auth/sso/login", nil)

	for name, cookie := range map[string]string{"no cookie": "", "made up": "abc", "another browser": flowCookie(other)} {
		t.Run(name, func(t *testing.T) {
			expectReturn(t, testHarness.callback(cookie, "code=the-code&state="+state), "sso_error", "error.sso_expired")
		})
	}
	expectReturn(t, testHarness.callback(flowCookie(start), "code=the-code"), "sso_error", "error.sso_expired")
	expectReturn(t, testHarness.callback(flowCookie(start), "error=access_denied&state="+state), "sso_error", "error.sso_denied")

	for _, cookie := range start.recorder.Result().Cookies() {
		if cookie.Name == ssoCookie && (!cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode) {
			t.Fatalf("the cookie is %+v", cookie)
		}
	}
}

func TestSSOAdminGroupGivesAndTakesOnlyItsOwn(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, map[string]any{"admin_group": "admins", "group_claim": "realm_access.roles"})
	testHarness.linkSSO(provider, testHarness.userToken, testHarness.userID, testPassword)
	in := map[string]any{"realm_access": map[string]any{"roles": []string{"x", "admins"}}}
	out := map[string]any{"realm_access": map[string]any{"roles": []string{"x"}}}
	isAdmin := func(claims map[string]any) bool {
		provider.claims = claims
		return testHarness.me(testHarness.signInWithSSO(provider))["admin"] == true
	}
	if isAdmin(out) || !isAdmin(in) {
		t.Fatal("the group does not decide")
	}
	// The provider could not be asked, which says nothing about the group.
	provider.userInfo = nil
	if !isAdmin(map[string]any{}) {
		t.Fatal("lost the role without an answer about groups")
	}
	provider.userInfo = map[string]any{}
	if isAdmin(out) {
		t.Fatal("kept the role after leaving the group")
	}

	// Given by hand, it is not the group's to take. Saving the form again with the
	// role unchanged must not count as giving it.
	path := "/api/v1/admin/users/" + testHarness.publicID(testHarness.userID)
	isAdmin(in)
	testHarness.asAdmin(http.MethodPut, path, map[string]any{"admin": 1})
	if isAdmin(out) {
		t.Fatal("saving the form made the role permanent")
	}
	testHarness.asAdmin(http.MethodPut, path, map[string]any{"admin": 1})
	if !isAdmin(out) {
		t.Fatal("took a role that was given by hand")
	}
}

// Disconnecting must not be a way to keep a role the group would take back.
func TestSSODisconnectingGivesTheGroupsRoleBack(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, map[string]any{"admin_group": "admins"})
	provider.claims = map[string]any{"groups": []string{"admins"}}
	testHarness.linkSSO(provider, testHarness.userToken, testHarness.userID, testPassword)
	if testHarness.me(testHarness.signInWithSSO(provider))["admin"] != true {
		t.Fatal("the group gave no role")
	}
	own := "/api/v1/users/" + testHarness.publicID(testHarness.userID) + "/sso"
	if answer := testHarness.asUser(http.MethodDelete, own, nil); answer.status != http.StatusOK {
		t.Fatalf("disconnect answered %d", answer.status)
	}
	if testHarness.asUser(http.MethodGet, "/api/v1/auth/me", nil).data(t)["admin"] != false {
		t.Fatal("kept the role without the connection")
	}
}

func TestSSOWithoutPasswordsStillLetsAdministratorsIn(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	login := func(email, password string) response {
		return testHarness.anonymous(http.MethodPost, "/api/v1/auth/login", map[string]any{"email": email, "password": password})
	}
	testHarness.configureSSO(provider, map[string]any{"password_login": false})
	if answer := login("user@example.org", testPassword); answer.status != http.StatusForbidden || answer.errorKey(t) != "error.password_login_disabled" {
		t.Fatalf("a member got %d %s", answer.status, answer.rawBody)
	}
	if answer := login("user@example.org", "wrong"); answer.errorKey(t) != "error.invalid_credentials" {
		t.Fatalf("a wrong password got %s", answer.rawBody)
	}
	if answer := login("admin@example.org", testPassword); answer.status != http.StatusOK {
		t.Fatalf("the administrator got %d", answer.status)
	}
	// Without the provider the form is the only way, so it opens again.
	testHarness.configureSSO(provider, map[string]any{"password_login": false, "enabled": false})
	if answer := login("user@example.org", testPassword); answer.status != http.StatusOK {
		t.Fatalf("with single sign-on off a member got %d", answer.status)
	}
}

func TestTheLastAdministratorWithAPasswordStays(t *testing.T) {
	testHarness := newHarness(t)
	testHarness.database.Exec("DELETE FROM users WHERE id NOT IN (?, ?)", testHarness.adminID, testHarness.userID)
	testHarness.database.Exec("UPDATE users SET admin = 1, hash = '' WHERE id = ?", testHarness.userID)
	path := "/api/v1/admin/users/" + testHarness.publicID(testHarness.adminID)
	if answer := testHarness.asAdmin(http.MethodDelete, path, nil); answer.status != http.StatusConflict || answer.errorKey(t) != "error.last_password_admin" {
		t.Fatalf("got %d %s", answer.status, answer.rawBody)
	}

	testHarness.database.Exec("UPDATE users SET hash = '' WHERE id = ?", testHarness.adminID)
	answer := testHarness.asAdmin(http.MethodPut, "/api/v1/admin/sso", map[string]any{"password_login": false})
	if answer.status != http.StatusConflict {
		t.Fatalf("switching passwords off got %d", answer.status)
	}
}

func TestSSOSettingsKeepTheSecret(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, nil)
	answer := testHarness.asAdmin(http.MethodGet, "/api/v1/admin/sso", nil)
	if strings.Contains(answer.rawBody, testClientSecret) || answer.data(t)["client_secret"] != "***" {
		t.Fatalf("got %s", answer.rawBody)
	}
	var stored string
	testHarness.database.QueryRow("SELECT value FROM app_settings WHERE key = 'sso_client_secret'").Scan(&stored)
	if stored == "" || strings.Contains(stored, testClientSecret) {
		t.Fatalf("stored as %q", stored)
	}
	testHarness.configureSSO(provider, map[string]any{"client_secret": "***", "auto_create": true})
	expectReturn(t, testHarness.signInWithSSO(provider), "sso", "session")

	for key, body := range map[string]map[string]any{
		"error.sso_incomplete":     {"enabled": true, "issuer": provider.server.URL, "password_login": true},
		"error.sso_issuer_invalid": {"issuer": "javascript:alert(1)", "password_login": true},
	} {
		if answer := testHarness.asAdmin(http.MethodPut, "/api/v1/admin/sso", body); answer.errorKey(t) != key {
			t.Errorf("want %s, got %s", key, answer.rawBody)
		}
	}
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/api/v1/admin/sso"}, {http.MethodPut, "/api/v1/admin/sso"}, {http.MethodPost, "/api/v1/admin/sso/test"},
	} {
		if answer := testHarness.asUser(route.method, route.path, map[string]any{}); answer.status != http.StatusForbidden {
			t.Errorf("%s %s answered a member %d", route.method, route.path, answer.status)
		}
	}
}

func TestSSOCheckAcceptsASlashAndTheDiscoveryAddress(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	for suffix, want := range map[string]bool{"": true, "/": true, "/.well-known/openid-configuration": true, "/nothing-here": false} {
		answer := testHarness.asAdmin(http.MethodPost, "/api/v1/admin/sso/test", map[string]any{"issuer": provider.server.URL + suffix})
		if answer.data(t)["ok"] != want {
			t.Errorf("%q: %s", suffix, answer.rawBody)
		}
	}
}

func TestSSOFromTheEnvironmentWins(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.server.SSO = sso.New(testHarness.database, testHarness.server.Crypto, config.OIDC{
		Issuer: provider.server.URL, ClientID: testClientID, ClientSecret: testClientSecret, Name: "Home",
	})
	testHarness.configureSSO(provider, map[string]any{"issuer": "https://elsewhere.example", "enabled": false, "auto_create": true})
	settings := testHarness.asAdmin(http.MethodGet, "/api/v1/admin/sso", nil).data(t)
	if settings["issuer"] != provider.server.URL || settings["enabled"] != true || settings["name"] != "Home" || settings["from_environment"] != true {
		t.Fatalf("got %v", settings)
	}
	expectReturn(t, testHarness.signInWithSSO(provider), "sso", "session")
}

func TestSSORedirectURLFollowsTheConfiguredAddress(t *testing.T) {
	testHarness := newHarness(t)
	redirect := func() string {
		return fmt.Sprint(testHarness.asAdmin(http.MethodGet, "/api/v1/admin/sso", nil).data(t)["redirect_url"])
	}
	if got := redirect(); got != "http://example.com"+ssoCallbackPath {
		t.Fatalf("got %q", got)
	}
	testHarness.server.Cfg.AppURL = "https://mesh.example.org/"
	if got := redirect(); got != "https://mesh.example.org"+ssoCallbackPath {
		t.Fatalf("got %q", got)
	}
}

func TestAResetEndsAnSSOLinkHalfDone(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, nil)
	account := testHarness.publicID(testHarness.userID)
	start := testHarness.do(request{method: http.MethodPost, token: testHarness.userToken,
		path: "/api/v1/users/" + account + "/sso", body: map[string]any{"password": testPassword}})
	state := provider.visit(start.data(t)["url"].(string))
	want(t, testHarness.asAdmin(http.MethodPost, "/api/v1/admin/users/"+account+"/reset-password",
		map[string]any{"new_password": "temporary-one"}), 200, "")
	expectReturn(t, testHarness.callback(flowCookie(start), "code=the-code&state="+state), "sso_error", "error.password_change_required")
}
