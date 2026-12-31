package platforms

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"meshdepot/internal/db"
	"meshdepot/internal/storage"
)

func TestMakerWorldDocumentsAreSortedIntoFolders(t *testing.T) {
	const answer = `{"title":"Truck","designExtension":{
		"design_guide":[{"name":"ASSEMBLY MANUAL.pdf","url":"https://cdn.example/a.pdf"}],
		"design_bom":[{"name":"parts","url":"https://cdn.example/b.xlsx"},{"name":"","url":"https://cdn.example/c.csv?x=1"}],
		"design_other":{"unexpected":"shape"}},
		"instances":[
			{"id":11,"title":"One","extention":{"modelInfo":{"auxiliaryGuide":[{"name":"../../one.pdf","url":"https://cdn.example/one.pdf"}]}}},
			{"id":22,"title":"Two","extention":{"modelInfo":{"auxiliaryOther":[{"name":"two.zip","url":"https://cdn.example/two.zip"},
				{"name":"again.pdf","url":"https://cdn.example/a.pdf"},{"name":"nowhere.pdf","url":""}]}}}]}`
	var design makerWorldDesign
	if failure := json.Unmarshal([]byte(answer), &design); failure != nil {
		t.Fatal(failure)
	}
	names := func(profile string) (list []string) {
		for _, document := range design.documents(design.chosen(profile)) {
			list = append(list, document.Name)
		}
		return list
	}
	shared := []string{"Guides/ASSEMBLY MANUAL.pdf", "BOM/parts.xlsx", "BOM/c.csv"}
	if got, want := names("22"), append(slices.Clone(shared), "Other files/two.zip"); !slices.Equal(got, want) {
		t.Errorf("one profile lists %q, want %q", got, want)
	}
	if got, want := names(""), append(slices.Clone(shared), "Guides/one.pdf", "Other files/two.zip"); !slices.Equal(got, want) {
		t.Errorf("the whole design lists %q, want %q", got, want)
	}
}

// documentShelf is a design with one part and a platform that serves documents.
type documentShelf struct {
	*testing.T
	database *sql.DB
	owner    Owner
	designID int
	server   *httptest.Server
	served   map[string]string // path to content, which is the ETag as well
	loaded   []string
	sync     func(part string, documents ...Document) bool
	files    func() []string
	versions func() int
	limit    func(bytes int)
}

func newDocumentShelf(t *testing.T) *documentShelf {
	AllowPrivateDownloadsForTest = true
	t.Cleanup(func() { AllowPrivateDownloadsForTest = false })
	database, failure := db.Open(filepath.Join(t.TempDir(), "documents.db"))
	if failure != nil {
		t.Fatal(failure)
	}
	t.Cleanup(func() { database.Close() })
	if failure := db.InitSchema(database); failure != nil {
		t.Fatal(failure)
	}
	shelf := &documentShelf{T: t, database: database, owner: Owner{ID: 1, Layout: storage.New(t.TempDir()).User("member")}, served: map[string]string{}}
	shelf.server = httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		content, there := shelf.served[request.URL.Path]
		if !there {
			http.NotFound(writer, request)
			return
		}
		writer.Header().Set("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256([]byte(content))))
		if request.Method == http.MethodGet {
			shelf.loaded = append(shelf.loaded, request.URL.Path)
			fmt.Fprint(writer, content)
		}
	}))
	t.Cleanup(shelf.server.Close)

	part := func(content string) []DownloadedFile {
		path := filepath.Join(t.TempDir(), "part")
		if failure := os.WriteFile(path, []byte(content), 0o644); failure != nil {
			t.Fatal(failure)
		}
		return []DownloadedFile{{TempPath: path, Name: "plate.3mf"}}
	}
	// The order of the worker: fetch, store the files, store the documents.
	shelf.sync = func(content string, documents ...Document) (changed bool) {
		result := Result{Name: "Truck", Files: part(content), Documents: documents}
		shelf.loaded = nil
		fetched, failed := FetchDocuments(t.Context(), database, shelf.owner, shelf.designID, documents, nil)
		for _, document := range failed {
			result.Missing = append(result.Missing, document.Name)
		}
		var failure error
		if shelf.designID == 0 {
			shelf.designID, failure = SaveDownload(database, shelf.owner, "makerworld", "https://makerworld.com/models/1", result)
		} else {
			changed, _, _, failure = SaveSyncVersion(database, shelf.owner, shelf.designID, result, nil)
		}
		if failure != nil {
			t.Fatal(failure)
		}
		if failure := SaveDocuments(database, shelf.owner, shelf.designID, fetched); failure != nil {
			t.Fatal(failure)
		}
		return changed
	}
	shelf.limit = func(bytes int) {
		if _, failure := database.Exec("UPDATE users SET storage_quota_bytes = ? WHERE id = ?", bytes, shelf.owner.ID); failure != nil {
			t.Fatal(failure)
		}
	}
	shelf.versions = func() (count int) {
		database.QueryRow("SELECT COUNT(*) FROM design_files WHERE design_id = ?", shelf.designID).Scan(&count)
		return count
	}
	// "path=content" of the current version, checked against its counters.
	shelf.files = func() (list []string) {
		rows, failure := database.Query(`SELECT e.relative_path, e.path, e.size_bytes, f.file_count, f.size_bytes FROM design_file_entries e
			JOIN design_files f ON f.id = e.design_file_id WHERE f.design_id = ? AND f.is_current = 1 ORDER BY e.relative_path`, shelf.designID)
		if failure != nil {
			t.Fatal(failure)
		}
		defer rows.Close()
		var count, total, sum int
		for rows.Next() {
			var name, path string
			var size int
			if failure := rows.Scan(&name, &path, &size, &count, &total); failure != nil {
				t.Fatal(failure)
			}
			content, failure := os.ReadFile(shelf.owner.Layout.Abs(path))
			if failure != nil {
				t.Error(failure)
			}
			sum += size
			list = append(list, name+"="+string(content))
		}
		if count != len(list) || total != sum {
			t.Errorf("the version counts %d files of %d bytes, it holds %d of %d", count, total, len(list), sum)
		}
		return list
	}
	return shelf
}

