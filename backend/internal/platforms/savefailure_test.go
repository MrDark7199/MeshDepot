package platforms

import (
	"database/sql"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"meshdepot/internal/db"
	"meshdepot/internal/storage"
)

func libraryForTest(t *testing.T) (*sql.DB, Owner) {
	t.Helper()
	database, failure := db.Open(filepath.Join(t.TempDir(), "p.db"))
	if failure != nil {
		t.Fatal(failure)
	}
	t.Cleanup(func() { database.Close() })
	if failure := db.InitSchema(database); failure != nil {
		t.Fatal(failure)
	}
	return database, Owner{ID: 1, Layout: storage.New(t.TempDir()).User("a3f1c8e94b2d7f0a5c6e1b8d4a9f2c37")}
}

func filesBelow(t *testing.T, directory string) (files []string) {
	t.Helper()
	filepath.WalkDir(directory, func(path string, item os.DirEntry, failure error) error {
		if failure == nil && !item.IsDir() {
			files = append(files, path)
		}
		return nil
	})
	return files
}

// A file that cannot be stored fails the version instead of being left out, and
// what was stored up to then goes again.
func TestAFileThatCannotBeStoredFailsTheVersion(t *testing.T) {
	database, owner := libraryForTest(t)
	staging := t.TempDir()
	stage := func(name, content string) DownloadedFile {
		path := filepath.Join(staging, name)
		if failure := os.WriteFile(path, []byte(content), 0o644); failure != nil {
			t.Fatal(failure)
		}
		return DownloadedFile{TempPath: path, Name: name}
	}
	gone := DownloadedFile{TempPath: filepath.Join(staging, "gone"), Name: "gone.stl"}
	count := func(table string) (rows int) {
		database.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&rows)
		return rows
	}

	if _, failure := SaveDownload(database, owner, "printables", "https://x/1", Result{Name: "Lamp", Files: []DownloadedFile{stage("a.stl", "one"), gone}}); failure != errStoreFailed {
		t.Fatalf("got %v", failure)
	}
	if count("designs") != 0 || len(filesBelow(t, owner.Layout.Root())) != 0 {
		t.Fatalf("left behind: %d designs, %v", count("designs"), filesBelow(t, owner.Layout.Root()))
	}

	designID, failure := SaveDownload(database, owner, "printables", "https://x/1", Result{Name: "Lamp", Files: []DownloadedFile{stage("a.stl", "one")}})
	if failure != nil {
		t.Fatal(failure)
	}
	before := len(filesBelow(t, owner.Layout.Root()))
	if changed, _, _, failure := SaveSyncVersion(database, owner, designID, Result{Files: []DownloadedFile{stage("a.stl", "two"), gone}}, nil); changed || failure != errStoreFailed {
		t.Fatalf("sync: %v %v", changed, failure)
	}
	if _, failure := AddFilesToCurrentVersion(database, owner, designID, []DownloadedFile{stage("b.stl", "three"), gone}); failure != errStoreFailed {
		t.Fatalf("add: %v", failure)
	}
	if count("design_files") != 1 || count("design_file_entries") != 1 || len(filesBelow(t, owner.Layout.Root())) != before {
		t.Fatalf("left behind: %v", filesBelow(t, owner.Layout.Root()))
	}
}

func TestBrowserImportCleansUpBehindItself(t *testing.T) {
	database, owner := libraryForTest(t)
	content := filepath.Join(t.TempDir(), "a.stl")
	os.WriteFile(content, make([]byte, 4096), 0o644)
	_, failure := ImportUploadsFromBrowser(database, owner, BrowserImportRequest{Name: "Lamp", Platform: "manual"},
		[]BrowserUpload{{Name: "a.stl", Open: func() (io.ReadCloser, error) { return os.Open(content) }}})
	if failure != nil {
		t.Fatal(failure)
	}
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		left, _ := os.ReadDir(owner.Layout.Temp())
		if len(left) == 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("still there: %v", left)
		}
	}
}
