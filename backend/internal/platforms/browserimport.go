package platforms

// Import of a design whose download links were produced in the visitor's own
// browser (see browser-extension/).
//
// MakerWorld will not hand those links to this server: the endpoint issuing them
// is behind GeeTest, which answers HTTP 418 to anything resolving links in quick
// succession. A visitor pressing the site's own download button produces one link
// per click, and that finished link needs no credential of theirs - tested from a
// second address, it served the same bytes. The links die about five minutes
// after they are issued, which is why this skips the download queue.

import (
	"archive/zip"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"meshdepot/internal/logx"
)

// Short enough to go unnoticed, long enough that a platform does not read a
// design's files as a burst - Thingiverse starts refusing after very few.
const browserImportPause = 400 * time.Millisecond

// The extension waits for the answer while the guides are loaded.
const documentImportTimeout = 10 * time.Minute

// Well above any real design, so a malformed request cannot turn into an
// unbounded series of downloads.
const maxBrowserImportImages = 24

// BrowserImportFile is one downloadable file as the extension saw it.
type BrowserImportFile struct {
	// As the browser reported it, used only when the CDN does not say better. It
	// can carry a "(1)" the local filesystem added.
	Name string
	URL  string
}

// BrowserImportRequest is one design, collected in the browser.
type BrowserImportRequest struct {
	SourceURL   string
	Platform    string
	SourceID    string
	Name        string
	Author      string
	Description string
	License     string
	CoverURL    string
	// AddToCollection is a flag rather than a name: a client that may choose the
	// name can fill a library with collections through one misspelling.
	AddToCollection bool
	// ImageURLs are the gallery pictures, cover first.
	ImageURLs []string
	Tags      []string
	Files     []BrowserImportFile
	// AttachToDesignID adds the files to that design's newest version instead of
	// creating a design. Set when the model is already in the library - see
	// AddFilesToCurrentVersion.
	AttachToDesignID int
}

// BrowserImportOutcome is what the caller reports back to the extension.
type BrowserImportOutcome struct {
	DesignID   int
	FileCount  int
	SkippedURL []string
	// Name and Description as they were stored, after the platform's own metadata
	// was merged in - which is what a translation should work from.
	Name        string
	Description string
	// Collection is what the design was filed under, "" when none was asked for.
	Collection string
}

// One fixed name: a member who turns the setting on wants their browser imports
// together in one place.
const BrowserImportCollection = "Manual Website Import"

// fileIntoCollection puts a design into the browser-import collection, creating
// it the first time. Matched by name within the account and not by
// source_platform: this collection belongs to the member, not to a platform.
func fileIntoCollection(database *sql.DB, userID, designID int) string {
	var collectionID int
	failure := database.QueryRow(
		"SELECT id FROM collections WHERE user_id = ? AND name = ? LIMIT 1",
		userID, BrowserImportCollection).Scan(&collectionID)

	if failure != nil {
		result, insertFailure := database.Exec(
			"INSERT INTO collections (user_id, name, description) VALUES (?, ?, ?)",
			userID, BrowserImportCollection, "Designs imported with the MeshDepot browser extension.")
		if insertFailure != nil {
			logx.Errorf("[browser-import] could not create the collection for user %d: %v", userID, insertFailure)
			return ""
		}
		newID, _ := result.LastInsertId()
		collectionID = int(newID)
	}

	if _, failure := database.Exec(
		"INSERT OR IGNORE INTO design_collections (design_id, collection_id) VALUES (?, ?)",
		designID, collectionID); failure != nil {
		logx.Errorf("[browser-import] could not file design %d into the collection: %v", designID, failure)
		return ""
	}
	return BrowserImportCollection
}

