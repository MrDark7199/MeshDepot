package platforms

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"meshdepot/internal/platforms/tor"
)

// Switched off, and switched on with nothing listening: both end at the platform.
func TestWithoutTorEverythingGoesOutDirectly(t *testing.T) {
	previous := tor.SocksAddr
	tor.SocksAddr = "127.0.0.1:1"
	t.Cleanup(func() { tor.SocksAddr = previous })

	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(responseWriter http.ResponseWriter, request *http.Request) {
		calls++
		_, _ = responseWriter.Write(append([]byte("solid part\n"), make([]byte, 4096)...))
	}))
	defer server.Close()

	for name, supervisor := range map[string]*tor.Supervisor{"off": nil, "unreachable": tor.New("")} {
		calls = 0
		deps := Deps{Tor: supervisor}
		if _, status := deps.torOrDirectGet(context.Background(), server.URL, nil); status != 200 {
			t.Errorf("%s: GET answered %d", name, status)
		}
		if _, status := deps.torOrDirectPost(context.Background(), server.URL, "{}", nil); status != 200 {
			t.Errorf("%s: POST answered %d", name, status)
		}
		target := filepath.Join(t.TempDir(), "part.stl")
		if !deps.torOrDirectDownloadFileTo(context.Background(), server.URL+"/part.stl", target, nil) {
			t.Errorf("%s: the file was not loaded", name)
		}
		if _, failure := os.Stat(target); failure != nil {
			t.Errorf("%s: %v", name, failure)
		}
		if calls != 3 {
			t.Errorf("%s: %d requests instead of 3", name, calls)
		}
	}
}
