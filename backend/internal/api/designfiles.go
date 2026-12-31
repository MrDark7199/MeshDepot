package api

import (
	"archive/zip"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"meshdepot/internal/coerce"
	"mime/multipart"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"meshdepot/internal/blobstore"
	"meshdepot/internal/dbutil"
	"meshdepot/internal/httpx"
	"meshdepot/internal/platforms"
	"meshdepot/internal/printmeta"
	"meshdepot/internal/storage"

	"meshdepot/internal/logx"
)

const downloadTokenTTL = 30 * time.Minute

// storedFile is the metadata of a file in the blob store. gcodeMeta holds the
// extracted print parameters as JSON, for resin formats as well; the column
// keeps its historic name.
type storedFile struct {
	filename, blobPath, fileHash, blobHash, relativePath string
	size                                                 int64
	gcodeMeta                                            string
	// isNew: the content was not in the store before.
	isNew bool
	// published is the file this upload added to its version, for discardStored.
	published string
}

// maxVersionNumber bounds a version number: it ends up in path names and is
// sorted with CAST(version AS REAL).
const maxVersionNumber = 100000

// numericVersion checks whether value is a plain number. ParseFloat also accepts
// "NaN", "Inf" and "1e400", which would reach path names and make the version
// ordering unpredictable, so they are rejected along with negative values.
func numericVersion(value string) bool {
	if value == "" {
		return false
	}
	parsed, failure := strconv.ParseFloat(value, 64)
	if failure != nil {
		return false
	}
	if math.IsNaN(parsed) || math.IsInf(parsed, 0) {
		return false
	}
	return parsed >= 0 && parsed <= maxVersionNumber
}

// decodeEntryMeta turns the gcode_meta JSON string from the DB into a real
// object, so the frontend can read the print parameters directly.
func decodeEntryMeta(entries []map[string]any) {
	for _, entry := range entries {
		metaJSON, ok := entry["gcode_meta"].(string)
		if !ok || metaJSON == "" {
			delete(entry, "gcode_meta")
			continue
		}
		var decoded map[string]any
		if json.Unmarshal([]byte(metaJSON), &decoded) == nil {
			entry["gcode_meta"] = decoded
		} else {
			delete(entry, "gcode_meta")
		}
	}
}

func (server *Server) requireDesignAccess(responseWriter http.ResponseWriter, designID, currentUserID int) (designRow, bool) {
	design, found, failure := scanDesign(server.DB.QueryRow("SELECT "+designColumns+` FROM designs d
		WHERE d.id = ? AND (d.user_id = ? OR EXISTS (
			SELECT 1 FROM design_shares ds WHERE ds.design_id = d.id AND ds.shared_with_user_id = ?))
		LIMIT 1`, designID, currentUserID, currentUserID))
	return design, server.rowOK(responseWriter, found, failure)
}

// requireOwnedDesign is requireDesignAccess plus the owner restriction: shared
// users may read a design, but not change its files.
func (server *Server) requireOwnedDesign(responseWriter http.ResponseWriter, designID, currentUserID int) (designRow, bool) {
	design, ok := server.requireDesignAccess(responseWriter, designID, currentUserID)
	if !ok {
		return designRow{}, false
	}
	if design.UserID != currentUserID {
		httpx.Error(responseWriter, http.StatusForbidden, "error.unauthorized")
		return designRow{}, false
	}
	return design, true
}

func (server *Server) FilesIndex(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "designId")
	if !ok {
		return
	}
	if _, ok := server.requireDesignAccess(responseWriter, designID, currentUserID); !ok {
		return
	}
	versions, _ := dbutil.QueryMaps(server.DB, "SELECT * FROM design_files WHERE design_id = ? ORDER BY is_current DESC, created_at DESC", designID)
	for _, version := range versions {
		entries, _ := dbutil.QueryMaps(server.DB, "SELECT * FROM design_file_entries WHERE design_file_id = ? ORDER BY sort_order ASC, relative_path ASC, filename ASC", coerce.Int(version["id"]))
		decodeEntryMeta(entries)
		version["entries"] = entries
		// Listed rather than left to the client: a folder nobody has put a file in
		// yet exists only as a row, and the files alone would not mention it.
		version["folders"] = foldersOfVersion(server.DB, coerce.Int(version["id"]))
	}
	httpx.Success(responseWriter, versions)
}

