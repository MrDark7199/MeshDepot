package api

import (
	"fmt"
	"net/http"
	"testing"
)

// The session cookie is SameSite=Strict, which keeps other sites out but not
// other origins of the same site: another port on the same host, or another
// host under the same internal domain. Those are refused by what the browser
// says about where a request came from.
func TestCrossOriginWritesWithTheSessionCookieAreRefused(t *testing.T) {
	testHarness := newHarness(t)
	path := fmt.Sprintf("/api/v1/users/%s/profile", testHarness.publicID(testHarness.userID))

	for _, headers := range []map[string]string{
		{"Sec-Fetch-Site": "cross-site"},
		{"Sec-Fetch-Site": "same-site", "Origin": "http://wiki.example.internal"},
		// A browser without Fetch Metadata still sends Origin on a POST.
		{"Origin": "http://wiki.example.internal"},
		{"Origin": "null"},
	} {
		answer := testHarness.do(request{method: http.MethodPut, path: path, token: testHarness.userToken,
			body: map[string]any{"name": "csrf"}, headers: headers})
		if answer.status != http.StatusForbidden {
			t.Fatalf("%v answered %d: %s", headers, answer.status, answer.rawBody)
		}
		if key := answer.errorKey(t); key != "error.cross_origin_request" {
			t.Fatalf("%v produced the error key %q", headers, key)
		}
	}
	if name := testHarness.scalar("SELECT name FROM users WHERE id = ?", testHarness.userID); name != "member" {
		t.Fatalf("the name became %q", name)
	}
}

func TestSameOriginWritesStillWork(t *testing.T) {
	testHarness := newHarness(t)
	path := fmt.Sprintf("/api/v1/users/%s/profile", testHarness.publicID(testHarness.userID))

	for index, headers := range []map[string]string{
		{"Sec-Fetch-Site": "same-origin", "Origin": "http://example.com"},
		// Typed into the address bar, a bookmark: no initiator at all.
		{"Sec-Fetch-Site": "none"},
		// No Fetch Metadata: the Origin has to name this host.
		{"Origin": "http://example.com"},
		// Neither header: not a browser, nothing to forge.
		{},
	} {
		answer := testHarness.do(request{method: http.MethodPut, path: path, token: testHarness.userToken,
			body: map[string]any{"name": fmt.Sprintf("member-%d", index)}, headers: headers})
		if answer.status != http.StatusOK {
			t.Fatalf("%v answered %d: %s", headers, answer.status, answer.rawBody)
		}
	}
}

// Reads change nothing and stay open, or a cross-origin <img> of a cover would
// break.
func TestCrossOriginReadsAreNotAffected(t *testing.T) {
	testHarness := newHarness(t)
	answer := testHarness.do(request{method: http.MethodGet, path: "/api/v1/designs", token: testHarness.userToken,
		headers: map[string]string{"Sec-Fetch-Site": "cross-site"}})
	if answer.status != http.StatusOK {
		t.Fatalf("a cross-site read answered %d: %s", answer.status, answer.rawBody)
	}
}

// The configured APP_URL is the one other origin allowed to write: CORS
// already lets it make credentialed calls.
func TestTheConfiguredAppOriginMayWrite(t *testing.T) {
	testHarness := newHarness(t)
	testHarness.server.Cfg.AppURL = "https://meshdepot.example.internal/"
	path := fmt.Sprintf("/api/v1/users/%s/profile", testHarness.publicID(testHarness.userID))

	answer := testHarness.do(request{method: http.MethodPut, path: path, token: testHarness.userToken,
		body:    map[string]any{"name": "via-app-url"},
		headers: map[string]string{"Sec-Fetch-Site": "same-site", "Origin": "https://meshdepot.example.internal"}})
	if answer.status != http.StatusOK {
		t.Fatalf("the configured origin answered %d: %s", answer.status, answer.rawBody)
	}
}

// The browser extension posts from its own origin with an API key. A page
// cannot attach an Authorization header cross-origin without a preflight that
// CORS refuses, so a bearer request is no forgery.
func TestBearerRequestsFromTheExtensionAreNotRefused(t *testing.T) {
	testHarness := newHarness(t)
	answer := testHarness.do(request{method: http.MethodPost, path: "/api/v1/imports/browser",
		body: map[string]any{}, headers: map[string]string{
			"Sec-Fetch-Site": "cross-site",
			"Origin":         "moz-extension://5d1c1a7e-0000-0000-0000-000000000000",
			"Authorization":  "Bearer mdp_not-a-real-key",
		}})
	if answer.status == http.StatusForbidden && answer.errorKey(t) == "error.cross_origin_request" {
		t.Fatalf("the extension's bearer request was refused as cross-origin")
	}
}
