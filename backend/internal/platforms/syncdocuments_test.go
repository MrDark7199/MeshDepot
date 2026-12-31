package platforms

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"meshdepot/internal/db"
	"meshdepot/internal/storage"
)

// A PDF is compared like a part: by content, against what is already stored.
func TestSyncComparesInstructionsLikeParts(t *testing.T) {
	const part, manual = "Parts/body.stl", "Instructions/manual.pdf"
	cases := []struct {
		name          string
		first, second map[string]string
		missing       []string
		changed       bool
		files         []string // of the current version afterwards
	}{
		{"nothing changed", map[string]string{part: "a", manual: "m"}, map[string]string{part: "a", manual: "m"}, nil, false, []string{manual, part}},
		{"imported before PDFs were loaded", map[string]string{part: "a"}, map[string]string{part: "a", manual: "m"}, nil, true, []string{manual, part}},
		{"only the PDF changed", map[string]string{part: "a", manual: "m"}, map[string]string{part: "a", manual: "n"}, nil, true, []string{manual, part}},
		{"only the PDF failed to load", map[string]string{part: "a", manual: "m"}, map[string]string{part: "a"}, []string{manual}, false, []string{manual, part}},
		{"part changed, PDF failed to load", map[string]string{part: "a", manual: "m"}, map[string]string{part: "b"}, []string{manual}, true, []string{manual, part}},
		{"part changed, PDF taken down", map[string]string{part: "a", manual: "m"}, map[string]string{part: "b"}, nil, true, []string{part}},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			database, failure := db.Open(filepath.Join(t.TempDir(), "sync.db"))
			if failure != nil {
				t.Fatal(failure)
			}
			defer database.Close()
			if failure := db.InitSchema(database); failure != nil {
				t.Fatal(failure)
			}
			owner := Owner{ID: 1, Layout: storage.New(t.TempDir()).User("member")}
			staged := func(contents map[string]string) (files []DownloadedFile) {
				for _, name := range []string{part, manual} {
					if content, listed := contents[name]; listed {
						path := filepath.Join(t.TempDir(), filepath.Base(name))
						if failure := os.WriteFile(path, []byte(content), 0o644); failure != nil {
							t.Fatal(failure)
						}
						files = append(files, DownloadedFile{TempPath: path, Name: name})
					}
				}
				return files
			}
			designID, failure := SaveDownload(database, owner, "printables", "https://x/model/1", Result{Name: "Lamp", Files: staged(testCase.first)})
			if failure != nil {
				t.Fatal(failure)
			}
			changed, _, _, failure := SaveSyncVersion(database, owner, designID, Result{Files: staged(testCase.second), Missing: testCase.missing}, nil)
			if failure != nil || changed != testCase.changed {
				t.Fatalf("changed=%v (%v), want %v", changed, failure, testCase.changed)
			}

			rows, failure := database.Query(`SELECT e.relative_path, e.path FROM design_file_entries e
				JOIN design_files f ON f.id = e.design_file_id
				WHERE f.design_id = ? AND f.is_current = 1 ORDER BY e.relative_path`, designID)
			if failure != nil {
				t.Fatal(failure)
			}
			defer rows.Close()
			var files []string
			for rows.Next() {
				var name, path string
				if failure := rows.Scan(&name, &path); failure != nil {
					t.Fatal(failure)
				}
				if _, failure := os.Stat(owner.Layout.Abs(path)); failure != nil {
					t.Errorf("%s is listed but not on disk: %v", name, failure)
				}
				files = append(files, name)
			}
			if !slices.Equal(files, testCase.files) {
				t.Errorf("current version holds %q, want %q", files, testCase.files)
			}
		})
	}
}