// FilesStore uploads a new file version; a ZIP is extracted, everything goes
// into the blob store. The version number must be a number not already in the
// design. Only the owner may upload.
func (server *Server) FilesStore(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "designId")
	if !ok {
		return
	}
	if _, ok := server.requireOwnedDesign(responseWriter, designID, currentUserID); !ok {
		return
	}
	if !server.requireStorage(responseWriter, currentUserID) {
		return
	}
	limitRequestBody(responseWriter, request, maxModelUpload)
	if failure := request.ParseMultipartForm(64 << 20); failure != nil {
		uploadError(responseWriter, failure, "error.file_required")
		return
	}
	headers := request.MultipartForm.File["file"]
	if len(headers) == 0 {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.file_required")
		return
	}
	version := strings.TrimSpace(request.FormValue("version"))
	if !numericVersion(version) {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.version_invalid")
		return
	}
	_, versionExists, failure := dbutil.QueryMap(server.DB, "SELECT id FROM design_files WHERE design_id = ? AND version = ? LIMIT 1", designID, version)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if versionExists {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.version_exists")
		return
	}
	notes := strings.TrimSpace(request.FormValue("notes"))

	user := server.userLayout(request)
	stored, total, failure := server.storeUploads(headers, user)
	committed := false
	defer func() {
		if !committed {
			discardStored(stored)
		}
	}()
	if failure != nil {
		storeError(responseWriter, failure)
		return
	}

	versionDir := user.Version(designID, version)
	var notesValue any
	if notes != "" {
		notesValue = notes
	}

	// One unit: an abort in between left the design either with no current version
	// at all or with a current version that has no entries, and in both cases the
	// upload is lost behind an empty file list.
	transaction, failure := server.DB.Begin()
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
		return
	}
	defer transaction.Rollback()

	if _, failure := transaction.Exec("UPDATE design_files SET is_current = 0 WHERE design_id = ?", designID); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
		return
	}
	insertResult, failure := transaction.Exec(
		`INSERT INTO design_files (design_id, version, filename, path, size_bytes, file_count, is_current, notes)
		 VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
		designID, version, headers[0].Filename, user.Rel(versionDir), total, len(stored), notesValue)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
		return
	}
	versionID, _ := insertResult.LastInsertId()

	warnings, failure := server.insertEntries(transaction, int(versionID), designID, currentUserID, versionDir, stored)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
		return
	}
	if _, failure := transaction.Exec("UPDATE designs SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", designID); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
		return
	}
	saved, found, failure := dbutil.QueryMap(transaction, "SELECT * FROM design_files WHERE id = ? LIMIT 1", versionID)
	if failure != nil || !found {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
		return
	}
	if failure := transaction.Commit(); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
		return
	}
	committed = true

	saved["duplicate_warnings"] = warnings
	httpx.SuccessStatus(responseWriter, http.StatusCreated, saved, "File uploaded")
}

// FilesAddEntries adds further files into an existing version without creating
// a new one.
func (server *Server) FilesAddEntries(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "designId")
	if !ok {
		return
	}
	fileID, ok := pathInt(request, "fileId")
	if !ok {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	if _, ok := server.requireOwnedDesign(responseWriter, designID, currentUserID); !ok {
		return
	}
	versionRow, ok := server.fetchRow(responseWriter, "SELECT id, COALESCE(version, '1.0') AS version FROM design_files WHERE id = ? AND design_id = ? LIMIT 1", fileID, designID)
	if !ok {
		return
	}
	if !server.requireStorage(responseWriter, currentUserID) {
		return
	}
	limitRequestBody(responseWriter, request, maxModelUpload)
	if failure := request.ParseMultipartForm(64 << 20); failure != nil {
		uploadError(responseWriter, failure, "error.file_required")
		return
	}
	headers := request.MultipartForm.File["file"]
	if len(headers) == 0 {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.file_required")
		return
	}
	// Where the files should land. Empty means the version's own root, which is
	// what every upload did before folders existed.
	folder, validFolder := server.folderPath(fileID, request.FormValue("folder"))
	if !validFolder {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.folder_name_invalid")
		return
	}

	// Case-insensitive, and over the whole path: the same name in two folders is
	// two files, in one folder it is a collision - on disk as in the ZIP export.
	existing, _ := dbutil.QueryMaps(server.DB, "SELECT filename, COALESCE(relative_path, '') AS relative_path FROM design_file_entries WHERE design_file_id = ?", fileID)
	existingPaths := make(map[string]bool, len(existing))
	for _, entry := range existing {
		path := coerce.StringOr(entry["relative_path"], "")
		if path == "" {
			path = coerce.StringOr(entry["filename"], "")
		}
		existingPaths[strings.ToLower(path)] = true
	}

	stored, total, failure := server.storeUploads(headers, server.userLayout(request))
	committed := false
	defer func() {
		if !committed {
			discardStored(stored)
		}
	}()
	if failure != nil {
		storeError(responseWriter, failure)
		return
	}
	// A collision with a file already in the version leaves the version unchanged.
	for index, storedItem := range stored {
		target := storedItem.relativePath
		if target == "" {
			target = storedItem.filename
		}
		if folder != "" {
			target = folder + "/" + target
		}
		if existingPaths[strings.ToLower(target)] {
			httpx.Error(responseWriter, http.StatusConflict, "error.filename_exists")
			return
		}
		existingPaths[strings.ToLower(target)] = true
		stored[index].relativePath = target
	}
	// Entries and their version's counters must land together, or the version
	// reports a wrong file count and size forever - nothing recomputes it.
	transaction, failure := server.DB.Begin()
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
		return
	}
	defer transaction.Rollback()

	warnings, failure := server.insertEntries(transaction, fileID, designID, currentUserID, server.userLayout(request).Version(designID, coerce.StringOr(versionRow["version"], "1.0")), stored)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
		return
	}
	writeFailed := false
	for _, statement := range []struct {
		query string
		args  []any
	}{
		{"UPDATE design_files SET size_bytes = size_bytes + ?, file_count = file_count + ? WHERE id = ?", []any{total, len(stored), fileID}},
		{"UPDATE designs SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", []any{designID}},
	} {
		if _, failure := transaction.Exec(statement.query, statement.args...); failure != nil {
			logx.Errorf("[api] add entries: %v", failure)
			writeFailed = true
		}
	}
	saved, found, failure := dbutil.QueryMap(transaction, "SELECT * FROM design_files WHERE id = ? LIMIT 1", fileID)
	entries, entriesFailure := dbutil.QueryMaps(transaction, "SELECT * FROM design_file_entries WHERE design_file_id = ? ORDER BY sort_order ASC, relative_path ASC, filename ASC", fileID)
	if writeFailed || failure != nil || !found || entriesFailure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
		return
	}
	if failure := transaction.Commit(); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
		return
	}
	committed = true
	decodeEntryMeta(entries)
	saved["entries"] = entries
	saved["duplicate_warnings"] = warnings
	httpx.SuccessStatus(responseWriter, http.StatusCreated, saved, "Files added")
}

// storeUploads places the uploaded files in the blob store, unpacking a ZIP.
// All of them or an error: a file left out would go unnoticed. Files of one name
// are numbered. What was stored is returned with an error too, for discardStored.
func (server *Server) storeUploads(headers []*multipart.FileHeader, user storage.UserLayout) ([]storedFile, int64, error) {
	var stored []storedFile
	var total int64
	taken := map[string]bool{}
	budget := platforms.NewArchiveBudget()
	for _, fileHeader := range headers {
		file, failure := fileHeader.Open()
		if failure != nil {
			return stored, 0, failure
		}
		store := func() ([]storedFile, error) { return server.storeUpload(file, fileHeader.Filename, user, taken) }
		if strings.EqualFold(filepath.Ext(fileHeader.Filename), ".zip") {
			store = func() ([]storedFile, error) { return server.unpackUpload(file, fileHeader, user, taken, budget) }
		}
		items, failure := store()
		file.Close()
		stored = append(stored, items...)
		if failure != nil {
			return stored, 0, failure
		}
		for _, item := range items {
			total += item.size
		}
	}
	return stored, total, nil
}

// discardStored drops the content of an upload that came to nothing: no version
// lists it, so it would take up space nobody sees. Content that was there before
// stays.
func discardStored(stored []storedFile) {
	for _, item := range stored {
		blobPath := ""
		if item.isNew {
			blobPath = item.blobPath
		}
		_ = blobstore.Unlink(blobPath, item.published)
	}
}

// storeError answers for storeUploads.
func storeError(responseWriter http.ResponseWriter, failure error) {
	if errors.Is(failure, platforms.ErrArchiveTooLarge) {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, failure.Error())
		return
	}
	logx.Errorf("[api] storing an upload failed: %v", failure)
	httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
}

// insertEntries writes the file entries of a version and collects duplicate
// warnings (same hash in another design of the same user).
//
// It takes a querier rather than server.DB: the callers run inside a
// transaction, and with SetMaxOpenConns(1) a second connection deadlocks. A
// failed insert is returned so the caller can roll the version back.
func (server *Server) insertEntries(querier dbutil.Querier, versionID, designID, currentUserID int, versionDir string, stored []storedFile) ([]map[string]any, error) {
	warnings := []map[string]any{}
	for index, storedItem := range stored {
		// The blob carries the content, the version directory the structure: published
		// as a hard link, so the version stays a directory of real files.
		published := filepath.Join(versionDir, sanitizeUploadPath(storedItem.relativePath, storedItem.filename))
		// Noted before the attempt, and only where nothing was: a file the version
		// already has is not this upload's to take back.
		if !fileExists(published) {
			stored[index].published = published
		}
		if failure := blobstore.Link(storedItem.blobPath, published); failure != nil {
			return nil, failure
		}
		var metaValue any
		if storedItem.gcodeMeta != "" {
			metaValue = storedItem.gcodeMeta
		}
		// At the end of whatever arrangement the version already has: a file added
		// now has no business jumping ahead of the order somebody made by hand.
		var nextOrder int
		_ = querier.QueryRow("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM design_file_entries WHERE design_file_id = ?",
			versionID).Scan(&nextOrder)
		if _, failure := querier.Exec(
			`INSERT INTO design_file_entries (design_file_id, filename, path, size_bytes, file_hash, relative_path, blob_hash, gcode_meta, sort_order)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			versionID, storedItem.filename, server.layout().Rel(published), storedItem.size, storedItem.fileHash, storedItem.relativePath, storedItem.blobHash, metaValue, nextOrder); failure != nil {
			return nil, failure
		}
		if storedItem.fileHash != "" {
			duplicateDesigns, _ := dbutil.QueryMaps(querier, `
				SELECT d.name, d.id FROM design_file_entries dfe
				JOIN design_files df ON df.id = dfe.design_file_id
				JOIN designs d ON d.id = df.design_id
				WHERE dfe.file_hash = ? AND df.design_id != ? AND d.user_id = ? LIMIT 3`, storedItem.fileHash, designID, currentUserID)
			for _, duplicate := range duplicateDesigns {
				warnings = append(warnings, map[string]any{"filename": storedItem.filename, "design_id": duplicate["id"], "design_name": duplicate["name"]})
			}
		}
	}
	return warnings, nil
}

