package platforms

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"meshdepot/internal/crypto"
	"meshdepot/internal/db"
)

// A deleted thing, a refused token and a server in trouble are three answers.
func TestThingiverseTellsGoneFromRefused(t *testing.T) {
	status := http.StatusNotFound
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		writer.WriteHeader(status)
		_, _ = writer.Write([]byte(`{"error":"no"}`))
	}))
	defer server.Close()
	original := thingiverseHost
	thingiverseHost = server.URL
	defer func() { thingiverseHost = original }()
	database, failure := db.Open(filepath.Join(t.TempDir(), "thing.db"))
	if failure != nil {
		t.Fatal(failure)
	}
	defer database.Close()
	if failure := db.InitSchema(database); failure != nil {
		t.Fatal(failure)
	}
	secrets := crypto.New("test-key")
	token, _ := secrets.Encrypt("token", 1)
	if _, failure := database.Exec("INSERT INTO platform_accounts (user_id, platform, token, state) VALUES (1, 'thingiverse', ?, 'active')", token); failure != nil {
		t.Fatal(failure)
	}
	thingiverse := Thingiverse{Deps{DB: database, Crypto: secrets}}

	for _, step := range []struct {
		status        int
		gone, refused bool
	}{{http.StatusNotFound, true, false}, {http.StatusUnauthorized, false, true}, {http.StatusBadGateway, false, false}} {
		status = step.status
		_, failure := thingiverse.Download(context.Background(), "https://www.thingiverse.com/thing:42", Owner{ID: 1}, nil)
		if failure == nil {
			t.Fatalf("status %d was no failure", step.status)
		}
		message := failure.Error()
		if SourceGone(message) != step.gone || SourceLocked(message) != step.gone ||
			strings.HasPrefix(message, "error.thingiverse_auth_failed") != step.refused {
			t.Fatalf("status %d was reported as %q", step.status, message)
		}
	}
}
