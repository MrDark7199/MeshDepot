package api

import (
	"archive/zip"
	"bytes"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"meshdepot/internal/storage"
)

func (testHarness *harness) ownPath(suffix string) string {
	return "/api/v1/users/" + testHarness.publicID(testHarness.userID) + suffix
}

// An address the member entered may be somebody else's, whose sign-in must not
// end up in that account.
func TestSSODoesNotLinkByAnAddressTheMemberEntered(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	provider.claims = map[string]any{"email": "boss@example.org", "email_verified": true}
	testHarness.configureSSO(provider, map[string]any{"auto_create": true, "link_by_email": true})
	want(t, testHarness.asUser(http.MethodPut, testHarness.ownPath("/profile"), map[string]any{"email": "boss@example.org"}), 200, "")
	expectReturn(t, testHarness.signInWithSSO(provider), "sso_error", "error.sso_email_taken")
	// Sent along unchanged with another setting it is still the member's.
	account := "/api/v1/admin/users/" + testHarness.publicID(testHarness.userID)
	want(t, testHarness.asAdmin(http.MethodPut, account, map[string]any{"name": "member", "email": "boss@example.org"}), 200, "")
	expectReturn(t, testHarness.signInWithSSO(provider), "sso_error", "error.sso_email_taken")
	// Entered by an administrator it counts.
	want(t, testHarness.asAdmin(http.MethodPut, account, map[string]any{"email": ""}), 200, "")
	want(t, testHarness.asAdmin(http.MethodPut, account, map[string]any{"email": "boss@example.org"}), 200, "")
	expectReturn(t, testHarness.signInWithSSO(provider), "sso", "session")
}

func TestSSOLinkingWithoutAPasswordNeedsAFreshSignIn(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, map[string]any{"auto_create": true})
	answer := testHarness.signInWithSSO(provider)
	link := request{method: http.MethodPost, token: answer.sessionCookie(), body: map[string]any{},
		path: "/api/v1/users/" + testHarness.me(answer)["id"].(string) + "/sso"}
	want(t, testHarness.do(link), 200, "")
	testHarness.insertRow(`INSERT INTO sessions (id, user_id, persistent, expires_at, created_at)
		SELECT 'old', user_id, 0, datetime('now', '+1 day'), datetime('now', '-1 hour') FROM sessions WHERE id = ?`, answer.sessionCookie())
	link.token = "old"
	want(t, testHarness.do(link), 403, "error.sign_in_again")
}

func TestAResetLocksTheSSOConnectionToo(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, map[string]any{"password_login": false})
	testHarness.linkSSO(provider, testHarness.userToken, testHarness.userID, testPassword)
	want(t, testHarness.asAdmin(http.MethodPost, "/api/v1/admin/users/"+testHarness.publicID(testHarness.userID)+"/reset-password",
		map[string]any{"new_password": "temporary-one"}), 200, "")
	expectReturn(t, testHarness.signInWithSSO(provider), "sso_error", "error.passkey_password_first")

	// The temporary password is the way back, even where passwords are for administrators.
	login := testHarness.anonymous(http.MethodPost, "/api/v1/auth/login", map[string]any{"email": "user@example.org", "password": "temporary-one"})
	want(t, login, 200, "")
	want(t, testHarness.do(request{method: http.MethodPost, path: testHarness.ownPath("/force-password"), token: login.sessionCookie(),
		body: map[string]any{"new_password": "my own password"}}), 200, "")
	expectReturn(t, testHarness.signInWithSSO(provider), "sso", "session")
}

func TestPasswordGuessingIsLimitedEverywhere(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, nil)
	for attempt := range 10 {
		path, body := testHarness.ownPath("/change-password"), map[string]any{"current_password": "wrong", "new_password": "another password"}
		if attempt%2 == 1 {
			path, body = testHarness.ownPath("/sso"), map[string]any{"password": "wrong"}
		}
		want(t, testHarness.asUser(http.MethodPost, path, body), 422, "error.wrong_password")
	}
	want(t, testHarness.asUser(http.MethodPost, testHarness.ownPath("/change-password"),
		map[string]any{"current_password": testPassword, "new_password": "another password"}), 429, "error.too_many_attempts")
	want(t, testHarness.asUser(http.MethodPost, testHarness.ownPath("/sso"), map[string]any{"password": testPassword}), 429, "error.too_many_attempts")
}

func TestLoginCountsAttemptsSentTogether(t *testing.T) {
	testHarness := newHarness(t)
	var mutex sync.Mutex
	var running sync.WaitGroup
	checked := 0
	for range 40 {
		running.Add(1)
		go func() {
			defer running.Done()
			answer := testHarness.do(request{method: http.MethodPost, path: "/api/v1/auth/login", remoteAddr: "203.0.113.9:1",
				body: map[string]any{"email": "user@example.org", "password": "wrong"}})
			mutex.Lock()
			defer mutex.Unlock()
			if answer.status == http.StatusUnauthorized {
				checked++
			}
		}()
	}
	running.Wait()
	if checked != 10 {
		t.Fatalf("%d attempts were checked, want 10", checked)
	}
}