// unpackUpload stores the files of an uploaded ZIP. One that cannot be read
// completely is stored as the ZIP it is; one over the bounds is refused, so
// nobody believes everything had arrived.
func (server *Server) unpackUpload(file multipart.File, fileHeader *multipart.FileHeader, user storage.UserLayout, taken map[string]bool, budget *platforms.ArchiveBudget) ([]storedFile, error) {
	reader, failure := zip.NewReader(file, fileHeader.Size)
	if failure != nil {
		return server.storeUpload(file, fileHeader.Filename, user, taken)
	}
	if failure := storage.MkdirAll(user.Temp()); failure != nil {
		return nil, failure
	}
	directory, failure := os.MkdirTemp(user.Temp(), "upload_")
	if failure != nil {
		return nil, failure
	}
	defer os.RemoveAll(directory)

	unpacked, failure := platforms.UnpackVersion(reader, directory, taken, budget)
	if errors.Is(failure, platforms.ErrArchiveTooLarge) {
		return nil, failure
	}
	if failure != nil || len(unpacked) == 0 {
		logx.Warnf("[api] uploaded archive is kept as it is: %v", failure)
		if _, failure := file.Seek(0, io.SeekStart); failure != nil {
			return nil, failure
		}
		return server.storeUpload(file, fileHeader.Filename, user, taken)
	}
	var stored []storedFile
	for _, entry := range unpacked {
		source, failure := os.Open(entry.TempPath)
		if failure != nil {
			return stored, failure
		}
		item, failure := storeAs(source, entry.Name, user)
		source.Close()
		if failure != nil {
			return stored, failure
		}
		stored = append(stored, item)
	}
	return stored, nil
}

