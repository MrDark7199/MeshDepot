package platforms

import (
	"archive/zip"
	"bytes"
	"slices"
	"testing"
)

func TestUnpackVersionTakesOnlyTheFilesOfAPackage(t *testing.T) {
	const manifest = `{"format": 1, "name": "Goose", "images": ["images/01.jpg"]}`
	cases := []struct {
		name    string
		entries map[string]string
		taken   []string
		want    []string
	}{
		{"package", map[string]string{"design.json": manifest, "files/beak.stl": "a", "files/feet/left.stl": "b", "images/01.jpg": "c"},
			nil, []string{"beak.stl", "feet/left.stl"}},
		{"packed again with a folder around it", map[string]string{"Goose/design.json": manifest, "Goose/files/beak.stl": "a", "Goose/images/01.jpg": "c"},
			nil, []string{"beak.stl"}},
		{"name in use", map[string]string{"design.json": manifest, "files/beak.stl": "a", "images/01.jpg": "c"},
			[]string{"beak.stl"}, []string{"beak-2.stl"}},
		{"any other ZIP", map[string]string{"files/beak.stl": "a", "images/01.jpg": "c"},
			nil, []string{"files/beak.stl", "images/01.jpg"}},
		{"another design.json", map[string]string{"design.json": `{"title": "x"}`, "files/beak.stl": "a"},
			nil, []string{"design.json", "files/beak.stl"}},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			var packed bytes.Buffer
			writer := zip.NewWriter(&packed)
			for name, content := range testCase.entries {
				entry, failure := writer.Create(name)
				if failure != nil {
					t.Fatal(failure)
				}
				_, _ = entry.Write([]byte(content))
			}
			if failure := writer.Close(); failure != nil {
				t.Fatal(failure)
			}
			archive, failure := zip.NewReader(bytes.NewReader(packed.Bytes()), int64(packed.Len()))
			if failure != nil {
				t.Fatal(failure)
			}
			taken := map[string]bool{}
			for _, name := range testCase.taken {
				taken[name] = true
			}
			files, failure := UnpackVersion(archive, t.TempDir(), taken, NewArchiveBudget())
			if failure != nil {
				t.Fatal(failure)
			}
			var got []string
			for _, file := range files {
				got = append(got, file.Name)
			}
			slices.Sort(got)
			if !slices.Equal(got, testCase.want) {
				t.Errorf("unpacked %q, want %q", got, testCase.want)
			}
		})
	}
}
