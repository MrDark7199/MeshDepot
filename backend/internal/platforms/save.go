package platforms

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"html"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"meshdepot/internal/blobstore"
	"meshdepot/internal/dbutil"
	"meshdepot/internal/logx"
	"meshdepot/internal/printmeta"
	"meshdepot/internal/publicid"
	"meshdepot/internal/storage"
)

// unsafeChars is what a stored name does not keep. Letters of every script stay:
// a folder called "Füße" is not to come out as "F__e".
var unsafeChars = regexp.MustCompile(`[^\p{L}\p{M}\p{N}_\-./() ]`)

// asciiOnly is the rule names were stored under before.
var asciiOnly = regexp.MustCompile(`[^\w\-./() ]`)

// nullIfEmpty stores an empty string as SQL NULL, so a file without print
// settings is distinguishable from one whose settings are empty.
func nullIfEmpty(value string) any {
	if value == "" {
		return nil
	}
	return value
}

// storedEntry is a file of a version. path is empty until it is published.
type storedEntry struct {
	filename, path, relativePath string
	// blobHash addresses the stored bytes; contentHash identifies what the file
	// holds and is what a later sync compares against. They differ for an archive
	// that gets rebuilt on every download - see ContentHash.
	blobPath, blobHash, contentHash string
	printMeta                       string
	size                            int64
	isNew                           bool // the blob was not there before
}

// errStoreFailed is all a member gets to read; what went wrong is in the log.
var errStoreFailed = errors.New("error.store_failed")

// publishedNames lists what a version directory already holds, in the form
// UniqueName asks for.
func publishedNames(versionDir string) map[string]bool {
	taken := map[string]bool{}
	_ = filepath.WalkDir(versionDir, func(path string, item fs.DirEntry, failure error) error {
		if failure == nil && !item.IsDir() {
			if relative, failure := filepath.Rel(versionDir, path); failure == nil {
				taken[strings.ToLower(filepath.ToSlash(relative))] = true
			}
		}
		return nil
	})
	return taken
}

// storeFiles moves downloaded files into the blob store and describes them. One
// that cannot be stored fails them all: a version with a file left out would look
// complete. Nothing is kept in that case.
//
// It takes as long as the files are large, so never while a transaction is open:
// that holds the only connection, and the whole server would wait.
func storeFiles(owner Owner, files []DownloadedFile, taken map[string]bool, stored func(index int, entry storedEntry)) ([]storedEntry, error) {
	var entries []storedEntry
	for index, file := range files {
		entry, failure := storeFile(owner.Layout, file, taken)
		if failure != nil {
			logx.Errorf("[library] %q could not be stored: %v", file.Name, failure)
			releaseNew(entries)
			return nil, errStoreFailed
		}
		if entry.blobHash == "" {
			continue
		}
		entries = append(entries, entry)
		if stored != nil {
			stored(index, entry)
		}
	}
	return entries, nil
}

// storeFile returns an entry without a hash for a file that is empty or has no
// usable name.
func storeFile(user storage.UserLayout, file DownloadedFile, taken map[string]bool) (storedEntry, error) {
	info, failure := os.Stat(file.TempPath)
	if failure != nil {
		return storedEntry{}, failure
	}
	relativePath := sanitizeRel(file.Name)
	if info.Size() == 0 || relativePath == "" {
		return storedEntry{}, nil
	}
	blob, failure := storeBlob(user, file.TempPath)
	if failure != nil {
		return storedEntry{}, failure
	}
	_ = os.Remove(file.TempPath)
	relativePath = UniqueName(relativePath, taken)
	taken[strings.ToLower(relativePath)] = true
	return storedEntry{
		filename: filepath.Base(relativePath), relativePath: relativePath,
		blobPath: blob.Path, blobHash: blob.Hash, isNew: blob.IsNew, size: blob.SizeBytes,
		// Every version has to record the same kind of hash the sync compares against,
		// or the next update check publishes a version holding nothing new.
		contentHash: ContentHash(blob.Path, blob.Hash),
	}, nil
}