// ImportFromBrowser downloads the collected links and stores them as a design.
// Files that cannot be fetched are collected in SkippedURL: with a five-minute
// lifetime the last link of a large model can be dead while the first ones are
// fine, and four of five plates beats none.
func ImportFromBrowser(database *sql.DB, owner Owner, request BrowserImportRequest) (BrowserImportOutcome, error) {
	if len(request.Files) == 0 {
		return BrowserImportOutcome{}, errors.New("error.no_files")
	}

	// Not the context of the request: the import goes on when the visitor leaves the
	// page. Its end takes the temporary files along.
	ctx, done := context.WithCancel(context.Background())
	defer done()
	temporaryDirectory, failure := makeTempDir(ctx, owner.Layout)
	if failure != nil {
		return BrowserImportOutcome{}, failure
	}

	var files []DownloadedFile
	var skipped []string
	usedNames := map[string]bool{}
	budget := NewArchiveBudget()
	for index, entry := range preferPrintable(request.Files) {
		// Paced: Thingiverse answers 429 to a handful of requests in quick succession.
		if index > 0 {
			time.Sleep(browserImportPause)
		}
		url := strings.TrimSpace(entry.URL)
		if url == "" {
			continue
		}
		name := safeImportName(entry.Name, index)
		// The browser numbers duplicates per download folder, not per model, so two
		// plates can arrive under one name and overwrite each other.
		name = UniqueName(name, usedNames)
		usedNames[strings.ToLower(name)] = true

		destination := filepath.Join(temporaryDirectory, name)
		// Guarded: this address came from a client. See outboundguard.go.
		written, status := streamDownloadGuarded(ctx, url, destination, nil)
		if status >= 400 || written < minValidFileBytes {
			_ = os.Remove(destination)
			skipped = append(skipped, url)
			continue
		}
		// The CDN states the real filename, free of what the download folder added.
		// Applied after the fact, so a failed download costs nothing.
		if better := filenameFromDisposition(url); better != "" && !usedNames[strings.ToLower(better)] {
			renamed := filepath.Join(temporaryDirectory, better)
			if os.Rename(destination, renamed) == nil {
				usedNames[strings.ToLower(better)] = true
				destination, name = renamed, better
			}
		}
		files = append(files, unpackIfArchive(temporaryDirectory, destination, name, usedNames, budget)...)
	}

	return finishBrowserImport(ctx, database, owner, request, files, skipped)
}

// BrowserUpload is one file the extension carries itself, for platforms that
// hand out no link the server can follow: Thingiverse builds its archive in the
// browser, and a blob: address exists only there.
type BrowserUpload struct {
	Name string
	Open func() (io.ReadCloser, error)
}

// ImportUploadsFromBrowser stores files the extension uploaded rather than links
// to fetch. Everything after the files exist is shared with ImportFromBrowser.
func ImportUploadsFromBrowser(database *sql.DB, owner Owner, request BrowserImportRequest, uploads []BrowserUpload) (BrowserImportOutcome, error) {
	if len(uploads) == 0 {
		return BrowserImportOutcome{}, errors.New("error.no_files:No files were sent with this import.")
	}
	// Not the context of the request: the import goes on when the visitor leaves the
	// page. Its end takes the temporary files along.
	ctx, done := context.WithCancel(context.Background())
	defer done()
	temporaryDirectory, failure := makeTempDir(ctx, owner.Layout)
	if failure != nil {
		return BrowserImportOutcome{}, failure
	}

	var files []DownloadedFile
	usedNames := map[string]bool{}
	budget := NewArchiveBudget()
	for index, upload := range uploads {
		name := UniqueName(safeImportName(upload.Name, index), usedNames)
		usedNames[strings.ToLower(name)] = true

		destination := filepath.Join(temporaryDirectory, name)
		written, failure := writeUpload(upload, destination)
		if failure != nil || written < minValidFileBytes {
			_ = os.Remove(destination)
			continue
		}
		files = append(files, unpackIfArchive(temporaryDirectory, destination, name, usedNames, budget)...)
	}
	return finishBrowserImport(ctx, database, owner, request, files, nil)
}

