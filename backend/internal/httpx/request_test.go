package httpx

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// resetTrustedProxies restores the package default so tests stay independent.
func resetTrustedProxies(t *testing.T) {
	t.Helper()
	t.Cleanup(func() { SetTrustedProxies(nil) })
}

func TestDecodeJSONReadsBody(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"name":"ada","count":3}`))
	var target struct {
		Name  string `json:"name"`
		Count int    `json:"count"`
	}
	if failure := DecodeJSON(request, &target); failure != nil {
		t.Fatalf("decode: %v", failure)
	}
	if target.Name != "ada" || target.Count != 3 {
		t.Fatalf("unexpected target %+v", target)
	}
}

// A DELETE without a body is a normal case and must not become a 422.
func TestDecodeJSONAcceptsEmptyBody(t *testing.T) {
	request := httptest.NewRequest(http.MethodDelete, "/", strings.NewReader(""))
	target := struct {
		Name string `json:"name"`
	}{Name: "unchanged"}

	if failure := DecodeJSON(request, &target); failure != nil {
		t.Fatalf("an empty body reported an error: %v", failure)
	}
	if target.Name != "unchanged" {
		t.Fatalf("the target was overwritten: %+v", target)
	}
}

func TestDecodeJSONReportsBrokenJSON(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"name":`))
	var target map[string]any
	if failure := DecodeJSON(request, &target); failure == nil {
		t.Fatal("broken JSON did not report an error")
	}
}

// The body is capped at 1 MiB, so a huge upload cannot be turned into memory
// pressure through a JSON endpoint.
func TestDecodeJSONTruncatesOversizedBody(t *testing.T) {
	oversized := `{"note":"` + strings.Repeat("a", 2<<20) + `"}`
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(oversized))
	var target map[string]any
	if failure := DecodeJSON(request, &target); failure == nil {
		t.Fatal("a body beyond the limit was decoded completely")
	}
}

func TestClientIPUsesRemoteAddressWithoutProxies(t *testing.T) {
	resetTrustedProxies(t)
	SetTrustedProxies(nil)

	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.RemoteAddr = "203.0.113.9:41234"
	if address := ClientIP(request); address != "203.0.113.9" {
		t.Fatalf("unexpected address %q", address)
	}
}

// Without a configured proxy the header is attacker controlled: honouring it
// would let a client walk through the login rate limit with a fresh value per
// request.
func TestClientIPIgnoresHeaderFromUntrustedPeer(t *testing.T) {
	resetTrustedProxies(t)
	SetTrustedProxies(nil)

	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.RemoteAddr = "203.0.113.9:41234"
	request.Header.Set("X-Real-IP", "10.1.2.3")
	if address := ClientIP(request); address != "203.0.113.9" {
		t.Fatalf("the header was believed: %q", address)
	}
}

func TestClientIPHonoursHeaderFromTrustedProxy(t *testing.T) {
	resetTrustedProxies(t)
	if invalid := SetTrustedProxies([]string{"172.18.0.0/16"}); len(invalid) != 0 {
		t.Fatalf("a valid CIDR was rejected: %v", invalid)
	}

	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.RemoteAddr = "172.18.0.5:41234"
	request.Header.Set("X-Real-IP", " 203.0.113.9 ")
	if address := ClientIP(request); address != "203.0.113.9" {
		t.Fatalf("the header of a trusted proxy was ignored: %q", address)
	}
}

func TestClientIPFallsBackWhenTrustedProxySendsGarbage(t *testing.T) {
	resetTrustedProxies(t)
	SetTrustedProxies([]string{"172.18.0.5"})

	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.RemoteAddr = "172.18.0.5:41234"
	request.Header.Set("X-Real-IP", "not an address")
	if address := ClientIP(request); address != "172.18.0.5" {
		t.Fatalf("an unparsable header value was not discarded: %q", address)
	}
}

