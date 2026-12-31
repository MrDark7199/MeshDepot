package api

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"meshdepot/internal/coerce"
	"meshdepot/internal/dbutil"
	"meshdepot/internal/httpx"
	"meshdepot/internal/logx"
	"meshdepot/internal/platforms"
)

// packageFile is one entry of a package: where it is and what it is called there.
type packageFile struct {
	path, name string
	method     uint16
}

// PublicSharePackage streams the shared design as a package that another
// MeshDepot imports: the files, the pictures and a design.json. It holds what the
// share page shows and nothing else.
func (server *Server) PublicSharePackage(responseWriter http.ResponseWriter, request *http.Request) {
	link, ok := server.resolveShareLink(request.PathValue("token"))
	if !ok {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	manifest, contents, failure := server.packageOf(link.designID)
	var incomplete incompleteError
	if errors.As(failure, &incomplete) {
		refuseIncomplete(responseWriter, incomplete)
		return
	}
	if failure != nil {
		logx.Errorf("[api] package of design %d: %v", link.designID, failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if manifest == nil {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	details, failure := json.MarshalIndent(manifest, "", "  ")
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}

	responseWriter.Header().Set("Content-Type", "application/zip")
	responseWriter.Header().Set("Content-Disposition",
		mime.FormatMediaType("attachment", map[string]string{"filename": packageFilename(manifest.Name)}))
	archive := zip.NewWriter(responseWriter)
	// The details and the pictures are stored as they are, so the import page can
	// read them out of a large package without unpacking anything.
	entry, failure := archive.CreateHeader(&zip.FileHeader{Name: platforms.PackageManifestName, Method: zip.Store})
	if failure == nil {
		_, failure = entry.Write(details)
	}
	for _, content := range contents {
		if failure != nil {
			break
		}
		failure = addToArchive(archive, content)
	}
	finishArchive(archive, failure)
}

// incompleteError names the files of a version that are not on the disk.
type incompleteError []string

func (missing incompleteError) Error() string { return "missing files: " + strings.Join(missing, ", ") }

// packageOf collects what goes into the package. manifest is nil for a design
// without files.
func (server *Server) packageOf(designID int) (*platforms.PackageManifest, []packageFile, error) {
	design, found, failure := dbutil.QueryMap(server.DB, `
		SELECT name, description, author, source_url, source_platform, source_id, cover_path, category, license, print_time_minutes
		FROM designs WHERE id = ? LIMIT 1`, designID)
	if failure != nil || !found {
		return nil, nil, failure
	}
	version, found, failure := dbutil.QueryMap(server.DB,
		"SELECT id, COALESCE(version, '') AS version FROM design_files WHERE id = ("+sharedVersion+")", designID)
	if failure != nil || !found {
		return nil, nil, failure
	}
	entries, failure := versionEntries(server.DB, coerce.Int(version["id"]))
	if failure != nil {
		return nil, nil, failure
	}
	images, failure := dbutil.QueryMaps(server.DB,
		"SELECT path, is_cover FROM design_images WHERE design_id = ? ORDER BY sort_order ASC, created_at ASC", designID)
	if failure != nil {
		return nil, nil, failure
	}

	layout := server.layout()
	if missing := missingFiles(layout, entries); len(missing) > 0 {
		return nil, nil, incompleteError(missing)
	}
	var contents []packageFile
	taken := map[string]bool{}
	for _, entry := range entries {
		name := platforms.UniqueName(platforms.PackageFilesFolder+"/"+zipEntryName(entry), taken)
		taken[strings.ToLower(name)] = true
		contents = append(contents, packageFile{path: entry.absPath(layout), name: name, method: zip.Deflate})
	}
	if len(contents) == 0 {
		return nil, nil, nil
	}

	text := func(key string) string { return coerce.StringOr(design[key], "") }
	manifest := &platforms.PackageManifest{
		Format: platforms.PackageFormat, Name: text("name"), Description: text("description"), Author: text("author"),
		SourceURL: text("source_url"), SourcePlatform: text("source_platform"), SourceID: text("source_id"),
		Category: text("category"), License: text("license"), PrintTimeMinutes: coerce.Int(design["print_time_minutes"]),
		Version: coerce.StringOr(version["version"], ""), Images: []string{},
	}
	addPicture := func(stored, name string) string {
		path := layout.Abs(stored)
		if stored == "" || strings.Contains(stored, "://") || !layout.Contains(path) || !fileExists(path) {
			return ""
		}
		name = platforms.PackageImagesFolder + "/" + name + strings.ToLower(filepath.Ext(stored))
		contents = append(contents, packageFile{path: path, name: name, method: zip.Store})
		return name
	}
	for _, image := range images {
		name := addPicture(coerce.StringOr(image["path"], ""), fmt.Sprintf("%02d", len(manifest.Images)+1))
		if name == "" {
			continue
		}
		manifest.Images = append(manifest.Images, name)
		if coerce.Int(image["is_cover"]) == 1 {
			manifest.Cover = name
		}
	}
	// A cover that is not one of the pictures.
	if manifest.Cover == "" {
		manifest.Cover = addPicture(text("cover_path"), "cover")
	}
	return manifest, contents, nil
}

func addToArchive(archive *zip.Writer, content packageFile) error {
	source, failure := os.Open(content.path)
	if failure != nil {
		return failure
	}
	defer source.Close()
	entry, failure := archive.CreateHeader(&zip.FileHeader{Name: content.name, Method: content.method})
	if failure != nil {
		return failure
	}
	_, failure = io.Copy(entry, source)
	return failure
}

// notInFilenames is what a file name cannot hold on one system or another.
var notInFilenames = regexp.MustCompile(`[\x00-\x1f\x7f<>:"/\\|?*]+`)

// packageFilename names the download after the design.
func packageFilename(name string) string {
	name = strings.Trim(notInFilenames.ReplaceAllString(name, " "), " .")
	name = strings.Join(strings.Fields(name), "-")
	if runes := []rune(name); len(runes) > 80 {
		name = strings.Trim(string(runes[:80]), "-.")
	}
	if name == "" {
		name = "design"
	}
	return name + platforms.PackageExtension
}

// SharedLinkPreview says what is behind a share link of another MeshDepot, before
// anything is imported.
func (server *Server) SharedLinkPreview(responseWriter http.ResponseWriter, request *http.Request) {
	var body struct {
		URL string `json:"url"`
	}
	_ = httpx.DecodeJSON(request, &body)
	link, ok := platforms.ParseSharedLink(body.URL)
	if !ok {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, platforms.ErrShareInvalid.Error())
		return
	}
	preview, failure := platforms.PreviewShared(request.Context(), server.DB, userID(request), link)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, failure.Error())
		return
	}
	httpx.Success(responseWriter, preview)
}