// writeUpload streams one uploaded file to disk. A model archive is measured in
// hundreds of megabytes, and holding one per request exhausts the container.
func writeUpload(upload BrowserUpload, destination string) (int64, error) {
	reader, failure := upload.Open()
	if failure != nil {
		return 0, failure
	}
	defer reader.Close()

	output, failure := os.Create(destination)
	if failure != nil {
		return 0, failure
	}
	written, copyFailure := io.Copy(output, io.LimitReader(reader, maxDownloadBytes))
	closeFailure := output.Close()
	if copyFailure != nil || closeFailure != nil {
		return 0, errors.New("could not write the uploaded file")
	}
	return written, nil
}

// finishBrowserImport is everything both routes share.
func finishBrowserImport(ctx context.Context, database *sql.DB, owner Owner, request BrowserImportRequest,
	files []DownloadedFile, skipped []string) (BrowserImportOutcome, error) {

	// Again, now that any archive has been opened: the first pass judges what to
	// download and cannot see inside a ZIP.
	files = preferPrintableFiles(files)
	public, publicKnown := PublicMetadata(request.Platform, request.SourceURL)
	if publicKnown {
		files = dropGeneratedPDF(files, public.DocumentSizes)
	}
	if len(files) == 0 {
		return BrowserImportOutcome{SkippedURL: skipped}, errors.New(
			"error.browser_import_no_files:None of the files could be downloaded. " +
				"The links may have expired, or the platform may only hand them to the browser that asked.")
	}

	// The model is in the library already: its files join the newest version, and
	// nothing below applies - name, pictures and tags belong to the design and are
	// stored. Creating a design is untouched by this.
	if request.AttachToDesignID > 0 {
		added, failure := AddFilesToCurrentVersion(database, owner, request.AttachToDesignID, files)
		if failure != nil {
			return BrowserImportOutcome{SkippedURL: skipped}, failure
		}
		stored, unloaded := addPublicDocuments(ctx, database, owner, request, request.AttachToDesignID)
		return BrowserImportOutcome{
			DesignID: request.AttachToDesignID, FileCount: added + stored, SkippedURL: append(skipped, unloaded...),
		}, nil
	}

	pagePictures := pictureURLs(request)
	if publicKnown {
		mergePublicMetadata(&request, public)
	}

	result := Result{
		Name:        strings.TrimSpace(request.Name),
		Description: strings.TrimSpace(request.Description),
		Author:      strings.TrimSpace(request.Author),
		SourceID:    strings.TrimSpace(request.SourceID),
		Tags:        uniqueStrings(request.Tags),
		Files:       files,
	}
	pictures := pictureURLs(request)
	stored := downloadAllImagesGuarded(ctx, owner.Layout, pictures)
	if len(stored) == 0 && !slices.Equal(pictures, pagePictures) {
		stored = downloadAllImagesGuarded(ctx, owner.Layout, pagePictures)
	}
	if len(stored) > 0 {
		result.CoverPath = stored[0]
		result.AllImages = stored
	}

	designID, failure := SaveDownload(database, owner, request.Platform, request.SourceURL, result)
	if failure != nil {
		return BrowserImportOutcome{SkippedURL: skipped}, failure
	}

	documents, unloaded := addPublicDocuments(ctx, database, owner, request, designID)
	outcome := BrowserImportOutcome{
		DesignID: designID, FileCount: len(files) + documents, SkippedURL: append(skipped, unloaded...),
		Name: result.Name, Description: result.Description,
	}
	if request.AddToCollection {
		// After the design exists, and never fatal: failing now would report an error
		// for a design that is in the library.
		outcome.Collection = fileIntoCollection(database, owner.ID, designID)
	}
	return outcome, nil
}

// addPublicDocuments loads the guides the extension does not see. They are public,
// so the server fetches them itself. The design is stored by now and stays
// without them if that fails.
func addPublicDocuments(ctx context.Context, database *sql.DB, owner Owner, request BrowserImportRequest, designID int) (stored int, unloaded []string) {
	if request.Platform != "makerworld" {
		return 0, nil
	}
	ctx, done := context.WithTimeout(ctx, documentImportTimeout)
	defer done()
	fetched, failed := FetchDocuments(ctx, database, owner, designID, makerWorldPublicDocuments(ctx, request.SourceURL), nil)
	for _, document := range failed {
		unloaded = append(unloaded, document.URL)
	}
	if failure := SaveDocuments(database, owner, designID, fetched); failure != nil {
		logx.Errorf("[browser-import] design %d: the guides could not be stored: %v", designID, failure)
		return 0, unloaded
	}
	return len(fetched), unloaded
}

