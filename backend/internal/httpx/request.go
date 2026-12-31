package httpx

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"strings"
	"sync/atomic"

	"meshdepot/internal/logx"
)

// DecodeJSON reads the body as JSON into target. An empty body is allowed and
// leaves target unchanged.
func DecodeJSON(request *http.Request, target any) error {
	body, failure := io.ReadAll(io.LimitReader(request.Body, 1<<20))
	if failure != nil {
		return failure
	}
	if len(body) == 0 {
		return nil
	}
	return json.Unmarshal(body, target)
}

// trustedProxies are the networks whose word about the client ClientIP believes.
// Empty by default: the standard deployment publishes the app port directly, and
// there any client can set the header itself.
var trustedProxies []*net.IPNet

// SetTrustedProxies takes CIDRs or plain IPs; invalid entries are reported and
// ignored. Call once at startup.
func SetTrustedProxies(entries []string) []string {
	var networks []*net.IPNet
	var invalid []string
	for _, entry := range entries {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		if _, network, failure := net.ParseCIDR(entry); failure == nil {
			networks = append(networks, network)
			continue
		}
		if ip := net.ParseIP(entry); ip != nil {
			bits := 32
			if ip.To4() == nil {
				bits = 128
			}
			networks = append(networks, &net.IPNet{IP: ip, Mask: net.CIDRMask(bits, bits)})
			continue
		}
		invalid = append(invalid, entry)
	}
	trustedProxies = networks
	return invalid
}

// ClientIP is the address of the client. What the headers say about it counts
// only from a configured trusted proxy - otherwise it is attacker controlled, and
// a client could send a fresh value per request and walk through the login rate
// limit.
//
// A proxy usually sets one of X-Real-IP and X-Forwarded-For and passes the other
// on as the client sent it. Where both are there and differ, nothing tells which
// one is made up, and the proxy's own address is used. Behind two proxies they
// differ rightly: X-Real-IP is the nearer one then, and last in the list.
func ClientIP(request *http.Request) string {
	remote := remoteIP(request)
	if isTrustedProxy(remote) {
		real, forwarded := realIP(request), forwardedIP(request)
		hops := forwardedHops(request)
		switch {
		case forwarded == "":
			forwarded = real
		case real != "" && real != forwarded && real != hops[len(hops)-1]:
			forwarded = ""
		}
		if forwarded != "" {
			return forwarded
		}
	}
	if remote != "" {
		return remote
	}
	return "unknown"
}

func realIP(request *http.Request) string {
	if parsed := net.ParseIP(strings.TrimSpace(request.Header.Get("X-Real-IP"))); parsed != nil {
		return parsed.String()
	}
	return ""
}

func forwardedHops(request *http.Request) []string {
	hops := strings.Split(strings.Join(request.Header.Values("X-Forwarded-For"), ","), ",")
	for index := range hops {
		hops[index] = strings.TrimSpace(hops[index])
	}
	return hops
}

// forwardedIP reads X-Forwarded-For from the end, where each proxy adds whom it
// was talking to, and stops at the first address that is no trusted proxy. What
// is further to the front is the sender's own claim.
func forwardedIP(request *http.Request) string {
	hops := forwardedHops(request)
	for index := len(hops) - 1; index >= 0; index-- {
		parsed := net.ParseIP(hops[index])
		if parsed == nil {
			return ""
		}
		if !isTrustedProxy(parsed.String()) {
			return parsed.String()
		}
	}
	return ""
}

// untrustedProxy is the last address on this network that forwarded a request
// without being listed as a trusted proxy.
var untrustedProxy atomic.Pointer[string]

// UntrustedProxy is that address, or "" while there was none.
func UntrustedProxy() string {
	if address := untrustedProxy.Load(); address != nil {
		return *address
	}
	return ""
}

// NoteForwarding remembers a proxy the operator forgot to configure. Only one on
// this machine or network: from anywhere else the headers are more likely a
// stranger's invention.
func NoteForwarding(request *http.Request) {
	if request.Header.Get("X-Forwarded-For") == "" && request.Header.Get("X-Real-IP") == "" {
		return
	}
	remote := remoteIP(request)
	if address := net.ParseIP(remote); address == nil || !isLocalAddress(address) || isTrustedProxy(remote) || UntrustedProxy() == remote {
		return
	}
	untrustedProxy.Store(&remote)
	logx.Warnf("[http] %s forwards requests but is not in TRUSTED_PROXIES: every visitor counts as that one device", remote)
}

func remoteIP(request *http.Request) string {
	if host, _, failure := net.SplitHostPort(request.RemoteAddr); failure == nil {
		return host
	}
	return request.RemoteAddr
}

func isTrustedProxy(address string) bool {
	if len(trustedProxies) == 0 {
		return false
	}
	ip := net.ParseIP(address)
	if ip == nil {
		return false
	}
	for _, network := range trustedProxies {
		if network.Contains(ip) {
			return true
		}
	}
	return false
}

// ForwardedHost is the host a trusted reverse proxy says the client asked for,
// or "" when the request did not come through one. A proxy that rewrites Host
// for its upstream still names the original in X-Forwarded-Host.
func ForwardedHost(request *http.Request) string {
	if !isTrustedProxy(remoteIP(request)) {
		return ""
	}
	forwarded := request.Header.Get("X-Forwarded-Host")
	if comma := strings.Index(forwarded, ","); comma >= 0 {
		forwarded = forwarded[:comma]
	}
	return strings.TrimSpace(forwarded)
}

// IsSecureConnection reports whether the request arrived over a connection nobody
// on the way could read. Behind a reverse proxy the last hop is plaintext by
// design, so the proxy's X-Forwarded-Proto is used - but only from one the
// operator configured as trusted, since otherwise it is the sender's own claim.
func IsSecureConnection(request *http.Request) bool {
	if request.TLS != nil {
		return true
	}
	if !isTrustedProxy(remoteIP(request)) {
		return false
	}
	forwarded := strings.ToLower(strings.TrimSpace(request.Header.Get("X-Forwarded-Proto")))
	// A proxy may list the whole chain: "https, http".
	if comma := strings.Index(forwarded, ","); comma >= 0 {
		forwarded = strings.TrimSpace(forwarded[:comma])
	}
	return forwarded == "https"
}

// IsLocalClient reports whether the peer is this machine or its own network,
// where a plaintext connection crosses nothing an outsider could listen on - the
// ordinary case for a self-hosted MeshDepot.
//
// A proxy missing from TRUSTED_PROXIES would make everybody local. Where it says
// itself that the client came over plain HTTP from elsewhere, that is believed: a
// made-up header only shuts its own sender out.
func IsLocalClient(request *http.Request) bool {
	address := net.ParseIP(ClientIP(request))
	if address == nil || !isLocalAddress(address) {
		return false
	}
	origin := net.ParseIP(forwardedIP(request))
	return origin == nil || isLocalAddress(origin) || !strings.EqualFold(strings.TrimSpace(request.Header.Get("X-Forwarded-Proto")), "http")
}

func isLocalAddress(address net.IP) bool {
	return address.IsLoopback() || address.IsPrivate() || address.IsLinkLocalUnicast()
}