// PackageImport stores the design of an uploaded package.
func (server *Server) PackageImport(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	if !server.requireStorage(responseWriter, currentUserID) {
		return
	}
	limitRequestBody(responseWriter, request, maxModelUpload)
	if failure := request.ParseMultipartForm(64 << 20); failure != nil {
		uploadError(responseWriter, failure, "error.file_required")
		return
	}
	file, header, failure := request.FormFile("file")
	if failure != nil {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.file_required")
		return
	}
	defer file.Close()
	archive, failure := zip.NewReader(file, header.Size)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, platforms.ErrPackageInvalid.Error())
		return
	}
	designID, result, failure := platforms.ImportPackage(request.Context(), server.DB, server.owner(request), archive)
	if failure != nil {
		server.packageRefused(responseWriter, currentUserID, failure)
		return
	}
	// Listed among the finished imports, like one that went through the queue.
	dbutil.ExecLogged(server.DB, `INSERT INTO job_queue (kind, user_id, design_id, source_url, platform, status, progress, done_at)
		SELECT 'import', user_id, id, COALESCE(source_url, ''), ?, 'done', 100, CURRENT_TIMESTAMP FROM designs WHERE id = ?`,
		platforms.PackagePlatform, designID)
	server.afterBrowserImport(currentUserID, platforms.BrowserImportOutcome{
		DesignID: designID, Name: result.Name, Description: result.Description,
	})
	row, ok := server.fetchRow(responseWriter, "SELECT public_id AS id, name FROM designs WHERE id = ? LIMIT 1", designID)
	if !ok {
		return
	}
	httpx.SuccessStatus(responseWriter, http.StatusCreated, row, "Design imported")
}

func (server *Server) packageRefused(responseWriter http.ResponseWriter, currentUserID int, failure error) {
	key := failure.Error()
	switch {
	case strings.HasPrefix(key, "error.duplicate_design"):
		httpx.Error(responseWriter, http.StatusConflict, key)
	case errors.Is(failure, platforms.ErrArchiveUnreadable):
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, platforms.ErrPackageInvalid.Error())
	case strings.HasPrefix(key, "error."):
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, key)
	default:
		logx.Errorf("[api] package import for user %d: %v", currentUserID, failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
	}
}
