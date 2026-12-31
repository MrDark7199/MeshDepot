package api

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"meshdepot/internal/coerce"
)

func (testHarness *harness) keyWorks(key string) bool {
	return testHarness.withApiKey(http.MethodGet, "/api/v1/imports/browser", key, nil).status == http.StatusOK
}

func TestAnAdminResetRevokesTheAPIKeys(t *testing.T) {
	testHarness := newHarness(t)
	key := testHarness.withKey()
	if !testHarness.keyWorks(key) {
		t.Fatal("the key does not work to begin with")
	}
	want(t, testHarness.asAdmin(http.MethodPost, "/api/v1/admin/users/"+testHarness.publicID(testHarness.userID)+"/reset-password",
		map[string]any{"new_password": "temporary-one"}), 200, "")
	if testHarness.keyWorks(key) {
		t.Fatal("the key survived the reset")
	}
}

func TestAnOwnPasswordChangeRevokesTheAPIKeysWhenAsked(t *testing.T) {
	testHarness := newHarness(t)
	key := testHarness.withKey()
	path := "/api/v1/users/" + testHarness.publicID(testHarness.userID) + "/change-password"
	first := want(t, testHarness.asUser(http.MethodPost, path, map[string]any{
		"current_password": testPassword, "new_password": "the-second-one"}), 200, "")
	if !testHarness.keyWorks(key) {
		t.Fatal("the key was revoked without being asked for")
	}
	want(t, testHarness.do(request{method: http.MethodPost, token: first.sessionCookie(), path: path, body: map[string]any{
		"current_password": "the-second-one", "new_password": "the-third-one", "revoke_api_keys": true}}), 200, "")
	if testHarness.keyWorks(key) {
		t.Fatal("the key was not revoked")
	}
}

func TestAShareLinkKeepsToTheCurrentVersion(t *testing.T) {
	testHarness := newHarness(t)
	designID := testHarness.insertDesign(testHarness.userID, "Zwei Versionen")
	testHarness.uploadVersion(designID, "1.0", "", map[string][]byte{"alt.stl": stlBytes})
	testHarness.uploadVersion(designID, "2.0", "", map[string][]byte{"neu.stl": stlBytesAlternate})
	token := createShareLink(t, testHarness, designID, 24)
	download := func(filename string) int {
		entryID := testHarness.scalarInt("SELECT id FROM design_file_entries WHERE filename = ?", filename)
		return testHarness.anonymous(http.MethodGet, fmt.Sprintf("/api/v1/public/share/%s/files/%d", token, entryID), nil).status
	}
	if old, current := download("alt.stl"), download("neu.stl"); old != 404 || current != 200 {
		t.Fatalf("old version %d, current version %d", old, current)
	}

	testHarness.database.Exec("UPDATE users SET state = 'inactive' WHERE id = ?", testHarness.userID)
	if status := download("neu.stl"); status != 404 {
		t.Fatalf("the link of a deactivated account answered %d", status)
	}
	want(t, testHarness.anonymous(http.MethodGet, "/api/v1/public/share/"+token, nil), 404, "")
}

func TestNotesStayWithTheOwner(t *testing.T) {
	testHarness := newHarness(t)
	designID := testHarness.insertDesign(testHarness.adminID, "Geteilt")
	testHarness.setDesignFields(designID, map[string]any{"notes": "nur für mich"})
	testHarness.shareDesign(designID, testHarness.adminID, testHarness.userID)
	collectionID := testHarness.insertCollection(testHarness.userID, "Fremdes")
	testHarness.addToCollection(designID, collectionID)

	for _, path := range []string{"/api/v1/designs", "/api/v1/designs?shared_only=1",
		"/api/v1/designs/" + testHarness.designPID(designID), fmt.Sprintf("/api/v1/collections/%d/designs", collectionID)} {
		answer := testHarness.asUser(http.MethodGet, path, nil)
		if answer.status != 200 || !strings.Contains(answer.rawBody, "Geteilt") || strings.Contains(answer.rawBody, "nur für mich") {
			t.Errorf("%s: %d %s", path, answer.status, answer.rawBody)
		}
	}
	if own := testHarness.asAdmin(http.MethodGet, "/api/v1/designs/"+testHarness.designPID(designID), nil).data(t); own["notes"] != "nur für mich" {
		t.Fatalf("the owner reads %v", own["notes"])
	}
}

