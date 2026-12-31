package platforms

// Guides, parts lists and other uploads a platform keeps beside the print files.
//
// They live in the current version like every other file, in a folder of their
// own. What design_documents remembers about them keeps an update check from
// loading a manual of many megabytes again, and a manual that did change from
// starting a new print version.

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"meshdepot/internal/blobstore"
	"meshdepot/internal/logx"
	"meshdepot/internal/quota"
	"meshdepot/internal/storage"
)

// Document is one of these uploads.
type Document struct {
	Name string // with its folder
	URL  string

	etag     string
	tempPath string
	// predecessor is the address the document was known under before.
	predecessor string
}

// The designer decides what is listed, so it is bounded.
const (
	maxDocuments     = 40
	maxDocumentBytes = 2 << 30 // of one design, together
)

type knownDocument struct {
	url, name, etag, hash string
	// stored is false when the content was there already, uploaded by the owner or
	// offered at a second address. Such an entry is never replaced.
	stored bool
}

func knownDocuments(db *sql.DB, designID int) ([]knownDocument, error) {
	rows, failure := db.Query("SELECT url, name, etag, content_hash, stored FROM design_documents WHERE design_id = ?", designID)
	if failure != nil {
		return nil, failure
	}
	defer rows.Close()
	var known []knownDocument
	for rows.Next() {
		var document knownDocument
		if failure := rows.Scan(&document.url, &document.name, &document.etag, &document.hash, &document.stored); failure != nil {
			return nil, failure
		}
		known = append(known, document)
	}
	return known, rows.Err()
}

// FetchDocuments loads what is new or has changed since it was last stored; for
// a design that does not exist yet, designID 0, that is everything. A document
// whose address and ETag are the same stays away even if its owner deleted it.
// failed are those that could not be loaded.
func FetchDocuments(ctx context.Context, db *sql.DB, owner Owner, designID int, listed []Document,
	progress func(step, label string, current, total int)) (fetched, failed []Document) {
	if len(listed) == 0 {
		return nil, nil
	}
	known, failure := knownDocuments(db, designID)
	if failure != nil {
		logx.Errorf("[documents] design %d: %v", designID, failure)
		return nil, nil
	}
	directory, failure := makeTempDir(ctx, owner.Layout)
	if failure != nil {
		logx.Errorf("[documents] design %d: %v", designID, failure)
		return nil, listed
	}
	room := documentRoom(db, owner.ID, designID)
	if len(listed) > maxDocuments {
		logx.Warnf("[documents] design %d: only %d of %d documents are loaded", designID, maxDocuments, len(listed))
		listed = listed[:maxDocuments]
	}
	for index, document := range listed {
		if progress != nil {
			progress("downloading_files", "", index+1, len(listed))
		}
		document.etag = documentETag(ctx, document.URL)
		if slices.ContainsFunc(known, func(stored knownDocument) bool {
			// No ETag is no answer, and not a change.
			return stored.url == document.URL && (document.etag == "" || stored.etag == document.etag)
		}) {
			continue
		}
		document.predecessor = predecessorOf(document, known, listed)
		document.tempPath = filepath.Join(directory, fmt.Sprintf("document-%d", index))
		// Guarded: the address comes from the design data, not from this server.
		written, status := streamDownloadWith(ctx, guardedDownloadClient(), document.URL, document.tempPath, nil, &room)
		if status >= 400 || written == 0 {
			logx.Warnf("[documents] design %d: %q could not be loaded or is too large (HTTP %d)", designID, document.Name, status)
			failed = append(failed, document)
			continue
		}
		fetched = append(fetched, document)
	}
	return fetched, failed
}

// documentRoom is what more documents of one design may take up.
func documentRoom(db *sql.DB, userID, designID int) int64 {
	var held int64
	if failure := db.QueryRow(`SELECT COALESCE(SUM(e.size_bytes), 0) FROM design_file_entries e
		JOIN design_files f ON f.id = e.design_file_id
		WHERE f.design_id = ? AND f.is_current = 1 AND EXISTS (SELECT 1 FROM design_documents d
			WHERE d.design_id = f.design_id AND d.stored = 1 AND d.content_hash = e.file_hash)`, designID).Scan(&held); failure != nil {
		logx.Warnf("[documents] design %d: what it holds could not be read: %v", designID, failure)
		return 0
	}
	room := max(0, maxDocumentBytes-held)
	usage := quota.Of(db, userID)
	switch {
	case usage.Unknown:
		return 0
	case usage.Unlimited():
		return room
	}
	return max(0, min(room, usage.LimitBytes-usage.UsedBytes))
}