func TestClientIPReadsForwardedFor(t *testing.T) {
	resetTrustedProxies(t)
	SetTrustedProxies([]string{"172.18.0.0/16"})
	for _, testCase := range []struct{ name, remote, forwarded, real, want string }{
		{"one proxy", "172.18.0.5:1", "203.0.113.9", "", "203.0.113.9"},
		{"the front is the client's own claim", "172.18.0.5:1", "10.0.0.1, 203.0.113.9", "", "203.0.113.9"},
		{"two proxies", "172.18.0.5:1", "203.0.113.9, 172.18.0.6", "", "203.0.113.9"},
		{"both agree", "172.18.0.5:1", "203.0.113.9", "203.0.113.9", "203.0.113.9"},
		{"one of them is made up", "172.18.0.5:1", "203.0.113.9", "10.1.2.3", "172.18.0.5"},
		{"two proxies, both headers", "172.18.0.5:1", "203.0.113.9, 172.18.0.6", "172.18.0.6", "203.0.113.9"},
		{"made up in front of a trusted address", "172.18.0.5:1", "203.0.113.9", "172.18.0.77", "172.18.0.5"},
		{"garbage at the end", "172.18.0.5:1", "203.0.113.9, nonsense", "", "172.18.0.5"},
		{"sent by a stranger", "203.0.113.7:1", "10.0.0.1", "", "203.0.113.7"},
	} {
		request := httptest.NewRequest(http.MethodGet, "/", nil)
		request.RemoteAddr = testCase.remote
		if testCase.forwarded != "" {
			request.Header.Set("X-Forwarded-For", testCase.forwarded)
		}
		if testCase.real != "" {
			request.Header.Set("X-Real-IP", testCase.real)
		}
		if address := ClientIP(request); address != testCase.want {
			t.Errorf("%s: got %q, want %q", testCase.name, address, testCase.want)
		}
	}
}

func TestNoteForwardingRemembersOnlyAProxyNearby(t *testing.T) {
	resetTrustedProxies(t)
	untrustedProxy.Store(nil)
	t.Cleanup(func() { untrustedProxy.Store(nil) })
	SetTrustedProxies([]string{"172.18.0.5"})
	note := func(remote, forwarded string) string {
		request := httptest.NewRequest(http.MethodGet, "/", nil)
		request.RemoteAddr = remote
		request.Header.Set("X-Forwarded-For", forwarded)
		NoteForwarding(request)
		return UntrustedProxy()
	}
	for _, quiet := range [][2]string{{"203.0.113.9:1", "1.2.3.4"}, {"172.18.0.5:1", "1.2.3.4"}, {"172.18.0.6:1", ""}} {
		if got := note(quiet[0], quiet[1]); got != "" {
			t.Fatalf("%v was noted as %q", quiet, got)
		}
	}
	if got := note("172.18.0.6:1", "1.2.3.4"); got != "172.18.0.6" {
		t.Fatalf("got %q", got)
	}
}

func TestClientIPWithoutPortInRemoteAddress(t *testing.T) {
	resetTrustedProxies(t)
	SetTrustedProxies(nil)

	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.RemoteAddr = "203.0.113.9"
	if address := ClientIP(request); address != "203.0.113.9" {
		t.Fatalf("unexpected address %q", address)
	}
}

func TestClientIPWithoutAnyAddress(t *testing.T) {
	resetTrustedProxies(t)
	SetTrustedProxies(nil)

	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.RemoteAddr = ""
	if address := ClientIP(request); address != "unknown" {
		t.Fatalf("unexpected address %q", address)
	}
}

