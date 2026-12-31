package platforms

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// Bounds for what one archive may unpack to. The upload limit covers only the
// compressed bytes, and a megabyte of ZIP can declare gigabytes. Variables, so
// a test does not have to write them out.
var (
	maxArchiveFiles       = 5000
	maxArchiveBytes int64 = 8 << 30
)

// ArchiveBudget is what is left of the bounds. One per operation, not per
// archive: an upload may bring many of them.
type ArchiveBudget struct {
	files int
	bytes int64
}

func NewArchiveBudget() *ArchiveBudget {
	return &ArchiveBudget{files: maxArchiveFiles, bytes: maxArchiveBytes}
}

var (
	// ErrArchiveTooLarge is an archive over the bounds. Nothing of it is unpacked:
	// a part of it would look like all of it.
	ErrArchiveTooLarge = errors.New("error.archive_too_large")
	// ErrArchiveUnreadable is anything that cannot be unpacked completely: damaged,
	// encrypted, or no ZIP at all.
	ErrArchiveUnreadable = errors.New("the archive cannot be read")
)

// UnpackArchive writes the files of a ZIP into directory and returns all of them
// or none. Names keep the folders of the archive, without a folder that holds
// everything, and are numbered where taken - which holds the names in use, in
// lower case, and gains the new ones. Hidden files and the ones macOS adds stay
// behind.
func UnpackArchive(reader *zip.Reader, directory string, taken map[string]bool, budget *ArchiveBudget) ([]DownloadedFile, error) {
	type entry struct {
		file *zip.File
		name string
	}
	var entries []entry
	var declared uint64
	for _, file := range reader.File {
		name := cleanArchiveName(file.Name)
		if file.FileInfo().IsDir() || name == "" || strings.HasPrefix(path.Base(name), ".") ||
			strings.HasPrefix(name, "__MACOSX/") || file.UncompressedSize64 == 0 {
			continue
		}
		// Compared before adding up, so a made-up size cannot overflow the sum.
		if len(entries) == budget.files || file.UncompressedSize64 > uint64(budget.bytes)-declared {
			return nil, ErrArchiveTooLarge
		}
		declared += file.UncompressedSize64
		entries = append(entries, entry{file: file, name: name})
	}

	common := ""
	for index, entry := range entries {
		top, _, nested := strings.Cut(entry.name, "/")
		if !nested || (index > 0 && top != common) {
			common = ""
			break
		}
		common = top
	}

	// Charged before the work, so an archive that breaks off near its end costs as
	// much as one that does not.
	budget.files -= len(entries)
	budget.bytes -= int64(declared)
	var files []DownloadedFile
	abandon := func(failure error) ([]DownloadedFile, error) {
		for _, file := range files {
			_ = os.Remove(file.TempPath)
		}
		return nil, failure
	}
	for _, entry := range entries {
		temporary, failure := unpackEntry(entry.file, directory)
		if failure != nil {
			return abandon(fmt.Errorf("%w: %s: %v", ErrArchiveUnreadable, entry.name, failure))
		}
		name := entry.name
		if common != "" {
			name = strings.TrimPrefix(name, common+"/")
		}
		files = append(files, DownloadedFile{TempPath: temporary, Name: name})
	}
	// Named only now, so an archive that fails leaves taken as it was.
	for index := range files {
		files[index].Name = UniqueName(files[index].Name, taken)
		taken[strings.ToLower(files[index].Name)] = true
	}
	return files, nil
}

// unpackEntry streams one entry to disk. The ZIP reader stops at the size the
// entry declares, so what was added up beforehand is also the most it writes.
func unpackEntry(file *zip.File, directory string) (string, error) {
	source, failure := file.Open()
	if failure != nil {
		return "", failure
	}
	defer source.Close()
	output, failure := os.CreateTemp(directory, "unpacked_*")
	if failure != nil {
		return "", failure
	}
	_, copyFailure := io.Copy(output, source)
	if failure := errors.Join(copyFailure, output.Close()); failure != nil {
		_ = os.Remove(output.Name())
		return "", failure
	}
	return output.Name(), nil
}

// cleanArchiveName drops everything from an entry's name that could lead out of
// the directory it lands in.
func cleanArchiveName(name string) string {
	var segments []string
	for _, segment := range strings.Split(strings.ReplaceAll(strings.ToValidUTF8(name, "_"), "\\", "/"), "/") {
		if segment != "" && segment != "." && segment != ".." {
			segments = append(segments, segment)
		}
	}
	return strings.Join(segments, "/")
}

// freeTempPath is where a download can be written without replacing another one
// of the same name.
func freeTempPath(directory, name string) string {
	return filepath.Join(directory, uniqueNameWhere(sanitizeFileName(name), func(candidate string) bool {
		_, failure := os.Lstat(filepath.Join(directory, candidate))
		return failure == nil
	}))
}