// predecessorOf finds what a document was known as: the same address, or one of
// the same name that is not listed any more. Two that are both listed may share
// a name.
func predecessorOf(document Document, known []knownDocument, listed []Document) string {
	for _, stored := range known {
		if stored.url == document.URL {
			return stored.url
		}
	}
	for _, stored := range known {
		if stored.name == document.Name && !slices.ContainsFunc(listed, func(other Document) bool { return other.URL == stored.url }) {
			return stored.url
		}
	}
	return ""
}

func documentETag(ctx context.Context, address string) string {
	request, failure := newOutboundRequest(ctx, http.MethodHead, address, "", nil)
	if failure != nil {
		return ""
	}
	response, failure := guardedDownloadClient().Do(request)
	if failure != nil {
		return ""
	}
	defer response.Body.Close()
	if response.StatusCode >= 400 {
		return ""
	}
	return strings.TrimPrefix(response.Header.Get("ETag"), "W/")
}

// SaveDocuments puts fetched documents into the current version. One that
// changed takes the place of its predecessor.
func SaveDocuments(db *sql.DB, owner Owner, designID int, fetched []Document) error {
	for _, document := range fetched {
		if failure := saveDocument(db, owner, designID, document); failure != nil {
			return fmt.Errorf("%s: %w", document.Name, failure)
		}
	}
	return nil
}