func (shelf *documentShelf) holds(want ...string) {
	shelf.Helper()
	if got := shelf.files(); !slices.Equal(got, want) {
		shelf.Errorf("the current version holds %q, want %q", got, want)
	}
}

func TestDocumentsAreLoadedOnceAndReplacedInPlace(t *testing.T) {
	shelf := newDocumentShelf(t)
	manual := Document{Name: "Guides/manual.pdf", URL: shelf.server.URL + "/1.pdf"}
	shelf.served["/1.pdf"] = "first"

	shelf.sync("a", manual)
	shelf.holds("Guides/manual.pdf=first", "plate.3mf=a")

	if changed := shelf.sync("a", manual); changed || len(shelf.loaded) != 0 {
		t.Errorf("an unchanged design was changed (%v) or its manual loaded again: %q", changed, shelf.loaded)
	}

	shelf.served["/1.pdf"] = "second"
	shelf.sync("a", manual)
	shelf.holds("Guides/manual.pdf=second", "plate.3mf=a")

	// The same manual at a new address.
	manual.URL = shelf.server.URL + "/2.pdf"
	shelf.served["/2.pdf"] = "third"
	shelf.sync("a", manual)
	shelf.holds("Guides/manual.pdf=third", "plate.3mf=a")
	if count := shelf.versions(); count != 1 {
		t.Errorf("new manuals alone made %d versions", count)
	}
	if blobs := shelf.blobs(); blobs != 2 {
		t.Errorf("%d blobs are left of a part and a manual", blobs)
	}
}

func (shelf *documentShelf) blobs() (count int) {
	filepath.WalkDir(shelf.owner.Layout.Root(), func(path string, item os.DirEntry, _ error) error {
		if !item.IsDir() && strings.Contains(path, "blob") {
			count++
		}
		return nil
	})
	return count
}

// An archive packed again has other bytes and the same content.
func TestARepackedArchiveLeavesNothingBehind(t *testing.T) {
	shelf := newDocumentShelf(t)
	packed := func(at time.Time) string {
		var buffer bytes.Buffer
		writer := zip.NewWriter(&buffer)
		entry, failure := writer.CreateHeader(&zip.FileHeader{Name: "a.txt", Modified: at})
		if failure != nil {
			t.Fatal(failure)
		}
		fmt.Fprint(entry, "content")
		writer.Close()
		return buffer.String()
	}
	archive := Document{Name: "Other files/a.zip", URL: shelf.server.URL + "/a.zip"}
	first := packed(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC))
	shelf.served["/a.zip"] = first
	shelf.sync("a", archive)
	shelf.served["/a.zip"] = packed(time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC))
	shelf.sync("a", archive)
	if len(shelf.loaded) != 1 {
		t.Fatalf("the archive was not loaded again: %q", shelf.loaded)
	}
	shelf.holds("Other files/a.zip="+first, "plate.3mf=a")
	if blobs := shelf.blobs(); blobs != 2 {
		t.Errorf("%d blobs are left of a part and an archive", blobs)
	}
}