func (server *Server) storeUpload(file io.Reader, name string, user storage.UserLayout, taken map[string]bool) ([]storedFile, error) {
	name = platforms.UniqueName(name, taken)
	taken[strings.ToLower(name)] = true
	item, failure := storeAs(file, name, user)
	if failure != nil {
		return nil, failure
	}
	return []storedFile{item}, nil
}

// storeAs puts content into the blob store under a path relative to the version.
func storeAs(content io.Reader, relativePath string, user storage.UserLayout) (storedFile, error) {
	info, failure := blobstore.StoreReader(user, content)
	if failure != nil {
		return storedFile{}, failure
	}
	filename := path.Base(relativePath)
	return storedFile{
		filename: filename, relativePath: relativePath,
		blobPath: info.Path, blobHash: info.Hash, size: info.SizeBytes, isNew: info.IsNew,
		fileHash:  platforms.ContentHash(info.Path, info.Hash),
		gcodeMeta: printmeta.ExtractFileJSON(filename, info.Path),
	}, nil
}

// FilesDestroy deletes a version, keeping the blobs, and promotes the newest
// remaining version to current if needed.
func (server *Server) FilesDestroy(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "designId")
	if !ok {
		return
	}
	fileID, ok := pathInt(request, "fileId")
	if !ok {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	if _, ok := server.requireOwnedDesign(responseWriter, designID, currentUserID); !ok {
		return
	}
	fileVersion, ok := server.requireFileVersion(responseWriter, fileID, designID)
	if !ok {
		return
	}
	released := entriesToRelease(server.DB, "dfe.design_file_id = ?", fileID)

	// One unit: in between, the design has no current version and nothing would
	// ever set one again.
	transaction, failure := server.DB.Begin()
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	defer transaction.Rollback()

	if _, failure := transaction.Exec("DELETE FROM design_files WHERE id = ?", fileID); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if !server.promoteNewestVersion(transaction, designID, fileVersion.IsCurrent) {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if failure := transaction.Commit(); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}

	// Only after the commit - a directory removed first would be gone even if the
	// delete failed.
	if versionDir := fileVersion.absPath(server.layout()); versionDir != "" {
		if fileInfo, failure := os.Stat(versionDir); failure == nil && fileInfo.IsDir() {
			_ = os.RemoveAll(versionDir)
		}
	}
	releaseEntries(server.userLayout(request), released)
	httpx.SuccessMessage(responseWriter, nil, "Deleted")
}