func saveDocument(db *sql.DB, owner Owner, designID int, document Document) error {
	// Before the transaction: db has a single connection.
	known, failure := knownDocuments(db, designID)
	if failure != nil {
		return failure
	}
	blob, failure := storeBlob(owner.Layout, document.tempPath)
	if failure != nil {
		return failure
	}
	hash := ContentHash(document.tempPath, blob.Hash)
	_ = os.Remove(document.tempPath)
	published := false
	defer func() {
		// Content no entry lists would take up space nobody sees.
		if blob.IsNew && !published {
			_ = blobstore.Unlink(blob.Path, "")
		}
	}()

	transaction, failure := db.Begin()
	if failure != nil {
		return failure
	}
	defer transaction.Rollback()

	var versionID int
	var version string
	if failure := transaction.QueryRow(
		"SELECT id, COALESCE(version, '1.0') FROM design_files WHERE design_id = ? ORDER BY is_current DESC, id DESC LIMIT 1",
		designID).Scan(&versionID, &version); failure != nil {
		return failure
	}
	type entry struct {
		id                                   int
		filename, path, relative, hash, blob string
	}
	rows, failure := transaction.Query(`SELECT id, filename, path, COALESCE(relative_path, filename), COALESCE(file_hash, ''), COALESCE(blob_hash, '')
		FROM design_file_entries WHERE design_file_id = ?`, versionID)
	if failure != nil {
		return failure
	}
	var entries []entry
	taken := map[string]bool{}
	for rows.Next() {
		var item entry
		if failure := rows.Scan(&item.id, &item.filename, &item.path, &item.relative, &item.hash, &item.blob); failure != nil {
			rows.Close()
			return failure
		}
		entries = append(entries, item)
		taken[strings.ToLower(item.relative)] = true
	}
	rows.Close()
	if failure := rows.Err(); failure != nil {
		return failure
	}

	present := slices.ContainsFunc(entries, func(item entry) bool { return item.hash == hash })
	replaced := -1
	if old := slices.IndexFunc(known, func(stored knownDocument) bool { return stored.url == document.predecessor }); old >= 0 && known[old].stored {
		// Only when it is certain which entry that is, and nothing else needs it.
		holding := 0
		for index, item := range entries {
			if item.hash == known[old].hash {
				replaced = index
				holding++
			}
		}
		if holding != 1 || slices.ContainsFunc(known, func(stored knownDocument) bool {
			return stored.url != document.predecessor && stored.hash == known[old].hash
		}) {
			replaced = -1
		}
	}
	releasedBlob := ""
	switch {
	case present:
		// Uploaded by hand, or offered at a second address.
	case replaced >= 0:
		old := entries[replaced]
		if failure := blobstore.Link(blob.Path, owner.Layout.Abs(old.path)); failure != nil {
			return failure
		}
		if old.blob != "" {
			releasedBlob = owner.Layout.Blob(old.blob)
		}
		if _, failure := transaction.Exec("UPDATE design_file_entries SET size_bytes = ?, file_hash = ?, blob_hash = ? WHERE id = ?",
			blob.SizeBytes, hash, blob.Hash, old.id); failure != nil {
			return failure
		}
	default:
		versionDir := owner.Layout.Version(designID, version)
		for published := range publishedNames(versionDir) {
			taken[published] = true
		}
		relative := UniqueName(sanitizeRel(document.Name), taken)
		destination := filepath.Join(versionDir, relative)
		if relative == "" || !withinBase(versionDir, destination) {
			return fmt.Errorf("unusable name")
		}
		if failure := blobstore.Link(blob.Path, destination); failure != nil {
			return failure
		}
		if _, failure := transaction.Exec(
			`INSERT INTO design_file_entries (design_file_id, filename, path, size_bytes, file_hash, relative_path, blob_hash)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			versionID, filepath.Base(destination), owner.Layout.Rel(destination), blob.SizeBytes, hash, relative, blob.Hash); failure != nil {
			_ = blobstore.Unlink("", destination)
			return failure
		}
	}

	if !present {
		if _, failure := transaction.Exec(`UPDATE design_files SET
			size_bytes = (SELECT COALESCE(SUM(size_bytes), 0) FROM design_file_entries WHERE design_file_id = design_files.id),
			file_count = (SELECT COUNT(*) FROM design_file_entries WHERE design_file_id = design_files.id)
			WHERE id = ?`, versionID); failure != nil {
			return failure
		}
		if _, failure := transaction.Exec("UPDATE designs SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", designID); failure != nil {
			return failure
		}
	}
	if _, failure := transaction.Exec("DELETE FROM design_documents WHERE design_id = ? AND url = ?", designID, document.predecessor); failure != nil {
		return failure
	}
	if _, failure := transaction.Exec("INSERT OR REPLACE INTO design_documents (design_id, url, name, etag, content_hash, stored) VALUES (?, ?, ?, ?, ?, ?)",
		designID, document.URL, document.Name, document.etag, hash, !present); failure != nil {
		return failure
	}
	if failure := transaction.Commit(); failure != nil {
		return failure
	}
	published = !present
	if releasedBlob != "" {
		_ = blobstore.Unlink(releasedBlob, "")
	}
	return nil
}

func storeBlob(user storage.UserLayout, path string) (blobstore.Info, error) {
	source, failure := os.Open(path)
	if failure != nil {
		return blobstore.Info{}, failure
	}
	defer source.Close()
	return blobstore.StoreReader(user, source)
}

// documentsToKeep returns the entries of the current version that hold one of the
// listed documents, as file names a new version takes over.
func documentsToKeep(db *sql.DB, designID int, listed []Document) ([]string, error) {
	if len(listed) == 0 {
		return nil, nil
	}
	known, failure := knownDocuments(db, designID)
	if failure != nil {
		return nil, failure
	}
	var kept []string
	for _, stored := range known {
		if !slices.ContainsFunc(listed, func(document Document) bool {
			return document.URL == stored.url || document.Name == stored.name
		}) {
			continue
		}
		rows, failure := db.Query(`SELECT COALESCE(dfe.relative_path, dfe.filename) FROM design_file_entries dfe
			JOIN design_files df ON df.id = dfe.design_file_id
			WHERE df.design_id = ? AND df.is_current = 1 AND dfe.file_hash = ?`, designID, stored.hash)
		if failure != nil {
			return nil, failure
		}
		for rows.Next() {
			var name string
			if failure := rows.Scan(&name); failure != nil {
				rows.Close()
				return nil, failure
			}
			kept = append(kept, name)
		}
		rows.Close()
		if failure := rows.Err(); failure != nil {
			return nil, failure
		}
	}
	return kept, nil
}
