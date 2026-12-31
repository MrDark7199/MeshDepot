package platforms

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"meshdepot/internal/config"
	"meshdepot/internal/crypto"
	"meshdepot/internal/db"
	"meshdepot/internal/storage"
)

// miniFactoryStandIn answers for myminifactory.com and its file host.
type miniFactoryStandIn struct {
	http.RoundTripper
	apiStatus int
}

func (standIn miniFactoryStandIn) RoundTrip(request *http.Request) (*http.Response, error) {
	if !strings.HasSuffix(request.URL.Host, "myminifactory.com") {
		return standIn.RoundTripper.RoundTrip(request)
	}
	status, body := http.StatusOK, strings.Repeat("solid lamp ", 50)
	if strings.HasPrefix(request.URL.Path, "/api/") {
		status = standIn.apiStatus
		body = `{"id":5,"name":"Lamp","files":{"items":[{"filename":"lamp.stl","download_url":null},{"filename":"foot.stl","download_url":null}]}}`
	}
	return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: request}, nil
}

// downloadMiniFactory runs a whole download with a resolver that found the given
// redirect target, "" for none.
func downloadMiniFactory(t *testing.T, apiStatus int, target string) (Result, []string, error) {
	t.Helper()
	resolver := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		var asked struct {
			URLs []string `json:"urls"`
		}
		_ = json.NewDecoder(request.Body).Decode(&asked)
		var resolved []map[string]string
		for _, address := range asked.URLs {
			resolved = append(resolved, map[string]string{"url": address, "s3": target})
		}
		_ = json.NewEncoder(writer).Encode(map[string]any{"resolved": resolved})
	}))
	defer resolver.Close()
	previous := http.DefaultTransport
	http.DefaultTransport = miniFactoryStandIn{previous, apiStatus}
	defer func() { http.DefaultTransport = previous }()

	database, failure := db.Open(filepath.Join(t.TempDir(), "paid.db"))
	if failure != nil {
		t.Fatal(failure)
	}
	defer database.Close()
	if failure := db.InitSchema(database); failure != nil {
		t.Fatal(failure)
	}
	secrets := crypto.New("test-key")
	key, _ := secrets.Encrypt("key", 1)
	if _, failure := database.Exec("INSERT INTO platform_accounts (user_id, platform, token, state) VALUES (1, 'myminifactory', ?, 'active')", key); failure != nil {
		t.Fatal(failure)
	}
	var steps []string
	result, failure := MyMiniFactory{Deps{DB: database, Crypto: secrets, Cfg: config.Config{PlaywrightURL: resolver.URL}}}.Download(context.Background(),
		"https://www.myminifactory.com/object/3d-print-lamp-5",
		Owner{ID: 1, Layout: storage.New(t.TempDir()).User("member")},
		func(step, _ string, _, _ int) { steps = append(steps, step) })
	return result, steps, failure
}

func TestRefusedMiniFactoryDownloadNamesTheReason(t *testing.T) {
	cases := []struct {
		name      string
		apiStatus int
		target    string
		want      string
		locked    bool
	}{
		{"paid, sent to the login", 200, "https://www.myminifactory.com/login", MyMiniFactoryRequiresPurchase, true},
		{"paid, relative redirect", 200, "/login", MyMiniFactoryRequiresPurchase, true},
		{"deleted", 404, "", MyMiniFactoryUnavailable, true},
		{"resolver got no answer", 200, "", "error.myminifactory_download_failed", false},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			_, steps, failure := downloadMiniFactory(t, testCase.apiStatus, testCase.target)
			if failure == nil {
				t.Fatal("expected the download to fail")
			}
			if key, _, _ := strings.Cut(failure.Error(), ":"); key != testCase.want {
				t.Errorf("got %q, want %q", key, testCase.want)
			}
			if SourceLocked(failure.Error()) != testCase.locked {
				t.Errorf("locked must be %v for %v", testCase.locked, failure)
			}
			if testCase.locked && slices.Contains(steps, "downloading_files") {
				t.Errorf("a locked model must not show as downloading, steps: %v", steps)
			}
		})
	}
}

// The file is what decides, not a price: an object MyMiniFactory hands out loads.
func TestReleasedMiniFactoryObjectLoads(t *testing.T) {
	result, _, failure := downloadMiniFactory(t, 200, "https://dl4.myminifactory.com/object-assets/1/lamp.stl")
	if failure != nil || len(result.Files) != 1 {
		t.Errorf("expected one file, got %d with %v", len(result.Files), failure)
	}
}
