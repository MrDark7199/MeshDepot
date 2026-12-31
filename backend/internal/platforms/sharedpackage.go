package platforms

import (
	"archive/zip"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"meshdepot/internal/storage"
)

// maxManifestBytes is far above any design.json: a description is the only long
// field in it.
const maxManifestBytes = 4 << 20

// ImportPackage stores the design of an uploaded package.
func ImportPackage(ctx context.Context, db *sql.DB, owner Owner, archive *zip.Reader) (int, Result, error) {
	manifest, failure := readManifest(archive)
	if failure != nil {
		return 0, Result{}, failure
	}
	result, platform, sourceURL := sharedDetails(manifest)
	// Asked before unpacking, so a design that is there already costs nothing.
	if failure := refuseKnown(db, owner.ID, platform, result.SourceID, sourceURL); failure != nil {
		return 0, Result{}, failure
	}

	directory, failure := makeTempDir(ctx, owner.Layout)
	if failure != nil {
		return 0, Result{}, failure
	}
	unpacked, failure := UnpackArchive(archive, directory, map[string]bool{}, NewArchiveBudget())
	if failure != nil {
		return 0, Result{}, failure
	}
	pictures := map[string]string{}
	for _, file := range unpacked {
		folder, name, nested := strings.Cut(file.Name, "/")
		switch {
		case nested && folder == PackageFilesFolder:
			result.Files = append(result.Files, DownloadedFile{TempPath: file.TempPath, Name: name})
		case nested && folder == PackageImagesFolder:
			pictures[file.Name] = file.TempPath
		}
	}
	if len(result.Files) == 0 {
		return 0, Result{}, ErrPackageInvalid
	}

	staged := map[string]string{}
	stage := func(name string) string {
		if done, ok := staged[name]; ok {
			return done
		}
		staged[name] = stagePicture(pictures[name], len(staged))
		return staged[name]
	}
	for _, name := range manifest.Images[:min(len(manifest.Images), maxSharedImages)] {
		if _, done := staged[name]; done {
			continue
		}
		if picture := stage(name); picture != "" {
			result.AllImages = append(result.AllImages, picture)
		}
	}
	if manifest.Cover != "" {
		result.CoverPath = stage(manifest.Cover)
	}

	designID, failure := saveShared(db, owner, platform, sourceURL, result)
	return designID, result, failure
}

// UnpackVersion unpacks a ZIP uploaded as the files of a version. Of a package
// made by MeshDepot only the files count: its pictures and design.json belong to
// a design, not to a version. Any other ZIP is unpacked as it is.
func UnpackVersion(archive *zip.Reader, directory string, taken map[string]bool, budget *ArchiveBudget) ([]DownloadedFile, error) {
	if _, failure := readManifest(archive); failure != nil {
		return UnpackArchive(archive, directory, taken, budget)
	}
	unpacked, failure := UnpackArchive(archive, directory, map[string]bool{}, budget)
	if failure != nil {
		return nil, failure
	}
	var files []DownloadedFile
	for _, file := range unpacked {
		if name, ok := strings.CutPrefix(file.Name, PackageFilesFolder+"/"); ok {
			files = append(files, DownloadedFile{TempPath: file.TempPath, Name: name})
		}
	}
	// A design.json of another kind, beside files that are laid out differently.
	if len(files) == 0 {
		files = unpacked
	}
	for index := range files {
		files[index].Name = UniqueName(files[index].Name, taken)
		taken[strings.ToLower(files[index].Name)] = true
	}
	return files, nil
}

// readManifest finds design.json, also below the one folder that packing a
// package again puts around it.
func readManifest(archive *zip.Reader) (PackageManifest, error) {
	var manifest PackageManifest
	for _, file := range archive.File {
		name := cleanArchiveName(file.Name)
		if name != PackageManifestName {
			folder, rest, _ := strings.Cut(name, "/")
			if rest != PackageManifestName || folder == PackageFilesFolder || folder == PackageImagesFolder {
				continue
			}
		}
		source, failure := file.Open()
		if failure != nil {
			return manifest, ErrPackageInvalid
		}
		content, failure := io.ReadAll(io.LimitReader(source, maxManifestBytes+1))
		source.Close()
		if failure != nil || len(content) > maxManifestBytes {
			return manifest, ErrPackageInvalid
		}
		// The format on its own first: a later one may have changed the other fields.
		var version struct {
			Format int `json:"format"`
		}
		if json.Unmarshal(content, &version) != nil || version.Format < 1 {
			return manifest, ErrPackageInvalid
		}
		if version.Format > PackageFormat {
			return manifest, ErrPackageTooNew
		}
		if json.Unmarshal(content, &manifest) != nil {
			return manifest, ErrPackageInvalid
		}
		return manifest, nil
	}
	return manifest, ErrPackageInvalid
}

// stagePicture checks that a file really is one of the allowed picture formats
// and gives it a name that fits, since the ending decides how it is served.
func stagePicture(source string, suffix int) string {
	if source == "" {
		return ""
	}
	file, failure := os.Open(source)
	if failure != nil {
		return ""
	}
	head := make([]byte, 512)
	length, _ := io.ReadFull(file, head)
	file.Close()
	extension, ok := imageExtension(head[:length])
	if !ok {
		return ""
	}
	staged := filepath.Join(filepath.Dir(source), pictureName(suffix, extension))
	if os.Rename(source, staged) != nil {
		return ""
	}
	return staged
}

// stagePictureBytes is stagePicture for a picture that was downloaded.
func stagePictureBytes(directory string, content []byte, suffix int) string {
	extension, ok := imageExtension(content)
	if !ok {
		return ""
	}
	staged := filepath.Join(directory, pictureName(suffix, extension))
	if storage.WriteFile(staged, content) != nil {
		return ""
	}
	return staged
}

func pictureName(suffix int, extension string) string {
	return fmt.Sprintf("cover_%d_%d.%s", time.Now().UnixNano(), suffix, extension)
}
