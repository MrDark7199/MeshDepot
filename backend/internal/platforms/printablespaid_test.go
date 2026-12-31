package platforms

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"meshdepot/internal/crypto"
	"meshdepot/internal/db"
	"meshdepot/internal/storage"
)

// downloadRefused runs a whole download against a stand-in that describes the
// model with the given fields and hands out no download link.
func downloadRefused(t *testing.T, modelFields string, withLogin bool) (key string, linkRequests int, steps []string) {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		body, _ := io.ReadAll(request.Body)
		if strings.Contains(string(body), "getDownloadLink") {
			linkRequests++
			_, _ = writer.Write([]byte(`{"data":{"getDownloadLink":{"ok":false,"errors":[{"field":"non_field_error","messages":["cannot_download_premium_file_as_non_supporter"]}],"output":null}}}`))
			return
		}
		_, _ = writer.Write([]byte(`{"data":{"print":{"name":"Lamp",` + modelFields + `,"stls":[{"id":"7","name":"body.stl"},{"id":"8","name":"lid.stl"},{"id":"9","name":"foot.stl"}]}}}`))
	}))
	defer server.Close()
	previous := printablesGraphQL
	printablesGraphQL = server.URL
	defer func() { printablesGraphQL = previous }()

	database, failure := db.Open(filepath.Join(t.TempDir(), "paid.db"))
	if failure != nil {
		t.Fatal(failure)
	}
	defer database.Close()
	if failure := db.InitSchema(database); failure != nil {
		t.Fatal(failure)
	}
	secrets := crypto.New("test-key")
	if withLogin {
		token, _ := secrets.Encrypt("token", 1)
		if _, failure := database.Exec("INSERT INTO platform_accounts (user_id, platform, token, state) VALUES (1, 'printables', ?, 'active')", token); failure != nil {
			t.Fatal(failure)
		}
	}
	owner := Owner{ID: 1, Layout: storage.New(t.TempDir()).User("member")}
	_, failure = Printables{Deps{DB: database, Crypto: secrets}}.Download(context.Background(), "https://www.printables.com/model/5", owner,
		func(step, _ string, _, _ int) { steps = append(steps, step) })
	if failure == nil {
		t.Fatal("expected the download to fail")
	}
	key, _, _ = strings.Cut(failure.Error(), ":")
	return key, linkRequests, steps
}

func TestRefusedPrintablesDownloadNamesTheReason(t *testing.T) {
	cases := []struct {
		name, fields string
		withLogin    bool
		want         string
	}{
		{"sold, not bought", `"price":"5.00","premium":false,"purchaseDate":null`, true, PrintablesRequiresPurchase},
		{"price as a number", `"price":5,"premium":false,"purchaseDate":null`, true, PrintablesRequiresPurchase},
		{"club only, no subscription", `"price":null,"premium":true,"purchaseDate":null`, true, PrintablesRequiresPurchase},
		{"bought, refused anyway", `"price":"5.00","premium":false,"purchaseDate":"2026-12-01"`, true, "error.printables_no_files"},
		{"free", `"price":null,"premium":false,"purchaseDate":null`, true, "error.printables_no_files"},
		{"sold, but nobody logged in", `"price":"5.00","premium":false,"purchaseDate":null`, false, "error.printables_auth_failed"},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if got, _, _ := downloadRefused(t, testCase.fields, testCase.withLogin); got != testCase.want {
				t.Errorf("got %q, want %q", got, testCase.want)
			}
		})
	}
}

func TestLockedModelIsNotedBeforeTheDownloadStarts(t *testing.T) {
	_, linkRequests, steps := downloadRefused(t, `"price":null,"premium":true,"purchaseDate":null`, true)
	if linkRequests != 1 {
		t.Errorf("one refusal answers for the whole model, asked %d times", linkRequests)
	}
	if slices.Contains(steps, "downloading_files") {
		t.Errorf("a locked model must not show as downloading, steps: %v", steps)
	}
}

func TestModelPrintablesNoLongerShowsIsUnavailable(t *testing.T) {
	_, stop := printablesStandIn(t, false)
	defer stop()

	_, failure := Printables{}.fetchModel(context.Background(), "1", 3, map[string]string{"Authorization": "Bearer valid"}, func() string { return "" })
	if failure == nil || !SourceLocked(failure.Error()) {
		t.Fatalf("expected the unavailable error, got %v", failure)
	}
}