func TestPasswordsOver72BytesAreRefused(t *testing.T) {
	testHarness := newHarness(t)
	long := strings.Repeat("ä", 37)
	account := "/api/v1/admin/users"
	want(t, testHarness.asAdmin(http.MethodPost, account, map[string]any{"name": "new", "password": long}), 422, "error.password_too_long")
	want(t, testHarness.asAdmin(http.MethodPost, account+"/"+testHarness.publicID(testHarness.userID)+"/reset-password",
		map[string]any{"new_password": long}), 422, "error.password_too_long")
	want(t, testHarness.asUser(http.MethodPost, testHarness.ownPath("/change-password"),
		map[string]any{"current_password": testPassword, "new_password": long}), 422, "error.password_too_long")
	want(t, testHarness.asUser(http.MethodPost, testHarness.ownPath("/change-password"),
		map[string]any{"current_password": testPassword, "new_password": long[:72]}), 200, "")
}

// Go writes the large parts of an upload to the temporary directory.
func TestUploadsLeaveNoTemporaryFiles(t *testing.T) {
	testHarness := newHarness(t)
	temporary := t.TempDir()
	t.Setenv("TMPDIR", temporary)
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, _ := writer.CreateFormFile("file", "large.stl")
	part.Write(make([]byte, 110<<20))
	writer.WriteField("version", "1.0")
	writer.Close()
	answer := testHarness.do(request{method: http.MethodPost, token: testHarness.userToken, rawBody: &body,
		path:    "/api/v1/designs/" + testHarness.designPID(testHarness.insertDesign(testHarness.userID, "Lamp")) + "/files",
		headers: map[string]string{"Content-Type": writer.FormDataContentType()}})
	if answer.status >= 300 {
		t.Fatalf("the upload answered %d %s", answer.status, answer.rawBody)
	}
	if left, _ := os.ReadDir(temporary); len(left) != 0 {
		t.Fatalf("left behind: %v", left)
	}
}

func TestDownloadNamesMissingFilesInsteadOfLeavingThemOut(t *testing.T) {
	testHarness := newHarness(t)
	designID := testHarness.insertDesign(testHarness.userID, "Lamp")
	token := createShareLink(t, testHarness, designID, 24)
	versionID := testHarness.insertRow("INSERT INTO design_files (design_id, version, filename, path, is_current) VALUES (?, '1.0', 'a.stl', 'x', 1)", designID)
	layout := storage.New(testHarness.dataRoot)
	for _, name := range []string{"a.stl", "b.stl"} {
		storage.WriteFile(filepath.Join(layout.Root(), "x", name), []byte(name))
		testHarness.insertRow("INSERT INTO design_file_entries (design_file_id, filename, path, relative_path) VALUES (?, ?, ?, ?)", versionID, name, "x/"+name, name)
	}
	paths := []string{
		"/api/v1/designs/" + testHarness.designPID(designID) + "/files/" + strconv.Itoa(versionID) + "/download",
		"/api/v1/public/share/" + token + "/download", "/api/v1/public/share/" + token + "/package",
	}
	for _, path := range paths {
		answer := testHarness.asUser(http.MethodGet, path, nil)
		reader, failure := zip.NewReader(strings.NewReader(answer.rawBody), int64(len(answer.rawBody)))
		if failure != nil || len(reader.File) < 2 {
			t.Fatalf("%s: %d %v", path, answer.status, failure)
		}
	}
	os.Remove(filepath.Join(layout.Root(), "x", "b.stl"))
	for _, path := range paths {
		answer := testHarness.asUser(http.MethodGet, path, nil)
		if answer.status != http.StatusConflict || !strings.HasPrefix(answer.errorKey(t), "error.files_missing:") || !strings.Contains(answer.rawBody, "b.stl") {
			t.Fatalf("%s: %d %s", path, answer.status, answer.rawBody)
		}
	}
}

// Asking for a new password hands out none, so the old one opens nothing.
func TestAskingForANewPasswordIsNoTemporaryOne(t *testing.T) {
	testHarness := newHarness(t)
	provider := newFakeProvider(t)
	testHarness.configureSSO(provider, map[string]any{"password_login": false})
	testHarness.linkSSO(provider, testHarness.userToken, testHarness.userID, testPassword)
	want(t, testHarness.asAdmin(http.MethodPut, "/api/v1/admin/users/"+testHarness.publicID(testHarness.userID),
		map[string]any{"must_change_password": 1}), 200, "")
	want(t, testHarness.anonymous(http.MethodPost, "/api/v1/auth/login",
		map[string]any{"email": "user@example.org", "password": testPassword}), 403, "error.password_login_disabled")
	expectReturn(t, testHarness.signInWithSSO(provider), "sso", "session")
}
