package api

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"meshdepot/internal/coerce"
	"meshdepot/internal/platforms"
)

const sharedSource = "https://www.printables.com/model/1234567-box"

func zipOf(t *testing.T, files map[string][]byte) []byte {
	t.Helper()
	buffer := &bytes.Buffer{}
	writer := zip.NewWriter(buffer)
	for name, content := range files {
		entry, failure := writer.Create(name)
		if failure != nil {
			t.Fatalf("create %s: %v", name, failure)
		}
		if _, failure := entry.Write(content); failure != nil {
			t.Fatalf("write %s: %v", name, failure)
		}
	}
	if failure := writer.Close(); failure != nil {
		t.Fatalf("close the archive: %v", failure)
	}
	return buffer.Bytes()
}

// sharedDesign is a design with everything a share page shows, and with what it
// must not hand on.
func sharedDesign(t *testing.T) (*harness, string) {
	t.Helper()
	testHarness := newHarness(t)
	designID := testHarness.insertDesign(testHarness.userID, "Box: 2×1")
	testHarness.setDesignFields(designID, map[string]any{
		"description": "Ohne Stützen", "author": "ostfold", "source_url": sharedSource, "source_platform": "printables",
		"source_id": "1234567", "category": "Haushalt", "license": "CC BY 4.0", "print_time_minutes": 95,
		"notes": "geheime Notiz", "rating": 4,
	})
	testHarness.attachTag(designID, testHarness.insertTag(testHarness.userID, "geheimes-tag", "manual"))
	upload := testHarness.uploadVersion(designID, "2.2", "geheimer Vermerk", map[string][]byte{"alles.zip": zipOf(t, map[string][]byte{
		"links/teil.stl": []byte("solid links"), "rechts/teil.stl": []byte("solid rechts"), "Füße.gcode": []byte("G1"),
	})})
	if upload.status != http.StatusCreated && upload.status != http.StatusOK {
		t.Fatalf("the upload answered %d: %s", upload.status, upload.rawBody)
	}
	if answer := testHarness.uploadImages(designID, pngBytes, gifBytes); answer.status != http.StatusOK {
		t.Fatalf("the pictures answered %d: %s", answer.status, answer.rawBody)
	}
	return testHarness, createShareLink(t, testHarness, designID, 24)
}

// checkImported compares what arrived with what sharedDesign handed out.
func checkImported(t *testing.T, receiver *harness) {
	t.Helper()
	if count := receiver.count("SELECT COUNT(*) FROM designs"); count != 1 {
		t.Fatalf("%d designs are in the library", count)
	}
	for column, want := range map[string]string{
		"name": "Box: 2×1", "description": "Ohne Stützen", "author": "ostfold", "source_url": sharedSource,
		"source_platform": "printables", "source_id": "1234567", "category": "Haushalt", "license": "CC BY 4.0",
		"CAST(print_time_minutes AS TEXT)": "95", "COALESCE(notes, '')": "", "CAST(COALESCE(rating, 0) AS TEXT)": "0",
	} {
		if got := receiver.scalar("SELECT " + column + " FROM designs"); got != want {
			t.Errorf("%s is %q, want %q", column, got, want)
		}
	}
	if version := receiver.scalar("SELECT version FROM design_files"); version != "2.2" {
		t.Errorf("the version is %q", version)
	}
	paths := receiver.relativePaths(receiver.scalarInt("SELECT id FROM design_files"))
	if len(paths) != 3 || !paths["links/teil.stl"] || !paths["rechts/teil.stl"] || !paths["Füße.gcode"] {
		t.Errorf("the files are %v", paths)
	}
	if count := receiver.count("SELECT COUNT(*) FROM design_images"); count != 2 {
		t.Errorf("%d pictures arrived", count)
	}
	if count := receiver.count("SELECT COUNT(*) FROM design_images WHERE is_cover = 1 AND sort_order = 0"); count != 1 {
		t.Error("the first picture is not the cover")
	}
	if count := receiver.count("SELECT COUNT(*) FROM tags"); count != 0 {
		t.Errorf("%d tags came along", count)
	}
}

func (testHarness *harness) importPackage(content []byte) response {
	testHarness.t.Helper()
	return testHarness.uploadAsUser(http.MethodPost, "/api/v1/imports/package", "file", "design.meshdepot.zip", content)
}

func TestPackageCarriesADesignIntoAnotherLibrary(t *testing.T) {
	sender, token := sharedDesign(t)
	answer := sender.anonymous(http.MethodGet, "/api/v1/public/share/"+token+"/package", nil)
	if answer.status != http.StatusOK {
		t.Fatalf("the package answered %d: %s", answer.status, answer.rawBody)
	}
	_, parameters, failure := mime.ParseMediaType(answer.recorder.Header().Get("Content-Disposition"))
	if failure != nil || parameters["filename"] != "Box-2×1.meshdepot.zip" {
		t.Errorf("the file is called %q (%v)", parameters["filename"], failure)
	}
	for _, private := range []string{"geheime Notiz", "geheimes-tag", "geheimer Vermerk"} {
		if strings.Contains(answer.rawBody, private) {
			t.Errorf("the package holds %q", private)
		}
	}

	receiver := newHarness(t)
	imported := receiver.importPackage([]byte(answer.rawBody))
	if imported.status != http.StatusCreated {
		t.Fatalf("the import answered %d: %s", imported.status, imported.rawBody)
	}
	checkImported(t, receiver)

	// The same source again changes nothing.
	again := receiver.importPackage([]byte(answer.rawBody))
	if again.status != http.StatusConflict || again.errorKey(t) != "error.duplicate_design:Box: 2×1" {
		t.Fatalf("the second import answered %d: %s", again.status, again.rawBody)
	}
	checkImported(t, receiver)
}