// FilesDeleteEntry deletes a single file from a version, removing the version
// entirely once it is empty and promoting a successor if needed. The published
// file goes with the row, and the blob once no other version links the content.
func (server *Server) FilesDeleteEntry(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "designId")
	if !ok {
		return
	}
	fileID, ok := pathInt(request, "fileId")
	entryID, ok2 := pathInt(request, "entryId")
	if !ok || !ok2 {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	if _, ok := server.requireOwnedDesign(responseWriter, designID, currentUserID); !ok {
		return
	}
	if _, ok := server.requireEntry(responseWriter, entryID, fileID, designID); !ok {
		return
	}
	released := entriesToRelease(server.DB, "dfe.id = ?", entryID)

	// Without a transaction a failure in the middle leaves the version with counters
	// that no longer match its entries.
	transaction, failure := server.DB.Begin()
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	defer transaction.Rollback()

	if _, failure := transaction.Exec("DELETE FROM design_file_entries WHERE id = ?", entryID); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	// The error must be checked: read as "no entries left" a transient busy timeout
	// would drop the whole version, and its entries with it.
	aggregate, found, failure := dbutil.QueryMap(transaction, "SELECT COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS total FROM design_file_entries WHERE design_file_id = ?", fileID)
	if failure != nil || !found {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	writeFailed := false
	if coerce.Int(aggregate["cnt"]) == 0 {
		fileVersion, versionFound, versionFailure := loadFileVersionByID(transaction, fileID)
		if versionFailure != nil {
			httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
			return
		}
		if _, failure := transaction.Exec("DELETE FROM design_files WHERE id = ?", fileID); failure != nil {
			writeFailed = true
		}
		if !server.promoteNewestVersion(transaction, designID, versionFound && fileVersion.IsCurrent) {
			writeFailed = true
		}
	} else if _, failure := transaction.Exec("UPDATE design_files SET file_count = ?, size_bytes = ? WHERE id = ?", coerce.Int(aggregate["cnt"]), coerce.Int(aggregate["total"]), fileID); failure != nil {
		writeFailed = true
	}
	if _, failure := transaction.Exec("UPDATE designs SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", designID); failure != nil {
		writeFailed = true
	}
	if writeFailed {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if failure := transaction.Commit(); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	releaseEntries(server.userLayout(request), released)
	httpx.SuccessMessage(responseWriter, nil, "Deleted")
}

// releasedEntry is a file a delete is about to drop: where it is published and
// which content it holds.
type releasedEntry struct {
	storedPath string
	blobHash   string
}

// entriesToRelease has to run before the rows go: afterwards nothing connects
// the design to its content and the blobs would stay forever.
func entriesToRelease(querier dbutil.Querier, condition string, args ...any) []releasedEntry {
	rows, failure := querier.Query(`SELECT COALESCE(dfe.path, ''), COALESCE(NULLIF(dfe.blob_hash, ''), dfe.file_hash, '')
		FROM design_file_entries dfe
		JOIN design_files df ON df.id = dfe.design_file_id
		WHERE `+condition, args...)
	if failure != nil {
		return nil
	}
	defer rows.Close()
	var entries []releasedEntry
	for rows.Next() {
		var entry releasedEntry
		if rows.Scan(&entry.storedPath, &entry.blobHash) == nil {
			entries = append(entries, entry)
		}
	}
	return entries
}

// releaseEntries removes the published files and, with the last of them, the
// blob behind the content. Called after the commit: an orphan blob only costs
// disk, while content another version still links must not go. The link count
// decides, so a file shared with a second version survives.
func releaseEntries(user storage.UserLayout, entries []releasedEntry) {
	for _, entry := range entries {
		blobPath := ""
		if entry.blobHash != "" {
			blobPath = user.Blob(entry.blobHash)
		}
		if failure := blobstore.Unlink(blobPath, user.Abs(entry.storedPath)); failure != nil {
			logx.Errorf("[api] release %s: %v", entry.storedPath, failure)
		}
	}
}

// promoteNewestVersion makes the newest remaining version current, and is a
// no-op unless the one just deleted was current. ok=false means a statement
// failed and the caller must roll back.
func (server *Server) promoteNewestVersion(querier dbutil.Querier, designID int, wasCurrent bool) bool {
	if !wasCurrent {
		return true
	}
	newest, found, failure := dbutil.QueryMap(querier, "SELECT id FROM design_files WHERE design_id = ? ORDER BY created_at DESC LIMIT 1", designID)
	if failure != nil {
		return false
	}
	if !found {
		return true // that was the last version - nothing left to promote
	}
	if _, failure := querier.Exec("UPDATE design_files SET is_current = 1 WHERE id = ?", coerce.Int(newest["id"])); failure != nil {
		return false
	}
	return true
}

// FilesDownload returns a version as a ZIP, or a single file directly.
func (server *Server) FilesDownload(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "designId")
	if !ok {
		return
	}
	fileID, ok := pathInt(request, "fileId")
	if !ok {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	if _, ok := server.requireDesignAccess(responseWriter, designID, currentUserID); !ok {
		return
	}
	fileVersion, ok3 := server.requireFileVersion(responseWriter, fileID, designID)
	if !ok3 {
		return
	}
	entries, failure := versionEntries(server.DB, fileID)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	layout := server.layout()
	if len(entries) == 1 {
		if single := entries[0].absPath(layout); fileExists(single) {
			serveAttachment(responseWriter, single, entryFilename(entries[0]))
			return
		}
	}
	version := fileVersion.Version
	if version == "" {
		version = "1"
	}
	streamVersion(responseWriter, layout, entries, version)
}

// streamVersion sends the files of a version as a ZIP, all of them or none: one
// left out would go unnoticed.
func streamVersion(responseWriter http.ResponseWriter, layout storage.Layout, entries []fileEntryRow, version string) {
	if missing := missingFiles(layout, entries); len(missing) > 0 {
		refuseIncomplete(responseWriter, missing)
		return
	}
	responseWriter.Header().Set("Content-Type", "application/zip")
	responseWriter.Header().Set("Content-Disposition", `attachment; filename="design_v`+version+`.zip"`)
	archive := zip.NewWriter(responseWriter)
	var failure error
	for _, entry := range entries {
		// relative_path keeps the downloader's directory structure: the bare filename
		// would collapse parts/left/body.stl and parts/right/body.stl into one name,
		// and most unpackers silently keep only one of them.
		if failure = addToArchive(archive, packageFile{path: entry.absPath(layout), name: zipEntryName(entry), method: zip.Deflate}); failure != nil {
			break
		}
	}
	finishArchive(archive, failure)
}

// finishArchive completes a ZIP that is on its way, or breaks it off. The headers
// are out by then: only a broken connection tells the browser that this is not
// the whole file.
func finishArchive(archive *zip.Writer, failure error) {
	if failure == nil {
		failure = archive.Close()
	}
	if failure != nil {
		logx.Warnf("[api] a ZIP download was cut off: %v", failure)
		panic(http.ErrAbortHandler)
	}
}

// missingFiles names the entries whose file is not on the disk or not readable.
func missingFiles(layout storage.Layout, entries []fileEntryRow) []string {
	var missing []string
	for _, entry := range entries {
		file, failure := os.Open(entry.absPath(layout))
		if failure != nil {
			missing = append(missing, zipEntryName(entry))
			continue
		}
		file.Close()
	}
	return missing
}

func refuseIncomplete(responseWriter http.ResponseWriter, missing []string) {
	logx.Errorf("[api] a download was refused, files are missing on the disk: %q", missing)
	httpx.Error(responseWriter, http.StatusConflict, "error.files_missing:These files are missing on the server: "+strings.Join(missing, ", "))
}

// entryFilename is never empty, so a download does not end up unnamed.
func entryFilename(entry fileEntryRow) string {
	if entry.Filename == "" {
		return "file"
	}
	return entry.Filename
}

// zipEntryName is the path an entry gets inside the exported ZIP: the stored
// relative_path, falling back to the bare filename. Leading slashes and ".."
// segments are dropped, since careless extractors write outside the target.
func zipEntryName(entry fileEntryRow) string {
	name := entry.RelativePath
	if name == "" {
		name = entry.Filename
	}
	var segments []string
	for _, segment := range strings.Split(filepath.ToSlash(name), "/") {
		if segment == "" || segment == "." || segment == ".." {
			continue
		}
		segments = append(segments, segment)
	}
	if len(segments) == 0 {
		return "file"
	}
	return strings.Join(segments, "/")
}

func (server *Server) FilesServeEntry(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "designId")
	if !ok {
		return
	}
	fileID, _ := pathInt(request, "fileId")
	entryID, ok := pathInt(request, "entryId")
	if !ok {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	if _, ok := server.requireDesignAccess(responseWriter, designID, currentUserID); !ok {
		return
	}
	entry, ok := server.requireEntry(responseWriter, entryID, fileID, designID)
	if !ok {
		return
	}
	entryPath := entry.absPath(server.layout())
	if !fileExists(entryPath) {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	serveInline(responseWriter, entryPath, entryFilename(entry))
}

func (server *Server) FilesServeStl(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "designId")
	if !ok {
		return
	}
	fileID, ok := pathInt(request, "fileId")
	if !ok {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	if _, ok := server.requireDesignAccess(responseWriter, designID, currentUserID); !ok {
		return
	}
	entry, ok := server.requireModelEntry(responseWriter, fileID, designID)
	if !ok {
		return
	}
	entryPath := entry.absPath(server.layout())
	if !fileExists(entryPath) {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	serveInline(responseWriter, entryPath, entryFilename(entry))
}

func (server *Server) FilesCreateToken(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "designId")
	if !ok {
		return
	}
	fileID, _ := pathInt(request, "fileId")
	entryID, ok := pathInt(request, "entryId")
	if !ok {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	if _, ok := server.requireDesignAccess(responseWriter, designID, currentUserID); !ok {
		return
	}
	if _, ok := server.requireEntry(responseWriter, entryID, fileID, designID); !ok {
		return
	}
	randomBytes := make([]byte, 32)
	_, _ = rand.Read(randomBytes)
	token := hex.EncodeToString(randomBytes)
	server.downloadTokens.Set(token, dlToken{designID: designID, fileVersionID: fileID, entryID: entryID}, downloadTokenTTL)
	httpx.JSON(responseWriter, http.StatusOK, map[string]string{"token": token})
}

func (server *Server) FilesServeByToken(responseWriter http.ResponseWriter, request *http.Request) {
	tokenData, ok := server.downloadTokens.Take(request.PathValue("token"))
	if !ok {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	entry, ok := server.requireEntry(responseWriter, tokenData.entryID, tokenData.fileVersionID, tokenData.designID)
	if !ok {
		return
	}
	entryPath := entry.absPath(server.layout())
	if !fileExists(entryPath) {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	serveAttachment(responseWriter, entryPath, entryFilename(entry))
}

func mimeForExt(filename string) string {
	switch strings.ToLower(filepath.Ext(filename)) {
	case ".stl":
		return "application/octet-stream"
	case ".obj":
		return "text/plain"
	case ".3mf":
		return "application/vnd.ms-package.3dmanufacturing-3dmodel+xml"
	default:
		return "application/octet-stream"
	}
}

func fileExists(path string) bool {
	if path == "" {
		return false
	}
	_, failure := os.Stat(path)
	return failure == nil
}

func serveInline(responseWriter http.ResponseWriter, path, filename string) {
	file, failure := os.Open(path)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	defer file.Close()
	responseWriter.Header().Set("Content-Type", mimeForExt(filename))
	if fileInfo, failure := file.Stat(); failure == nil {
		responseWriter.Header().Set("Content-Length", strconv.FormatInt(fileInfo.Size(), 10))
	}
	io.Copy(responseWriter, file)
}

func serveAttachment(responseWriter http.ResponseWriter, path, filename string) {
	file, failure := os.Open(path)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	defer file.Close()
	safe := strings.NewReplacer("\r", "", "\n", "", `"`, "'").Replace(filename)
	responseWriter.Header().Set("Content-Type", mimeForExt(filename))
	responseWriter.Header().Set("Content-Disposition", `attachment; filename="`+safe+`"`)
	if fileInfo, failure := file.Stat(); failure == nil {
		responseWriter.Header().Set("Content-Length", strconv.FormatInt(fileInfo.Size(), 10))
	}
	io.Copy(responseWriter, file)
}

// sanitizeUploadPath picks the path an uploaded entry gets inside the version
// directory: the ZIP-relative path when usable, the bare filename otherwise.
// Traversal segments are dropped.
func sanitizeUploadPath(relativePath, filename string) string {
	candidate := relativePath
	if candidate == "" {
		candidate = filename
	}
	var segments []string
	for _, segment := range strings.Split(filepath.ToSlash(candidate), "/") {
		if segment == "" || segment == "." || segment == ".." {
			continue
		}
		segments = append(segments, segment)
	}
	if len(segments) == 0 {
		return filename
	}
	return filepath.Join(segments...)
}