func TestFoldersStayInTheOwnDesign(t *testing.T) {
	testHarness := newHarness(t)
	own := testHarness.insertDesign(testHarness.userID, "Eigenes")
	foreign := testHarness.insertDesign(testHarness.adminID, "Fremdes")
	versionID := testHarness.insertFileVersion(foreign, 10, "teil.stl")
	want(t, testHarness.asUser(http.MethodPost, fmt.Sprintf("/api/v1/designs/%s/files/%d/folders", testHarness.designPID(own), versionID),
		map[string]any{"path": "Hinein"}), 404, "")
	if testHarness.count("SELECT COUNT(*) FROM design_file_folders") != 0 {
		t.Fatal("the folder was created")
	}
}

func TestStrictTransportFollowsTheHTTPSSetting(t *testing.T) {
	testHarness := newHarness(t)
	header := func() string {
		return testHarness.anonymous(http.MethodGet, "/api/v1/health", nil).recorder.Header().Get("Strict-Transport-Security")
	}
	if header() != "" {
		t.Fatal("sent without HTTPS")
	}
	testHarness.server.Cfg.AppHTTPS = true
	testHarness.router = testHarness.server.Router()
	if header() == "" {
		t.Fatal("missing with HTTPS")
	}
}

func TestANewLoginDropsTheOldToken(t *testing.T) {
	testHarness := newHarness(t)
	token := func(platform string) any {
		for _, account := range testHarness.asUser(http.MethodGet, platformAccountsPath(testHarness.publicID(testHarness.userID)), nil).list(t) {
			if view := account.(map[string]any); view["platform"] == platform {
				return view["token"]
			}
		}
		return nil
	}
	save := func(platform, username, password string, sent any) {
		t.Helper()
		want(t, testHarness.saveAccount(map[string]any{"platform": platform, "username": username, "password": password, "token": sent}), 200, "")
	}
	save("printables", "one@example.org", "first", "token-of-one")
	save("printables", "one@example.org", "***", "token-of-one")
	if token("printables") != "token-of-one" {
		t.Fatalf("an unchanged login lost its token: %v", token("printables"))
	}
	// The form sends the token it was given along with the new login.
	save("printables", "two@example.org", "***", "token-of-one")
	if token("printables") != nil {
		t.Fatalf("still the old account's: %v", token("printables"))
	}
	save("printables", "two@example.org", "***", "token-of-two")
	save("printables", "two@example.org", "second", nil)
	if token("printables") != nil {
		t.Fatalf("a new password kept %v", token("printables"))
	}
	save("thingiverse", "one", "", "by-hand")
	save("thingiverse", "two", "", nil)
	if token("thingiverse") != "by-hand" {
		t.Fatalf("a token entered by hand is gone: %v", token("thingiverse"))
	}
}

func TestTheSyncWaitCannotBeSkipped(t *testing.T) {
	testHarness := newHarness(t)
	loud := map[string]any{"platform": "printables", // without a login, so nothing is contacted
		"sync_likes": 1, "sync_collections": 1, "auto_library_sync": 1}
	save := func(fields map[string]any) map[string]any {
		t.Helper()
		return want(t, testHarness.saveAccount(fields), 200, "").data(t)
	}
	if save(loud)["auto_synced"] != true {
		t.Fatal("the first sync did not start")
	}
	save(map[string]any{"platform": "printables"})
	if again := save(loud); again["auto_synced"] != false || coerce.Int(again["sync_cooldown_seconds"]) == 0 {
		t.Fatalf("off and on started another: %v", again)
	}
	accountID := testHarness.scalarInt("SELECT id FROM platform_accounts WHERE user_id = ?", testHarness.userID)
	want(t, testHarness.asUser(http.MethodDelete, fmt.Sprintf("%s/%d", platformAccountsPath(testHarness.publicID(testHarness.userID)), accountID), nil), 200, "")
	if again := save(loud); again["auto_synced"] != false || coerce.Int(again["sync_cooldown_seconds"]) == 0 {
		t.Fatalf("deleting the account started another: %v", again)
	}
	testHarness.database.Exec("UPDATE platform_accounts SET library_last_synced_at = datetime('now', '-11 minutes')")
	save(map[string]any{"platform": "printables"})
	if save(loud)["auto_synced"] != true {
		t.Fatal("still waiting after the wait")
	}
}