// filenameFromDisposition asks the CDN what the file is called. A HEAD is cheap
// next to the download that just happened, and the answer is better than the
// browser's: "GTA6_LOGO++V2.3mf" rather than "GTA6_LOGO++V2(1).3mf".
func filenameFromDisposition(url string) string {
	request, failure := newOutboundRequest(context.Background(), http.MethodHead, url, "", nil)
	if failure != nil {
		return ""
	}
	response, failure := guardedDownloadClient().Do(request)
	if failure != nil {
		return ""
	}
	defer response.Body.Close()
	_, parameters, failure := mime.ParseMediaType(response.Header.Get("Content-Disposition"))
	if failure != nil {
		return ""
	}
	return sanitiseImportName(parameters["filename"])
}

// safeImportName turns whatever the browser reported into a usable filename.
func safeImportName(reported string, index int) string {
	if cleaned := sanitiseImportName(reported); cleaned != "" {
		return cleaned
	}
	return fmt.Sprintf("file-%d.3mf", index+1)
}

// sanitiseImportName strips any path from a reported name and refuses the ones
// that would escape the temp directory. The name comes from a browser.
func sanitiseImportName(reported string) string {
	name := strings.TrimSpace(reported)
	if name == "" {
		return ""
	}
	name = filepath.Base(filepath.FromSlash(strings.ReplaceAll(name, "\\", "/")))
	if name == "." || name == ".." || name == string(filepath.Separator) {
		return ""
	}
	if len(name) > 180 {
		extension := filepath.Ext(name)
		name = name[:180-len(extension)] + extension
	}
	return name
}

// UniqueName returns a name not yet in taken, adding "-2", "-3", … before the
// extension. Case-insensitive, so it also holds on a filesystem that is.
func UniqueName(name string, taken map[string]bool) string {
	return uniqueNameWhere(name, func(candidate string) bool { return taken[strings.ToLower(candidate)] })
}

func uniqueNameWhere(name string, taken func(string) bool) string {
	if !taken(name) {
		return name
	}
	extension := filepath.Ext(name)
	base := strings.TrimSuffix(name, extension)
	for counter := 2; ; counter++ {
		candidate := fmt.Sprintf("%s-%d%s", base, counter, extension)
		if !taken(candidate) {
			return candidate
		}
	}
}

// mergePublicMetadata fills in what the browser could not read: Printables loads
// its description only when the reader asks for it, so the extension sees the
// summary line and nothing more. Only gaps are filled - except the description,
// where the longer text wins, which is the whole reason this exists.
func mergePublicMetadata(request *BrowserImportRequest, public PublicMeta) {
	if strings.TrimSpace(request.Name) == "" {
		request.Name = public.Name
	}
	if strings.TrimSpace(request.Author) == "" {
		request.Author = public.Author
	}
	if len(strings.TrimSpace(public.Description)) > len(strings.TrimSpace(request.Description)) {
		request.Description = public.Description
	}
	if len(request.Tags) == 0 {
		request.Tags = public.Tags
	}
	// Replacing rather than appending: the page shows scaled and cropped versions
	// of the same pictures, which no comparison by content recognises as duplicates.
	if len(public.ImageURLs) > 0 {
		request.CoverURL = public.ImageURLs[0]
		request.ImageURLs = public.ImageURLs
	}
}

// pictureURLs lists the cover first, then the gallery. Deduplicated, because the
// cover is usually the first gallery picture as well.
func pictureURLs(request BrowserImportRequest) []string {
	var urls []string
	for _, candidate := range append([]string{request.CoverURL}, request.ImageURLs...) {
		trimmed := strings.TrimSpace(candidate)
		if trimmed == "" || slices.Contains(urls, trimmed) {
			continue
		}
		urls = append(urls, trimmed)
		if len(urls) >= maxBrowserImportImages {
			break
		}
	}
	return urls
}