// readPrintMeta fills in the print settings. Like storeFiles not while a
// transaction is open.
func readPrintMeta(entries []storedEntry) {
	for index := range entries {
		entries[index].printMeta = printmeta.ExtractFileJSON(entries[index].filename, entries[index].blobPath)
	}
}

// releaseNew takes back the blobs storeFiles added, for a version that was not
// saved. One that is published somewhere stays.
func releaseNew(entries []storedEntry) {
	for _, entry := range entries {
		if entry.isNew {
			_ = blobstore.Unlink(entry.blobPath, "")
		}
	}
}

// publishEntries links the entries into the version directory and adds up their
// size. path is set for each one that is there, also when a later one fails.
func publishEntries(versionDir string, entries []storedEntry) (int64, error) {
	var totalBytes int64
	for index := range entries {
		destination := filepath.Join(versionDir, entries[index].relativePath)
		if !withinBase(versionDir, destination) {
			return 0, fmt.Errorf("%q leaves the version directory", entries[index].relativePath)
		}
		if failure := blobstore.Link(entries[index].blobPath, destination); failure != nil {
			logx.Errorf("[library] %q could not be stored: %v", entries[index].relativePath, failure)
			return 0, errStoreFailed
		}
		entries[index].path = destination
		totalBytes += entries[index].size
	}
	return totalBytes, nil
}