func (testHarness *harness) folders(method string, designID, versionID int, body map[string]any) response {
	testHarness.t.Helper()
	return testHarness.asUser(method,
		fmt.Sprintf("/api/v1/designs/%s/files/%d/folders", testHarness.designPID(designID), versionID), body)
}

func TestTwoFilesOfOneNameBothStay(t *testing.T) {
	testHarness := newHarness(t)
	designID := testHarness.insertDesign(testHarness.userID, "Zwei Seiten")
	version := testHarness.uploadVersion(designID, "1.0", "", map[string][]byte{
		"seiten.zip": zipArchive(t, map[string][]byte{"links/teil.stl": stlBytes, "rechts/teil.stl": stlBytesAlternate}),
	}).data(t)
	paths := testHarness.relativePaths(coerce.Int(version["id"]))
	if len(paths) != 2 || !paths["links/teil.stl"] || !paths["rechts/teil.stl"] {
		t.Fatalf("the version holds %v", paths)
	}
}

// Umlauts are letters, an underscore is no wildcard, and a folder that is not
// there cannot be changed.
func TestFolderNamesAreTakenLiterally(t *testing.T) {
	testHarness := newHarness(t)
	designID := testHarness.insertDesign(testHarness.userID, "Ordner")
	version := testHarness.uploadVersion(designID, "1.0", "", map[string][]byte{
		"teile.zip": zipArchive(t, map[string][]byte{"a_b/eins.stl": stlBytes, "aXb/zwei.stl": stlBytesAlternate, "Füße/drei.stl": []byte("solid d")}),
	}).data(t)
	versionID := coerce.Int(version["id"])

	want(t, testHarness.folders(http.MethodPut, designID, versionID, map[string]any{"path": "a_b", "name": "Größe"}), http.StatusOK, "")
	want(t, testHarness.folders(http.MethodPut, designID, versionID, map[string]any{"path": "Füße", "name": "Füßchen"}), http.StatusOK, "")
	paths := testHarness.relativePaths(versionID)
	if !paths["Größe/eins.stl"] || !paths["aXb/zwei.stl"] || !paths["Füßchen/drei.stl"] {
		t.Fatalf("the files sit at %v", paths)
	}
	want(t, testHarness.folders(http.MethodDelete, designID, versionID, map[string]any{"path": "Füßchen", "delete_files": true}), http.StatusOK, "")
	if paths = testHarness.relativePaths(versionID); len(paths) != 2 {
		t.Fatalf("after the delete the files sit at %v", paths)
	}
	want(t, testHarness.folders(http.MethodPut, designID, versionID, map[string]any{"path": "weg", "name": "da"}), http.StatusNotFound, "")
	want(t, testHarness.folders(http.MethodDelete, designID, versionID, map[string]any{"path": "weg"}), http.StatusNotFound, "")
}