// unpackIfArchive turns a container into the files it holds and leaves a model
// alone, decided by content rather than by name: Chrome does not know a
// download's filename when it reports it, and a Printables archive was filed as
// one model instead of the eight files inside it. A 3MF is a ZIP too, but it
// always carries its model under 3D/. What cannot be unpacked completely, or is
// too large to, is kept as it arrived: nothing goes missing that way.
func unpackIfArchive(temporaryDirectory, path, name string, usedNames map[string]bool, budget *ArchiveBudget) []DownloadedFile {
	asItArrived := []DownloadedFile{{TempPath: path, Name: name}}

	reader, failure := zip.OpenReader(path)
	if failure != nil {
		return asItArrived
	}
	defer reader.Close()
	if isModelPackage(&reader.Reader) {
		return asItArrived
	}
	extracted, failure := UnpackArchive(&reader.Reader, temporaryDirectory, usedNames, budget)
	if failure != nil {
		logx.Warnf("[archive] %s is kept as it is: %v", name, failure)
	}
	if len(extracted) == 0 {
		return asItArrived
	}
	_ = os.Remove(path)
	return extracted
}

// isModelPackage reports whether a ZIP is a 3MF rather than a bag of files. The
// 3D/….model marker is read from the central directory, extracting nothing.
func isModelPackage(reader *zip.Reader) bool {
	for _, entry := range reader.File {
		name := strings.ToLower(strings.ReplaceAll(entry.Name, "\\", "/"))
		if strings.HasPrefix(name, "3d/") && strings.HasSuffix(name, ".model") {
			return true
		}
	}
	return false
}

// preferPrintableFiles narrows a file list to what belongs in a model library:
// the parts and the PDF instructions, not the photos beside them. When nothing
// looks printable the whole list is kept.
func preferPrintableFiles(files []DownloadedFile) []DownloadedFile {
	return partsAndInstructions(files, func(file DownloadedFile) string { return file.Name })
}

// partsAndInstructions leaves the dropped files in the temp directory, and they
// go with it.
func partsAndInstructions[File any](files []File, nameOf func(File) string) []File {
	var kept []File
	parts := 0
	for _, file := range files {
		name := nameOf(file)
		if printableExtPattern.MatchString(name) {
			parts++
		} else if !isPDF(name) {
			continue
		}
		kept = append(kept, file)
	}
	if parts == 0 {
		return files
	}
	return kept
}

func isPDF(name string) bool {
	return strings.EqualFold(path.Ext(name), ".pdf")
}

// dropGeneratedPDF removes the summary Printables writes into every archive.
// Names inside an archive need not match the page, so the size tells the
// designer's PDFs apart. It only drops something once all of them were found: a
// PDF too many is a smaller fault than missing instructions.
func dropGeneratedPDF(files []DownloadedFile, uploadedSizes []int64) []DownloadedFile {
	remaining := slices.Clone(uploadedSizes)
	var kept []DownloadedFile
	for _, file := range files {
		if isPDF(file.Name) {
			info, failure := os.Stat(file.TempPath)
			if failure != nil {
				return files
			}
			match := slices.Index(remaining, info.Size())
			if match < 0 {
				continue
			}
			remaining = slices.Delete(remaining, match, match+1)
		}
		kept = append(kept, file)
	}
	if len(remaining) > 0 || len(kept) == 0 {
		return files
	}
	return kept
}

func preferPrintable(entries []BrowserImportFile) []BrowserImportFile {
	return partsAndInstructions(entries, func(entry BrowserImportFile) string {
		if entry.Name != "" {
			return entry.Name
		}
		// No name from the client - judge by the address, which usually holds one.
		if parsed, failure := url.Parse(entry.URL); failure == nil {
			return path.Base(parsed.Path)
		}
		return ""
	})
}