// Somebody unpacks a package, looks inside and packs the folder again.
func TestPackageMayBePackedAgain(t *testing.T) {
	receiver := newHarness(t)
	answer := receiver.importPackage(zipOf(t, map[string][]byte{
		"Ordner/design.json": []byte(`{"format":1,"name":"Neu gepackt","images":[]}`), "Ordner/files/a.stl": []byte("solid a"),
	}))
	if answer.status != http.StatusCreated {
		t.Fatalf("the import answered %d: %s", answer.status, answer.rawBody)
	}
	if source := receiver.scalar("SELECT source_platform || COALESCE(source_url, '-') FROM designs"); source != "manual-" {
		t.Errorf("a design without a source has %q", source)
	}
}

func TestPackageImportRefusesWhatIsNoPackage(t *testing.T) {
	receiver := newHarness(t)
	for name, attempt := range map[string]struct {
		content []byte
		key     string
	}{
		"no zip":        {[]byte("solid teil"), "error.package_invalid"},
		"no details":    {zipOf(t, map[string][]byte{"files/a.stl": []byte("solid")}), "error.package_invalid"},
		"no format":     {zipOf(t, map[string][]byte{"design.json": []byte(`{"name":"x"}`), "files/a.stl": []byte("solid")}), "error.package_invalid"},
		"no files":      {zipOf(t, map[string][]byte{"design.json": []byte(`{"format":1,"name":"x"}`)}), "error.package_invalid"},
		"newer format":  {zipOf(t, map[string][]byte{"design.json": []byte(`{"format":2,"name":7}`), "files/a.stl": []byte("solid")}), "error.package_too_new"},
		"broken detail": {zipOf(t, map[string][]byte{"design.json": []byte(`{"format":1`), "files/a.stl": []byte("solid")}), "error.package_invalid"},
	} {
		answer := receiver.importPackage(attempt.content)
		if answer.status != http.StatusUnprocessableEntity || answer.errorKey(t) != attempt.key {
			t.Errorf("%s: %d %s", name, answer.status, answer.rawBody)
		}
	}
	if count := receiver.count("SELECT COUNT(*) FROM designs"); count != 0 {
		t.Errorf("%d designs were created", count)
	}
}

// A package comes from a stranger, who may have written anything into it.
func TestPackageImportDoesNotTrustTheDetails(t *testing.T) {
	receiver := newHarness(t)
	answer := receiver.importPackage(zipOf(t, map[string][]byte{
		"design.json": []byte(`{"format":1,"name":"Boese","source_url":"javascript:alert(1)","source_platform":"printables",
			"source_id":"99","version":"../../etc","print_time_minutes":-5,"images":["images/a.png","../../etc/passwd"],"cover":"images/a.png"}`),
		"files/../../../flucht.stl": []byte("solid"),
		"images/a.png":              []byte("<svg><script>alert(1)</script></svg>"),
	}))
	if answer.status == http.StatusCreated {
		if got := receiver.scalar("SELECT COALESCE(source_url, '') || source_platform || COALESCE(source_id, '') || COALESCE(cover_path, '') FROM designs"); got != "manual" {
			t.Errorf("the design carries %q", got)
		}
		if version := receiver.scalar("SELECT version FROM design_files"); version != "1.0" {
			t.Errorf("the version is %q", version)
		}
		if path := receiver.scalar("SELECT path FROM design_file_entries"); strings.Contains(path, "..") {
			t.Errorf("the file lies at %q", path)
		}
		if count := receiver.count("SELECT COUNT(*) FROM design_images"); count != 0 {
			t.Errorf("%d pictures were taken in", count)
		}
		return
	}
	t.Fatalf("the import answered %d: %s", answer.status, answer.rawBody)
}

func TestPublicViewKeepsTheTags(t *testing.T) {
	sender, token := sharedDesign(t)
	answer := sender.anonymous(http.MethodGet, "/api/v1/public/share/"+token, nil)
	if strings.Contains(answer.rawBody, "tag") {
		t.Fatalf("the public view carries tags: %s", answer.rawBody)
	}
}

