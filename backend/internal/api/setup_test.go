package api

import (
	"net/http"
	"testing"

	"meshdepot/internal/db"
)

// freshInstallation leaves only the administrator the schema starts with.
func freshInstallation(t *testing.T) *harness {
	t.Helper()
	testHarness := newHarness(t)
	if _, failure := testHarness.database.Exec("DELETE FROM users WHERE hash != ?", db.UnclaimedHash); failure != nil {
		t.Fatal(failure)
	}
	return testHarness
}

func setupOffered(t *testing.T, testHarness *harness) bool {
	t.Helper()
	return testHarness.anonymous(http.MethodGet, "/api/v1/auth/sso", nil).data(t)["setup"] == true
}

func TestTheFirstVisitorNamesTheAdministrator(t *testing.T) {
	testHarness := freshInstallation(t)
	if !setupOffered(t, testHarness) {
		t.Fatal("a fresh installation does not ask for its administrator")
	}
	for _, password := range []string{"admin", db.UnclaimedHash} {
		if answer := testHarness.anonymous(http.MethodPost, "/api/v1/auth/login", map[string]any{"email": "admin", "password": password}); answer.status != http.StatusUnauthorized {
			t.Fatalf("admin / %s answered %d", password, answer.status)
		}
	}
	for _, body := range []map[string]any{{"name": " ", "password": testPassword}, {"name": "Rosa", "password": "short"}} {
		if answer := testHarness.anonymous(http.MethodPost, "/api/v1/auth/setup", body); answer.status != http.StatusUnprocessableEntity {
			t.Fatalf("%v answered %d", body, answer.status)
		}
	}

	answer := testHarness.anonymous(http.MethodPost, "/api/v1/auth/setup", map[string]any{"name": " Rosa ", "password": testPassword, "language": "de"})
	account := answer.data(t)
	if account["name"] != "Rosa" || account["admin"] != true || account["must_change_password"] != false || account["language"] != "de" {
		t.Fatalf("unexpected account %v", account)
	}
	testHarness.adminToken = answer.sessionCookie()
	if answer := testHarness.asAdmin(http.MethodGet, "/api/v1/admin/users", nil); answer.status != http.StatusOK {
		t.Fatalf("not signed in as an administrator: %d", answer.status)
	}
	testHarness.login("Rosa")

	if setupOffered(t, testHarness) {
		t.Fatal("the setup is still offered")
	}
	second := testHarness.anonymous(http.MethodPost, "/api/v1/auth/setup", map[string]any{"name": "Eve", "password": testPassword})
	if second.status != http.StatusConflict || second.errorKey(t) != "error.setup_done" {
		t.Fatalf("a second setup answered %d", second.status)
	}
}

// Somebody else became an administrator before anyone did the setup.
func TestTheSetupClosesWithAnotherAdministrator(t *testing.T) {
	testHarness := newHarness(t)
	if setupOffered(t, testHarness) {
		t.Fatal("the setup is offered next to an administrator")
	}
	answer := testHarness.anonymous(http.MethodPost, "/api/v1/auth/setup", map[string]any{"name": "Eve", "password": testPassword})
	if answer.status != http.StatusConflict {
		t.Fatalf("the setup answered %d", answer.status)
	}
	// The unclaimed one does not count as the administrator who stays.
	path := "/api/v1/admin/users/" + testHarness.publicID(testHarness.adminID)
	if answer := testHarness.asAdmin(http.MethodPut, path, map[string]any{"admin": 0}); answer.status == http.StatusOK {
		t.Fatal("the last administrator could step down and leave the setup open")
	}
}