func TestANewPrintVersionTakesTheDocumentsAlong(t *testing.T) {
	shelf := newDocumentShelf(t)
	manual := Document{Name: "Guides/manual.pdf", URL: shelf.server.URL + "/1.pdf"}
	list := Document{Name: "BOM/list.csv", URL: shelf.server.URL + "/list.csv"}
	shelf.served["/1.pdf"], shelf.served["/list.csv"] = "manual", "list"
	shelf.sync("a", manual, list)

	if !shelf.sync("b", manual, list) || len(shelf.loaded) != 0 {
		t.Errorf("no new version, or documents loaded again: %q", shelf.loaded)
	}
	shelf.holds("BOM/list.csv=list", "Guides/manual.pdf=manual", "plate.3mf=b")

	// A changed manual that cannot be loaded leaves the old one, a list taken down
	// is not in the next version.
	manual.URL = shelf.server.URL + "/gone.pdf"
	shelf.sync("c", manual)
	shelf.holds("Guides/manual.pdf=manual", "plate.3mf=c")
	shelf.served["/gone.pdf"] = "back"
	shelf.sync("c", manual)
	shelf.holds("Guides/manual.pdf=back", "plate.3mf=c")
	if count := shelf.versions(); count != 3 {
		t.Errorf("%d versions, want 3", count)
	}
}

func TestMakerWorldPublicDocumentsOfAnUnreachableDesign(t *testing.T) {
	live := MakerWorldDesignAPI
	MakerWorldDesignAPI = "http://127.0.0.1:1/"
	defer func() { MakerWorldDesignAPI = live }()
	if got := makerWorldPublicDocuments(context.Background(), "https://makerworld.com/models/1"); got != nil {
		t.Errorf("got %v", got)
	}
}

func TestDocumentsThatShareANameOrAContentStayApart(t *testing.T) {
	shelf := newDocumentShelf(t)
	first := Document{Name: "Guides/guide.pdf", URL: shelf.server.URL + "/1.pdf"}
	second := Document{Name: "Guides/guide.pdf", URL: shelf.server.URL + "/2.pdf"}
	shelf.served["/1.pdf"], shelf.served["/2.pdf"] = "one", "two"
	shelf.sync("a", first, second)
	shelf.holds("Guides/guide-2.pdf=two", "Guides/guide.pdf=one", "plate.3mf=a")

	// One content at two addresses is one file, until one of them changes.
	third := Document{Name: "BOM/copy.pdf", URL: shelf.server.URL + "/3.pdf"}
	shelf.served["/3.pdf"] = "one"
	shelf.sync("a", first, second, third)
	shelf.holds("Guides/guide-2.pdf=two", "Guides/guide.pdf=one", "plate.3mf=a")
	shelf.served["/1.pdf"] = "new"
	shelf.sync("a", first, second, third)
	shelf.holds("Guides/guide-2.pdf=two", "Guides/guide-3.pdf=new", "Guides/guide.pdf=one", "plate.3mf=a")
}

// What the owner put there is theirs, even if the platform offers the same.
func TestAChangedDocumentLeavesTheOwnersFileAlone(t *testing.T) {
	shelf := newDocumentShelf(t)
	shelf.sync("mine")
	manual := Document{Name: "Guides/manual.pdf", URL: shelf.server.URL + "/1.pdf"}
	shelf.served["/1.pdf"] = "mine"
	shelf.sync("mine", manual)
	shelf.holds("plate.3mf=mine")
	shelf.served["/1.pdf"] = "changed"
	shelf.sync("mine", manual)
	shelf.holds("Guides/manual.pdf=changed", "plate.3mf=mine")
}

func TestDocumentsStayWithinTheStorageLimit(t *testing.T) {
	shelf := newDocumentShelf(t)
	shelf.limit(10)
	shelf.served["/big.pdf"], shelf.served["/small.pdf"] = strings.Repeat("x", 11), "small"
	shelf.sync("a", Document{Name: "Guides/big.pdf", URL: shelf.server.URL + "/big.pdf"},
		Document{Name: "Guides/small.pdf", URL: shelf.server.URL + "/small.pdf"})
	shelf.holds("Guides/small.pdf=small", "plate.3mf=a")
	shelf.limit(0)
	if room := documentRoom(shelf.database, shelf.owner.ID, shelf.designID); room != maxDocumentBytes-int64(len("small")) {
		t.Errorf("there is room for %d more bytes", room)
	}
}

// What a server sends costs the budget, even when nothing is kept of it.
func TestAnOversizedDownloadIsChargedToTheBudget(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		writer.(http.Flusher).Flush() // no length is announced
		fmt.Fprint(writer, "twelve bytes")
	}))
	defer server.Close()
	budget := int64(10)
	written, _ := streamDownloadWith(context.Background(), server.Client(), server.URL, filepath.Join(t.TempDir(), "a"), nil, &budget)
	if written != 0 || budget > 0 {
		t.Errorf("%d bytes were kept and %d are left of the budget", written, budget)
	}
}
