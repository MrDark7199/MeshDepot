package platforms

import (
	"archive/zip"
	"bytes"
	"context"
	"path/filepath"
	"testing"

	"meshdepot/internal/storage"
)

func TestFillPrintDetailsReadsStoredProjects(t *testing.T) {
	database, layout, owner, designID := galleryFixture(t)
	if _, failure := database.Exec("INSERT INTO design_files (id, design_id, version, filename, path) VALUES (1, ?, '1.0', 'a', 'a')", designID); failure != nil {
		t.Fatal(failure)
	}
	project := func(name string) string {
		var buffer bytes.Buffer
		writer := zip.NewWriter(&buffer)
		part, _ := writer.Create(name)
		part.Write([]byte("; layer_height = 0.2\n"))
		writer.Close()
		return buffer.String()
	}
	for name, content := range map[string]string{
		"settings.3MF": project("Metadata/Slic3r_PE.config"), "plain.3mf": project("3D/3dmodel.model"), "missing.3mf": "", "part.stl": "solid",
	} {
		path := filepath.Join(owner.Layout.Version(designID, "1.0"), name)
		if content != "" {
			if failure := storage.WriteFile(path, []byte(content)); failure != nil {
				t.Fatal(failure)
			}
		}
		if _, failure := database.Exec("INSERT INTO design_file_entries (design_file_id, filename, path) VALUES (1, ?, ?)", name, layout.Rel(path)); failure != nil {
			t.Fatal(failure)
		}
	}
	FillPrintDetails(context.Background(), database, layout)
	for name, want := range map[string]any{"settings.3MF": `{"layer_height":0.2}`, "plain.3mf": "", "missing.3mf": nil, "part.stl": nil} {
		var got any
		if failure := database.QueryRow("SELECT gcode_meta FROM design_file_entries WHERE filename = ?", name).Scan(&got); failure != nil {
			t.Fatal(failure)
		}
		if got != want {
			t.Errorf("%s holds %v, want %v", name, got, want)
		}
	}
}