func TestUploadsStopAtTheStorageLimit(t *testing.T) {
	testHarness := newHarness(t)
	designID := testHarness.insertDesign(testHarness.userID, "Voll")
	version := testHarness.uploadVersion(designID, "1.0", "", map[string][]byte{"wuerfel.stl": stlBytes}).data(t)
	testHarness.insertRow("UPDATE users SET storage_quota_bytes = 1 WHERE id = ?", testHarness.userID)

	for _, answer := range []response{
		testHarness.uploadVersion(designID, "2.0", "", map[string][]byte{"kugel.stl": stlBytesAlternate}),
		testHarness.addEntries(designID, coerce.Int(version["id"]), map[string][]byte{"kugel.stl": stlBytesAlternate}),
	} {
		if key := answer.errorKey(t); key != "error.storage_quota_exceeded" {
			t.Fatalf("the upload answered %d: %s", answer.status, answer.rawBody)
		}
	}
}

// The form sends every field; only the ones that differ become the owner's own.
func TestEditedFieldsAreRemembered(t *testing.T) {
	testHarness := newHarness(t)
	designID := testHarness.insertDesign(testHarness.userID, "Halter")
	path := "/api/v1/designs/" + testHarness.designPID(designID)
	edited := func() string {
		return testHarness.scalar("SELECT edited_fields FROM designs WHERE id = ?", designID)
	}
	want(t, testHarness.asUser(http.MethodPut, path, map[string]any{"name": "Halter", "description": "", "rating": 3}), http.StatusOK, "")
	if edited() != "" {
		t.Fatalf("nothing was edited, but %q is noted", edited())
	}
	want(t, testHarness.asUser(http.MethodPut, path, map[string]any{"name": "Halter", "description": "Meins"}), http.StatusOK, "")
	want(t, testHarness.asUser(http.MethodPut, path, map[string]any{"name": "Mein Halter", "description": "Meins"}), http.StatusOK, "")
	if edited() != "description,name" {
		t.Fatalf("%q is noted", edited())
	}
}

// The stamp of a check must not reshuffle the library.
func TestACheckDoesNotCountAsAChange(t *testing.T) {
	testHarness := newHarness(t)
	designID := testHarness.insertDesign(testHarness.userID, "Halter")
	reset := func() {
		testHarness.insertRow("UPDATE designs SET updated_at = '2020-01-01 00:00:00' WHERE id = ?", designID)
	}
	changedBy := func(assignment string) bool {
		reset()
		testHarness.insertRow("UPDATE designs SET "+assignment+" WHERE id = ?", designID)
		return testHarness.scalar("SELECT updated_at FROM designs WHERE id = ?", designID) != "2020-01-01 00:00:00"
	}
	if changedBy("last_synced_at = CURRENT_TIMESTAMP, source_deleted = 1, name = name") {
		t.Fatal("the check counted as a change")
	}
	if !changedBy("name = 'Anders'") {
		t.Fatal("a new name did not count as a change")
	}
}

// An upload that fails half way leaves neither its files nor their content, and
// touches nothing that was there.
func TestAFailedUploadLeavesNothingBehind(t *testing.T) {
	testHarness := newHarness(t)
	designID := testHarness.insertDesign(testHarness.userID, "Voll")
	version := testHarness.uploadVersion(designID, "1.0", "", map[string][]byte{"wuerfel.stl": stlBytes}).data(t)
	onDisk := func() []string {
		var files []string
		filepath.WalkDir(testHarness.userLayout(testHarness.userID).Root(), func(path string, item os.DirEntry, failure error) error {
			if failure == nil && !item.IsDir() {
				files = append(files, path)
			}
			return nil
		})
		return files
	}
	before := onDisk()
	testHarness.insertRow(`CREATE TRIGGER refuse BEFORE INSERT ON design_file_entries WHEN NEW.filename = 'zwei.stl'
		BEGIN SELECT RAISE(ABORT, 'refused'); END`)

	answer := testHarness.addEntries(designID, coerce.Int(version["id"]), map[string][]byte{
		"teile.zip": zipArchive(t, map[string][]byte{"a/eins.stl": stlBytesAlternate, "b/zwei.stl": []byte("solid zwei")}),
	})
	want(t, answer, http.StatusInternalServerError, "")
	if after := onDisk(); !slices.Equal(before, after) {
		t.Fatalf("before %v, after %v", before, after)
	}
}
