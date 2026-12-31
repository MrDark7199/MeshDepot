package platforms

import (
	"archive/zip"
	"bytes"
	"errors"
	"os"
	"testing"
)

func openArchive(t *testing.T, names ...string) *zip.Reader {
	t.Helper()
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	for _, name := range names {
		entry, failure := writer.Create(name)
		if failure != nil {
			t.Fatal(failure)
		}
		entry.Write([]byte("content of " + name))
	}
	writer.Close()
	reader, failure := zip.NewReader(bytes.NewReader(buffer.Bytes()), int64(buffer.Len()))
	if failure != nil {
		t.Fatal(failure)
	}
	return reader
}

func TestUnpackArchiveKeepsEveryFile(t *testing.T) {
	files, failure := UnpackArchive(openArchive(t, "links/teil.stl", "rechts/teil.stl", "Füße/größe.stl", "../aussen.stl", "__MACOSX/x.stl", ".DS_Store"),
		t.TempDir(), map[string]bool{"links/teil.stl": true}, NewArchiveBudget())
	if failure != nil {
		t.Fatal(failure)
	}
	names := map[string]bool{}
	for _, file := range files {
		names[file.Name] = true
		if _, failure := os.Stat(file.TempPath); failure != nil {
			t.Fatal(failure)
		}
	}
	if len(files) != 4 || len(names) != 4 || names["links/teil.stl"] || !names["rechts/teil.stl"] || !names["Füße/größe.stl"] || names["../aussen.stl"] {
		t.Fatalf("unpacked %v", names)
	}
}

// All or nothing, and the bounds hold for the whole operation.
func TestUnpackArchiveStaysWithinTheBudget(t *testing.T) {
	directory := t.TempDir()
	budget := &ArchiveBudget{files: 3, bytes: 1000}
	if _, failure := UnpackArchive(openArchive(t, "a", "b"), directory, map[string]bool{}, budget); failure != nil {
		t.Fatal(failure)
	}
	if _, failure := UnpackArchive(openArchive(t, "c", "d"), directory, map[string]bool{}, budget); !errors.Is(failure, ErrArchiveTooLarge) {
		t.Fatalf("the second archive answered %v", failure)
	}
	if _, failure := UnpackArchive(openArchive(t, "e"), directory, map[string]bool{}, &ArchiveBudget{files: 3, bytes: 5}); !errors.Is(failure, ErrArchiveTooLarge) {
		t.Fatalf("too many bytes answered %v", failure)
	}
	left, _ := os.ReadDir(directory)
	if len(left) != 2 {
		t.Fatalf("%d files are on disk", len(left))
	}
}