func TestShareLinkCarriesADesignIntoAnotherLibrary(t *testing.T) {
	sender, token := sharedDesign(t)
	other := httptest.NewServer(sender.router)
	defer other.Close()
	address := other.URL + "/?share=" + token

	receiver := newHarness(t)
	preview := receiver.asUser(http.MethodPost, "/api/v1/imports/share/preview", map[string]any{"url": address})
	if preview.status != http.StatusOK {
		t.Fatalf("the preview answered %d: %s", preview.status, preview.rawBody)
	}
	shown := preview.data(t)
	if shown["name"] != "Box: 2×1" || shown["version"] != "2.2" || coerce.Int(shown["file_count"]) != 3 ||
		coerce.Int(shown["image_count"]) != 2 || shown["has_license"] != true || shown["existing"] != nil ||
		!strings.HasPrefix(coerce.StringOr(shown["cover"], ""), "data:image/png;base64,") {
		t.Errorf("the preview is %s", preview.rawBody)
	}

	queued := receiver.asUser(http.MethodPost, "/api/v1/download", map[string]any{"source_url": address})
	if queued.status != http.StatusCreated || queued.data(t)["platform"] != platforms.SharedLinkPlatform {
		t.Fatalf("queueing answered %d: %s", queued.status, queued.rawBody)
	}

	owner := platforms.Owner{ID: receiver.userID, Layout: receiver.userLayout(receiver.userID)}
	steps := map[string]int{}
	fetch := func() error {
		_, _, failure := platforms.ImportShared(context.Background(), receiver.database, owner, address,
			func(step, _ string, _, _ int) { steps[step]++ })
		return failure
	}
	if failure := fetch(); failure != nil {
		t.Fatalf("the import failed: %v", failure)
	}
	if steps["downloading_files"] != 3 || steps["downloading_images"] != 2 {
		t.Errorf("the steps were %v", steps)
	}
	checkImported(t, receiver)

	if failure := fetch(); failure == nil || !strings.HasPrefix(failure.Error(), "error.duplicate_design:") {
		t.Errorf("the second import ended with %v", failure)
	}
	preview = receiver.asUser(http.MethodPost, "/api/v1/imports/share/preview", map[string]any{"url": address})
	if existing, _ := preview.data(t)["existing"].(map[string]any); existing["name"] != "Box: 2×1" {
		t.Errorf("the design is not recognised: %s", preview.rawBody)
	}
	checked := receiver.asUser(http.MethodGet, "/api/v1/designs/check-url?url="+sharedSource, nil)
	if checked.data(t)["exists"] != true {
		t.Errorf("the source is not recognised: %s", checked.rawBody)
	}
}

func TestShareLinkPreviewNamesTheReason(t *testing.T) {
	sender, token := sharedDesign(t)
	other := httptest.NewServer(sender.router)
	defer other.Close()
	website := httptest.NewServer(http.HandlerFunc(func(responseWriter http.ResponseWriter, _ *http.Request) {
		io.WriteString(responseWriter, "<html>")
	}))
	defer website.Close()

	receiver := newHarness(t)
	reason := func(address string) string {
		answer := receiver.asUser(http.MethodPost, "/api/v1/imports/share/preview", map[string]any{"url": address})
		key, _, _ := strings.Cut(answer.errorKey(t), ":")
		return key
	}
	unknown := strings.Repeat("0", 32)
	if key := reason(other.URL + "/?share=" + unknown); key != "error.share_link_gone" {
		t.Errorf("a revoked link is %s", key)
	}
	if key := reason(website.URL + "/?share=" + unknown); key != "error.share_link_invalid" {
		t.Errorf("another website is %s", key)
	}
	if key := reason(other.URL); key != "error.share_link_invalid" {
		t.Errorf("a link without a token is %s", key)
	}
	platforms.AllowPrivateDownloadsForTest = false
	if key := reason(other.URL + "/?share=" + token); key != "error.share_link_private" {
		t.Errorf("a private address is %s", key)
	}
}

// A file that is not as long as announced was cut off on the way.
func TestShareLinkImportRefusesACutOffFile(t *testing.T) {
	token := strings.Repeat("a", 32)
	size := 5
	other := httptest.NewServer(http.HandlerFunc(func(responseWriter http.ResponseWriter, request *http.Request) {
		if strings.HasSuffix(request.URL.Path, token) {
			json.NewEncoder(responseWriter).Encode(map[string]any{"data": map[string]any{
				"name": "Kurz", "files": []map[string]any{{"id": 1, "filename": "a.stl", "size_bytes": 10}}}})
			return
		}
		responseWriter.Write(bytes.Repeat([]byte("x"), size))
	}))
	defer other.Close()
	receiver := newHarness(t)
	owner := platforms.Owner{ID: receiver.userID, Layout: receiver.userLayout(receiver.userID)}
	for _, size = range []int{5, 5000} {
		_, _, failure := platforms.ImportShared(context.Background(), receiver.database, owner, other.URL+"/?share="+token,
			func(string, string, int, int) {})
		if failure != platforms.ErrShareUnreachable {
			t.Errorf("%d of 10 bytes ended with %v", size, failure)
		}
	}
	if count := receiver.count("SELECT COUNT(*) FROM designs"); count != 0 {
		t.Errorf("%d designs were created", count)
	}
}