func insertEntries(transaction *sql.Tx, owner Owner, versionID int64, entries []storedEntry) error {
	for _, entry := range entries {
		if _, failure := transaction.Exec(
			`INSERT INTO design_file_entries (design_file_id, filename, path, size_bytes, file_hash, relative_path, blob_hash, gcode_meta)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			versionID, entry.filename, owner.Layout.Rel(entry.path), entry.size, entry.contentHash,
			entry.relativePath, entry.blobHash, nullIfEmpty(entry.printMeta)); failure != nil {
			return failure
		}
	}
	return nil
}

// SaveDownload writes a download result into the library and returns the
// design_id: the design row, the files under {root}/{uid}/stl/{designId}/{version},
// the design_files entries, tags and images.
func SaveDownload(db *sql.DB, owner Owner, platform, sourceURL string, result Result) (int, error) {
	// The cover is only published once the design id exists, since it decides the
	// directory; publishCover fills the column in afterwards.
	var coverPath any

	entries, failure := storeFiles(owner, result.Files, map[string]bool{}, nil)
	if failure != nil {
		return 0, failure
	}
	if len(entries) == 0 {
		return 0, errors.New("error.no_files")
	}
	committed := false
	defer func() {
		if !committed {
			releaseNew(entries)
		}
	}()
	readPrintMeta(entries)

	// One transaction. Without it a failure after the designs INSERT left the row
	// behind, and since deduplication runs on designs.source_url that URL was
	// permanently unqueueable: "design already exists" for a design with no files.
	//
	// db.Open sets SetMaxOpenConns(1), so while tx is open no call may go through
	// db or it waits for the only connection and deadlocks.
	transaction, failure := db.Begin()
	if failure != nil {
		return 0, failure
	}

	// Idempotent against source_url: the browser extension may have imported the
	// same design while this download ran. First writer wins; the late one returns
	// the existing id.
	if sourceURL != "" {
		var existingID int
		failure := transaction.QueryRow("SELECT id FROM designs WHERE user_id = ? AND source_url = ? LIMIT 1",
			owner.ID, sourceURL).Scan(&existingID)
		if failure == nil && existingID > 0 {
			_ = transaction.Rollback()
			return existingID, nil
		}
		// A failed probe is not an answer. Treated as "no such design" it would
		// insert a second one for the same URL - exactly what this guards
		// against - so the download fails instead and the queue retries it.
		if failure != nil && !errors.Is(failure, sql.ErrNoRows) {
			_ = transaction.Rollback()
			return 0, fmt.Errorf("checking for an existing design failed: %w", failure)
		}
	}

	defer transaction.Rollback()
	var designDir string
	defer func() {
		// Before the rollback: it frees the id, and another import that gets the same
		// one must not lose its files to this.
		if !committed && designDir != "" {
			_ = os.RemoveAll(designDir)
		}
	}()

	// Set right away, or the auto-sync immediately re-syncs a freshly downloaded
	// design and keeps creating versions.
	insertResult, failure := transaction.Exec(
		`INSERT INTO designs (user_id, public_id, name, description, source_url, source_platform, source_id, author, category, license, print_time_minutes, cover_path, last_synced_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, 0), ?, CURRENT_TIMESTAMP)`,
		owner.ID, publicid.New(), result.Name, nullStr(result.Description), nullStr(sourceURL), platform, nullStr(result.SourceID), nullStr(result.Author),
		nullStr(result.Category), nullStr(result.License), result.PrintTimeMinutes, coverPath)
	if failure != nil {
		return 0, failure
	}
	insertedID, _ := insertResult.LastInsertId()
	designID := int(insertedID)

	version := result.Version
	if version == "" {
		version = "1.0"
	}
	designDir = owner.Layout.Design(designID)
	versionDir := owner.Layout.Version(designID, version)
	totalBytes, failure := publishEntries(versionDir, entries)
	if failure != nil {
		return 0, failure
	}

	versionResult, failure := transaction.Exec(
		`INSERT INTO design_files (design_id, version, filename, path, size_bytes, file_count, is_current, notes)
		 VALUES (?, ?, ?, ?, ?, ?, 1, 'Downloaded')`,
		designID, version, entries[0].filename, owner.Layout.Rel(versionDir), totalBytes, len(entries))
	if failure != nil {
		return 0, failure
	}
	versionID, _ := versionResult.LastInsertId()
	if failure := insertEntries(transaction, owner, versionID, entries); failure != nil {
		return 0, failure
	}

	AddTags(transaction, owner.ID, designID, result.Tags)

	gallery := publishImages(owner.Layout, designID, result.AllImages)
	for index, image := range gallery {
		dbutil.ExecLogged(transaction, "INSERT INTO design_images (design_id, path, sort_order) VALUES (?, ?, ?)", designID, image, index)
	}
	cover, fromGallery := publishCover(owner.Layout, designID, result.CoverPath, gallery)
	if cover != "" {
		dbutil.ExecLogged(transaction, "UPDATE designs SET cover_path=? WHERE id=?", cover, designID)
		// The gallery row gets the flag too. Which image is the cover is stored twice,
		// and setting only designs.cover_path left a design showing a cover on its card
		// while no image in its own gallery was marked as the one.
		if fromGallery != "" {
			dbutil.ExecLogged(transaction, "UPDATE design_images SET is_cover = (path = ?) WHERE design_id = ?", fromGallery, designID)
		}
	}
	if failure := transaction.Commit(); failure != nil {
		return 0, failure
	}
	committed = true
	return designID, nil
}

// AddTags creates the tags (unique per user) and links them to the design.
// Additive: a sync removes no manual tags, but a tag removed on the platform
// side stays as well.
func AddTags(db dbutil.Querier, userID, designID int, tags []string) {
	for _, rawTag := range tags {
		// Some platforms hand their text over HTML-escaped: "'decor" arrived as
		// "&#39;decor" and was stored and searched under that name. Decoded here rather
		// than per scraper, so a new platform cannot forget it.
		name := strings.TrimSpace(html.UnescapeString(rawTag))
		// Cut on a character boundary: slicing bytes would leave half a multi-byte
		// character behind, which is not valid UTF-8.
		if runes := []rune(name); len(runes) > 80 {
			name = strings.TrimSpace(string(runes[:80]))
		}
		if name == "" {
			continue
		}
		// Matched without regard to case, so "Decor" and "decor" from two platforms end
		// up on one tag. The UNIQUE index is case-sensitive, so both would otherwise
		// exist side by side and a filter on one would miss the other's designs.
		var tagID int
		found := db.QueryRow(
			"SELECT id FROM tags WHERE user_id=? AND name=? COLLATE NOCASE LIMIT 1", userID, name).Scan(&tagID) == nil && tagID > 0
		if !found {
			// The spelling of whoever gets there first is the one that is kept.
			dbutil.ExecLogged(db, "INSERT OR IGNORE INTO tags (user_id, name, color, source) VALUES (?, ?, '#457b9d', 'import')", userID, name)
			_ = db.QueryRow("SELECT id FROM tags WHERE user_id=? AND name=? COLLATE NOCASE LIMIT 1", userID, name).Scan(&tagID)
		}
		if tagID > 0 {
			dbutil.ExecLogged(db, "INSERT OR IGNORE INTO design_tags (design_id, tag_id) VALUES (?, ?)", designID, tagID)
		}
	}
}

// AddImages adds missing platform images, without touching existing or manually
// uploaded ones, or the chosen cover. Only a design without a cover gets one set.
// A no-op on an empty list.
//
// What is already there is recognised by content: every download is stored under a
// new, time-stamped name, so comparing paths added the whole gallery again on each
// update check.
func AddImages(db *sql.DB, owner Owner, designID int, images []string) {
	if len(images) == 0 {
		return
	}
	existing := galleryOf(db, designID)
	known := map[string]bool{}
	knownPaths := map[string]bool{}
	maxSort := 0
	for _, image := range existing {
		knownPaths[image.path] = true
		maxSort = max(maxSort, image.sortOrder)
		if hash := fileHash(owner.Layout.Abs(image.path)); hash != "" {
			known[hash] = true
		}
	}

	var fresh []string
	for _, image := range images {
		if filepath.IsAbs(image) {
			hash := fileHash(image)
			if hash != "" && known[hash] {
				_ = os.Remove(image)
				continue
			}
			known[hash] = true
		}
		fresh = append(fresh, image)
	}
	added := publishImages(owner.Layout, designID, fresh)
	for _, image := range added {
		if knownPaths[image] {
			continue
		}
		maxSort++
		dbutil.ExecLogged(db, "INSERT INTO design_images (design_id, path, sort_order) VALUES (?, ?, ?)", designID, image, maxSort)
	}
	// Keyed on the missing cover rather than the missing images: a design that has
	// images but no cover shows the placeholder, and the old condition could never
	// become true again for it. A cover already chosen is left alone.
	var cover sql.NullString
	db.QueryRow("SELECT cover_path FROM designs WHERE id=?", designID).Scan(&cover)
	if cover.String == "" {
		first := ""
		if len(existing) > 0 {
			// Its own gallery comes first; these images were only appended to it.
			first = existing[0].path
		} else if len(added) > 0 {
			first = added[0]
		}
		if first == "" {
			return
		}
		dbutil.ExecLogged(db, "UPDATE designs SET cover_path=? WHERE id=?", first, designID)
		dbutil.ExecLogged(db, "UPDATE design_images SET is_cover = (path = ?) WHERE design_id = ?", first, designID)
	}
}

// SaveSyncVersion stores a re-download as a new version. Files move into the
// content-addressed blob store, and a new design_files version is created only
// if at least one blob is new. changed=false means "already up to date".
func SaveSyncVersion(db *sql.DB, owner Owner, designID int, result Result, progress func(step, label string, current, total int)) (bool, string, int, error) {
	if progress == nil {
		progress = func(string, string, int, int) {}
	}

	knownHashes := map[string]bool{}
	if rows, failure := db.Query(
		`SELECT DISTINCT dfe.file_hash FROM design_file_entries dfe
		 JOIN design_files df ON df.id = dfe.design_file_id
		 WHERE df.design_id = ? AND dfe.file_hash IS NOT NULL`, designID); failure == nil {
		for rows.Next() {
			var hashValue sql.NullString
			if rows.Scan(&hashValue) == nil && hashValue.Valid {
				knownHashes[hashValue.String] = true
			}
		}
		rows.Close()
	}

	taken := map[string]bool{}
	newBlobCount := 0
	total := len(result.Files)
	entries, failure := storeFiles(owner, result.Files, taken, func(index int, entry storedEntry) {
		if !knownHashes[entry.contentHash] {
			newBlobCount++
			progress("store", fmt.Sprintf("New file %d/%d: %s", index+1, total, entry.filename), index+1, total)
		} else {
			progress("skip", "Unchanged: "+entry.filename, index+1, total)
		}
	})
	if failure != nil {
		return false, "", 0, failure
	}
	committed := false
	defer func() {
		if !committed {
			releaseNew(entries)
		}
	}()

	if len(entries) == 0 {
		return false, "", 0, errors.New("error.no_files")
	}
	if newBlobCount == 0 {
		return false, "", 0, nil // unchanged
	}
	// Publishing without the content of the archive would drop files the design has,
	// and which ones is unknown.
	if result.MissingArchive {
		return false, "", 0, errors.New("error.update_incomplete:The platform did not hand out every file of the update. " +
			"The version you have stays as it is.")
	}
	// A file that failed to load is still on the platform, so the new version keeps
	// the copy it has. Left out it would stay gone: its content is known from the
	// old version, and no later sync would count it as new.
	// Documents are not part of the files either, whether they changed or not.
	documents, failure := documentsToKeep(db, designID, result.Documents)
	if failure != nil {
		return false, "", 0, failure
	}
	for _, name := range slices.Concat(result.Missing, documents) {
		kept := storedEntry{relativePath: sanitizeRel(name)}
		if db.QueryRow(
			`SELECT dfe.filename, dfe.blob_hash, dfe.file_hash, dfe.size_bytes FROM design_file_entries dfe
			 JOIN design_files df ON df.id = dfe.design_file_id
			 WHERE df.design_id = ? AND df.is_current = 1 AND dfe.relative_path IN (?, ?)`,
			designID, kept.relativePath, asciiOnly.ReplaceAllString(kept.relativePath, "_")).
			Scan(&kept.filename, &kept.blobHash, &kept.contentHash, &kept.size) != nil || kept.blobHash == "" {
			continue // never stored, so a later sync finds it new
		}
		kept.blobPath = owner.Layout.Blob(kept.blobHash)
		if taken[strings.ToLower(kept.relativePath)] {
			continue
		}
		if _, failure := os.Stat(kept.blobPath); failure == nil {
			taken[strings.ToLower(kept.relativePath)] = true
			entries = append(entries, kept)
		}
	}

	readPrintMeta(entries)

	// One transaction. Written piecemeal, a failure between the statements left the
	// design with no current version at all, or with a version listing no files.
	//
	// db.Open sets SetMaxOpenConns(1) - no call may go through db while the
	// transaction is open, or it deadlocks.
	transaction, failure := db.Begin()
	if failure != nil {
		return false, "", 0, failure
	}
	defer transaction.Rollback()
	var versionDir string
	defer func() {
		// Before the rollback, which frees the number for another sync.
		if !committed && versionDir != "" {
			_ = os.RemoveAll(versionDir)
		}
	}()

	// Read inside the transaction, so a parallel sync of the same design cannot
	// hand out the same number twice.
	var maxVersion sql.NullFloat64
	if failure := transaction.QueryRow("SELECT MAX(CAST(version AS REAL)) FROM design_files WHERE design_id=?", designID).Scan(&maxVersion); failure != nil {
		return false, "", 0, failure
	}
	baseVersion := 1.0
	if maxVersion.Valid && maxVersion.Float64 > 0 {
		baseVersion = maxVersion.Float64
	}
	newVersion := fmt.Sprintf("%.1f", baseVersion+1.0)
	versionDir = owner.Layout.Version(designID, newVersion)

	// Every file is a hard link to the blob, so an unchanged file costs no disk in
	// the new version while the version still lists as a normal directory.
	totalBytes, failure := publishEntries(versionDir, entries)
	if failure != nil {
		return false, "", 0, failure
	}

	if _, failure := transaction.Exec("UPDATE design_files SET is_current=0 WHERE design_id=?", designID); failure != nil {
		return false, "", 0, failure
	}
	versionResult, failure := transaction.Exec(
		`INSERT INTO design_files (design_id, version, filename, path, size_bytes, file_count, is_current, notes)
		 VALUES (?, ?, ?, ?, ?, ?, 1, 'Synced')`,
		designID, newVersion, entries[0].filename, owner.Layout.Rel(versionDir), totalBytes, len(entries))
	if failure != nil {
		return false, "", 0, failure
	}
	versionID, _ := versionResult.LastInsertId()
	if failure := insertEntries(transaction, owner, versionID, entries); failure != nil {
		return false, "", 0, failure
	}
	if _, failure := transaction.Exec("UPDATE designs SET updated_at=CURRENT_TIMESTAMP WHERE id=?", designID); failure != nil {
		return false, "", 0, failure
	}
	if failure := transaction.Commit(); failure != nil {
		return false, "", 0, failure
	}
	committed = true

	return true, newVersion, len(entries), nil
}

// sanitizeRel cleans a relative path. It splits on the separator and drops every
// empty, "." and ".." segment, so no combination can reconstruct a traversal -
// the previous single-pass ReplaceAll was bypassable, since "....//x" collapses
// back to "../x".
func sanitizeRel(name string) string {
	name = strings.ReplaceAll(name, "\\", "/")
	var parts []string
	for _, segment := range strings.Split(name, "/") {
		if segment == "" || segment == "." || segment == ".." {
			continue
		}
		parts = append(parts, unsafeChars.ReplaceAllString(segment, "_"))
	}
	return strings.Join(parts, "/")
}

// withinBase reports whether target stays inside base, on top of sanitizeRel.
func withinBase(base, target string) bool {
	relative, failure := filepath.Rel(base, target)
	if failure != nil {
		return false
	}
	return relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

func copyHash(source, destination string) (string, int64, error) {
	sourceFile, failure := os.Open(source)
	if failure != nil {
		return "", 0, failure
	}
	defer sourceFile.Close()
	destinationFile, failure := os.Create(destination)
	if failure != nil {
		return "", 0, failure
	}
	hasher := sha256.New()
	size, failure := io.Copy(io.MultiWriter(destinationFile, hasher), sourceFile)
	destinationFile.Close()
	if failure != nil {
		return "", 0, failure
	}
	return hex.EncodeToString(hasher.Sum(nil)), size, nil
}

func nullStr(value string) any {
	if value == "" {
		return nil
	}
	return value
}

// publishImages moves staged images into the design's pictures directory and
// returns their root-relative paths. Already-relative paths belong to a design
// published earlier and pass through, which makes AddImages idempotent.
func publishImages(user storage.UserLayout, designID int, staged []string) []string {
	var stored []string
	for _, path := range staged {
		if path == "" {
			continue
		}
		if !filepath.IsAbs(path) {
			stored = append(stored, path)
			continue
		}
		destination := filepath.Join(user.Pictures(designID), filepath.Base(path))
		if failure := storage.MkdirAll(filepath.Dir(destination)); failure != nil {
			continue
		}
		if failure := os.Rename(path, destination); failure != nil {
			continue
		}
		stored = append(stored, user.Rel(destination))
	}
	return stored
}

// publishedAs finds the published gallery entry a staged file was moved to;
// publishImages keeps the file name, so the base name identifies it.
func publishedAs(gallery []string, staged string) string {
	name := filepath.Base(staged)
	for _, published := range gallery {
		if filepath.Base(published) == name {
			return published
		}
	}
	return ""
}

// publishCover puts the title image at the design's own cover path, as a hard
// link to the gallery file rather than a copy.
//
// The second return value is the gallery entry it was made from, or "" when it
// came from outside. The caller needs it to mark that row as is_cover.
func publishCover(user storage.UserLayout, designID int, staged string, gallery []string) (string, string) {
	source := staged
	fromGallery := ""
	if source == "" {
		if len(gallery) == 0 {
			return "", ""
		}
		fromGallery = gallery[0]
		source = user.Abs(fromGallery)
	} else if filepath.IsAbs(source) {
		// Every downloader hands the cover in as one of the gallery images, which have
		// already been published - moving that file a second time fails, and the design
		// was then stored with no cover at all.
		if published := publishedAs(gallery, source); published != "" {
			fromGallery = published
			source = user.Abs(published)
		} else {
			published := publishImages(user, designID, []string{source})
			if len(published) == 0 {
				return "", ""
			}
			source = user.Abs(published[0])
		}
	} else {
		if published := publishedAs(gallery, source); published != "" {
			fromGallery = published
		}
		source = user.Abs(source)
	}
	destination := user.Cover(designID, filepath.Ext(source))
	if failure := blobstore.Link(source, destination); failure != nil {
		return user.Rel(source), fromGallery
	}
	return user.Rel(destination), fromGallery
}

// AddFilesToCurrentVersion puts files into the newest version of a design that
// is already in the library, instead of starting a second design for the same
// model. MakerWorld prints one model as several print profiles, each its own
// download behind the same model address.
//
// A name the version already holds is refused rather than added twice, which is
// the rule FilesAddEntries follows for an upload by hand: case-insensitive, on
// the filename, and the whole batch is refused rather than half of it stored.
func AddFilesToCurrentVersion(db *sql.DB, owner Owner, designID int, files []DownloadedFile) (int, error) {
	var versionID int
	var version string
	if failure := db.QueryRow(
		`SELECT id, COALESCE(version, '1.0') FROM design_files
		 WHERE design_id = ? ORDER BY is_current DESC, id DESC LIMIT 1`,
		designID).Scan(&versionID, &version); failure != nil {
		return 0, fmt.Errorf("no version to add to: %w", failure)
	}

	taken := map[string]bool{}
	rows, failure := db.Query("SELECT filename FROM design_file_entries WHERE design_file_id = ?", versionID)
	if failure != nil {
		return 0, failure
	}
	for rows.Next() {
		var filename string
		if rows.Scan(&filename) == nil {
			taken[strings.ToLower(filename)] = true
		}
	}
	rows.Close()

	// Judged before anything is stored: storeFiles steps around a name
	// that is taken by numbering it, which would let the same file in again
	// and again under ever new names.
	for _, file := range files {
		name := filepath.Base(sanitizeRel(file.Name))
		if taken[strings.ToLower(name)] {
			// The key carries a sentence, because the extension shows what follows the
			// colon while the web interface keeps translating the key before it.
			return 0, fmt.Errorf("error.filename_exists:%q is already in this design - "+
				"nothing was added.", name)
		}
	}

	versionDir := owner.Layout.Version(designID, version)
	entries, failure := storeFiles(owner, files, publishedNames(versionDir), nil)
	if failure != nil {
		return 0, failure
	}
	if len(entries) == 0 {
		return 0, errors.New("error.no_files")
	}
	committed := false
	defer func() {
		if committed {
			return
		}
		for _, entry := range entries {
			if entry.path != "" {
				_ = os.Remove(entry.path)
			}
		}
		releaseNew(entries)
	}()
	readPrintMeta(entries)
	addedBytes, failure := publishEntries(versionDir, entries)
	if failure != nil {
		return 0, failure
	}

	transaction, failure := db.Begin()
	if failure != nil {
		return 0, failure
	}
	defer transaction.Rollback()

	if failure := insertEntries(transaction, owner, int64(versionID), entries); failure != nil {
		return 0, failure
	}
	// Counters and entries land together, or the version reports a wrong file count
	// and size for good - nothing recomputes them.
	if _, failure := transaction.Exec(
		"UPDATE design_files SET size_bytes = size_bytes + ?, file_count = file_count + ? WHERE id = ?",
		addedBytes, len(entries), versionID); failure != nil {
		return 0, failure
	}
	if _, failure := transaction.Exec(
		"UPDATE designs SET updated_at = CURRENT_TIMESTAMP WHERE id = ?", designID); failure != nil {
		return 0, failure
	}
	if failure := transaction.Commit(); failure != nil {
		return 0, failure
	}
	committed = true
	return len(entries), nil
}