func TestSetTrustedProxiesAcceptsPlainIPv4AndIPv6(t *testing.T) {
	resetTrustedProxies(t)
	if invalid := SetTrustedProxies([]string{"172.18.0.5", "2001:db8::1"}); len(invalid) != 0 {
		t.Fatalf("plain addresses were rejected: %v", invalid)
	}

	ipv4Request := httptest.NewRequest(http.MethodGet, "/", nil)
	ipv4Request.RemoteAddr = "172.18.0.5:41234"
	ipv4Request.Header.Set("X-Real-IP", "203.0.113.9")
	if address := ClientIP(ipv4Request); address != "203.0.113.9" {
		t.Fatalf("the IPv4 proxy is not trusted: %q", address)
	}

	ipv6Request := httptest.NewRequest(http.MethodGet, "/", nil)
	ipv6Request.RemoteAddr = "[2001:db8::1]:41234"
	ipv6Request.Header.Set("X-Real-IP", "203.0.113.9")
	if address := ClientIP(ipv6Request); address != "203.0.113.9" {
		t.Fatalf("the IPv6 proxy is not trusted: %q", address)
	}

	strangerRequest := httptest.NewRequest(http.MethodGet, "/", nil)
	strangerRequest.RemoteAddr = "172.18.0.6:41234"
	strangerRequest.Header.Set("X-Real-IP", "203.0.113.9")
	if address := ClientIP(strangerRequest); address != "172.18.0.6" {
		t.Fatalf("a neighbouring address was trusted too: %q", address)
	}
}

func TestSetTrustedProxiesReportsInvalidEntries(t *testing.T) {
	resetTrustedProxies(t)
	invalid := SetTrustedProxies([]string{" 10.0.0.0/8 ", "", "   ", "not-an-address", "10.0.0.0/99"})

	if len(invalid) != 2 {
		t.Fatalf("expected 2 invalid entries, got %v", invalid)
	}
	if invalid[0] != "not-an-address" || invalid[1] != "10.0.0.0/99" {
		t.Fatalf("unexpected invalid entries %v", invalid)
	}

	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.RemoteAddr = "10.5.6.7:41234"
	request.Header.Set("X-Real-IP", "203.0.113.9")
	if address := ClientIP(request); address != "203.0.113.9" {
		t.Fatalf("the padded CIDR was not applied: %q", address)
	}
}

// Reconfiguring must replace the list, not add to it.
func TestSetTrustedProxiesReplacesPreviousList(t *testing.T) {
	resetTrustedProxies(t)
	SetTrustedProxies([]string{"172.18.0.0/16"})
	SetTrustedProxies([]string{"10.0.0.0/8"})

	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.RemoteAddr = "172.18.0.5:41234"
	request.Header.Set("X-Real-IP", "203.0.113.9")
	if address := ClientIP(request); address != "172.18.0.5" {
		t.Fatalf("the old entry is still active: %q", address)
	}
}

// X-Forwarded-Host is believed only from a trusted proxy: anyone else could
// name whatever host passes the origin check.
func TestForwardedHostOnlyFromATrustedProxy(t *testing.T) {
	resetTrustedProxies(t)
	request := httptest.NewRequest(http.MethodPost, "/", nil)
	request.RemoteAddr = "10.0.0.2:40000"
	request.Header.Set("X-Forwarded-Host", "meshdepot.example.internal, other.example")

	if host := ForwardedHost(request); host != "" {
		t.Fatalf("an untrusted peer was believed: %q", host)
	}
	SetTrustedProxies([]string{"10.0.0.2"})
	if host := ForwardedHost(request); host != "meshdepot.example.internal" {
		t.Fatalf("the trusted proxy's host came back as %q", host)
	}
}

func TestAClientBehindAForgottenProxyIsNotLocal(t *testing.T) {
	resetTrustedProxies(t)
	SetTrustedProxies(nil)
	for _, testCase := range []struct {
		forwarded, proto string
		want             bool
	}{
		{"", "", true}, {"192.168.1.7", "http", true}, {"203.0.113.9", "https", true}, {"203.0.113.9", "http", false},
	} {
		request := httptest.NewRequest(http.MethodGet, "/", nil)
		request.RemoteAddr = "172.18.0.6:1"
		request.Header.Set("X-Forwarded-For", testCase.forwarded)
		request.Header.Set("X-Forwarded-Proto", testCase.proto)
		if got := IsLocalClient(request); got != testCase.want {
			t.Errorf("%+v: got %v", testCase, got)
		}
	}
}
