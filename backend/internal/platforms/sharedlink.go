package platforms

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"meshdepot/internal/activity"
	"meshdepot/internal/publicid"
)

// The platforms of jobs that bring a design from another MeshDepot. They have no
// entry in the platform table: they name no source a design can have, only where
// the job got it from.
const (
	SharedLinkPlatform = "meshdepot"
	PackagePlatform    = "package"
)

var (
	ErrShareGone        = errors.New("error.share_link_gone:The share link does not work any more.")
	ErrShareUnreachable = errors.New("error.share_link_unreachable:The other MeshDepot did not answer.")
	ErrSharePrivate     = errors.New("error.share_link_private:The link leads into a private network. Import the design as a file instead.")
	ErrShareInvalid     = errors.New("error.share_link_invalid:There is no shared MeshDepot design behind this link.")
)

const (
	maxSharedViewBytes  = 8 << 20
	maxSharedImageBytes = 32 << 20
	// maxPreviewCoverBytes: the cover of the preview travels inside its answer.
	maxPreviewCoverBytes = 8 << 20
	// Together below the 30 seconds after which the app gives up on a preview.
	sharedViewTimeout  = 15 * time.Second
	sharedCoverTimeout = 10 * time.Second
	// slowestTransfer is the speed a file may take at worst on top of
	// downloadTimeout. Many a MeshDepot stands behind a slow home connection.
	slowestTransfer = 128 << 10 // bytes per second
)

// SharedLink is the address of a design another MeshDepot hands out.
type SharedLink struct {
	origin string
	token  string
}

// ParseSharedLink reads the address of a share page: the app of any host with
// ?share=<token>.
func ParseSharedLink(raw string) (SharedLink, bool) {
	raw = strings.TrimSpace(raw)
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	parsed, failure := url.Parse(raw)
	if failure != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" {
		return SharedLink{}, false
	}
	token := parsed.Query().Get("share")
	if !publicid.Valid(token) {
		return SharedLink{}, false
	}
	return SharedLink{origin: parsed.Scheme + "://" + strings.ToLower(parsed.Host), token: token}, true
}

// URL is the one way the link is written, so the same one is recognised.
func (link SharedLink) URL() string { return link.origin + "/?share=" + link.token }

// Host is what the member is told about where the design comes from.
func (link SharedLink) Host() string {
	_, host, _ := strings.Cut(link.origin, "://")
	return host
}

func (link SharedLink) api() string { return link.origin + "/api/v1/public/share/" + link.token }

// picture is the address of a picture. The path comes from the other server and
// only ever gets appended to its own address.
func (link SharedLink) picture(path string) string {
	segments := strings.Split(path, "/")
	for index, segment := range segments {
		segments[index] = url.PathEscape(segment)
	}
	return link.origin + "/api/v1/covers/" + strings.Join(segments, "/") + "?share=" + link.token
}

type sharedFile struct {
	ID       int64  `json:"id"`
	Filename string `json:"filename"`
	// Path is missing on servers from before packages; the file name does then.
	Path      string `json:"path"`
	SizeBytes int64  `json:"size_bytes"`
}

func (file sharedFile) name() string {
	if file.Path != "" {
		return file.Path
	}
	return file.Filename
}

// sharedView is the public view of a design. The pointers are fields that arrive
// as null.
type sharedView struct {
	Name             string  `json:"name"`
	Description      *string `json:"description"`
	Author           *string `json:"author"`
	SourceURL        *string `json:"source_url"`
	SourceID         *string `json:"source_id"`
	Category         *string `json:"category"`
	License          *string `json:"license"`
	PrintTimeMinutes *int    `json:"print_time_minutes"`
	Version          string  `json:"version"`
	CoverPath        *string `json:"cover_path"`
	Images           []struct {
		Path    string `json:"path"`
		IsCover int    `json:"is_cover"`
	} `json:"images"`
	Files []sharedFile `json:"files"`
}

func (view sharedView) manifest() PackageManifest {
	text := func(value *string) string {
		if value == nil {
			return ""
		}
		return *value
	}
	manifest := PackageManifest{
		Name: view.Name, Description: text(view.Description), Author: text(view.Author),
		SourceURL: text(view.SourceURL), SourceID: text(view.SourceID),
		Category: text(view.Category), License: text(view.License), Version: view.Version,
		Cover: text(view.CoverPath),
	}
	if view.PrintTimeMinutes != nil {
		manifest.PrintTimeMinutes = *view.PrintTimeMinutes
	}
	for _, image := range view.Images[:min(len(view.Images), maxSharedImages)] {
		manifest.Images = append(manifest.Images, image.Path)
		// The cover is a copy of its own; the picture it was made from is in the
		// gallery and marked there.
		if image.IsCover == 1 {
			manifest.Cover = image.Path
		}
	}
	// Covers from before downloads were kept point at a foreign website.
	if strings.Contains(manifest.Cover, "://") {
		manifest.Cover = ""
	}
	return manifest
}

func (view sharedView) sizeBytes() int64 {
	var total int64
	for _, file := range view.Files {
		total += file.SizeBytes
	}
	return total
}

// sharedClient is one guarded client for all requests of a link: the address was
// typed in, so it must not lead into this server's own network. The time limits
// are set per request.
func sharedClient() *http.Client {
	client := guardedDownloadClient()
	client.Timeout = 0
	return client
}

// open sends a request and hands out the answer if it is a good one.
func (link SharedLink) open(ctx context.Context, client *http.Client, address string) (*http.Response, error) {
	request, failure := newOutboundRequest(ctx, http.MethodGet, address, "", nil)
	if failure != nil {
		return nil, ErrShareUnreachable
	}
	response, failure := client.Do(request)
	if errors.Is(failure, errPrivateAddress) {
		return nil, ErrSharePrivate
	}
	if failure != nil {
		return nil, ErrShareUnreachable
	}
	if response.StatusCode == http.StatusOK {
		return response, nil
	}
	response.Body.Close()
	if response.StatusCode == http.StatusNotFound {
		return nil, ErrShareGone
	}
	return nil, ErrShareUnreachable
}

func (link SharedLink) read(ctx context.Context, client *http.Client, address string, limit int64, timeout time.Duration) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	response, failure := link.open(ctx, client, address)
	if failure != nil {
		return nil, failure
	}
	defer response.Body.Close()
	content, failure := io.ReadAll(io.LimitReader(activity.Reader(ctx, response.Body), limit+1))
	if failure != nil {
		return nil, ErrShareUnreachable
	}
	if int64(len(content)) > limit {
		return nil, ErrShareInvalid
	}
	return content, nil
}

func (link SharedLink) view(ctx context.Context, client *http.Client) (sharedView, error) {
	content, failure := link.read(ctx, client, link.api(), maxSharedViewBytes, sharedViewTimeout)
	if failure != nil {
		return sharedView{}, failure
	}
	var answer struct {
		Data sharedView `json:"data"`
	}
	if json.Unmarshal(content, &answer) != nil || answer.Data.Name == "" {
		return sharedView{}, ErrShareInvalid
	}
	view := answer.Data
	if len(view.Files) == 0 {
		return sharedView{}, errors.New("error.no_files")
	}
	budget := NewArchiveBudget()
	if len(view.Files) > budget.files {
		return sharedView{}, ErrArchiveTooLarge
	}
	for _, file := range view.Files {
		// Compared one by one, so made-up sizes cannot overflow the sum.
		if file.SizeBytes < 0 || file.SizeBytes > maxDownloadBytes || file.SizeBytes > budget.bytes {
			return sharedView{}, ErrArchiveTooLarge
		}
		budget.bytes -= file.SizeBytes
	}
	return view, nil
}

// SharedPreview is what a member sees before importing.
type SharedPreview struct {
	URL            string `json:"url"`
	Host           string `json:"host"`
	Name           string `json:"name"`
	Author         string `json:"author"`
	SourcePlatform string `json:"source_platform"`
	Version        string `json:"version"`
	FileCount      int    `json:"file_count"`
	SizeBytes      int64  `json:"size_bytes"`
	ImageCount     int    `json:"image_count"`
	HasDescription bool   `json:"has_description"`
	HasLicense     bool   `json:"has_license"`
	// Cover is a data: address. The browser cannot load it from the other server
	// when only one of the two uses https.
	Cover string `json:"cover"`
	// Existing is the design that is in the library already, if any.
	Existing *ExistingDesign `json:"existing"`
}

// PreviewShared asks the other server what is behind a link.
func PreviewShared(ctx context.Context, db *sql.DB, userID int, link SharedLink) (SharedPreview, error) {
	client := sharedClient()
	defer client.CloseIdleConnections()
	view, failure := link.view(ctx, client)
	if failure != nil {
		return SharedPreview{}, failure
	}
	manifest := view.manifest()
	details, platform, sourceURL := sharedDetails(manifest)
	existing, failure := FindBySource(db, userID, platform, details.SourceID, sourceURL)
	if failure != nil {
		return SharedPreview{}, errors.New("error.server")
	}
	preview := SharedPreview{
		URL: link.URL(), Host: link.Host(), Name: details.Name, Author: details.Author, SourcePlatform: platform,
		Version: details.Version, FileCount: len(view.Files), SizeBytes: view.sizeBytes(), ImageCount: len(manifest.Images),
		HasDescription: details.Description != "", HasLicense: details.License != "", Existing: existing,
	}
	if manifest.Cover == "" && len(manifest.Images) > 0 {
		manifest.Cover = manifest.Images[0]
	}
	if manifest.Cover != "" {
		// Without its picture the preview is still worth showing.
		content, failure := link.read(ctx, client, link.picture(manifest.Cover), maxPreviewCoverBytes, sharedCoverTimeout)
		if _, isPicture := imageExtension(content); failure == nil && isPicture {
			preview.Cover = "data:" + http.DetectContentType(content) + ";base64," + base64.StdEncoding.EncodeToString(content)
		}
	}
	return preview, nil
}

// ImportShared fetches the design behind a link and stores it.
func ImportShared(ctx context.Context, db *sql.DB, owner Owner, address string,
	progress func(step, label string, current, total int)) (int, Result, error) {

	link, ok := ParseSharedLink(address)
	if !ok {
		return 0, Result{}, errors.New("error.unsupported_url")
	}
	client := sharedClient()
	defer client.CloseIdleConnections()
	progress("fetching_metadata", "", 0, 0)
	view, failure := link.view(ctx, client)
	if failure != nil {
		return 0, Result{}, failure
	}
	manifest := view.manifest()
	result, platform, sourceURL := sharedDetails(manifest)
	if failure := refuseKnown(db, owner.ID, platform, result.SourceID, sourceURL); failure != nil {
		return 0, Result{}, failure
	}

	directory, failure := makeTempDir(ctx, owner.Layout)
	if failure != nil {
		return 0, Result{}, failure
	}
	for index, file := range view.Files {
		progress("downloading_files", file.Filename, index+1, len(view.Files))
		destination := filepath.Join(directory, fmt.Sprintf("file_%d", index))
		failure := link.download(ctx, client, file, destination)
		if errors.Is(failure, ErrShareGone) {
			// Listed, but the other server has lost it. Asking again changes nothing.
			result.Missing = append(result.Missing, file.name())
			continue
		}
		if failure != nil {
			return 0, Result{}, failure
		}
		result.Files = append(result.Files, DownloadedFile{TempPath: destination, Name: file.name()})
	}
	if len(result.Files) == 0 {
		return 0, Result{}, errors.New("error.no_files")
	}

	staged := map[string]string{}
	picture := func(path string) string {
		if done, ok := staged[path]; ok {
			return done
		}
		staged[path] = ""
		// A picture that does not arrive is no reason to do without the design.
		if content, failure := link.read(ctx, client, link.picture(path), maxSharedImageBytes, downloadTimeout); failure == nil {
			staged[path] = stagePictureBytes(directory, content, len(staged))
		}
		return staged[path]
	}
	for index, path := range manifest.Images {
		progress("downloading_images", "", index+1, len(manifest.Images))
		if _, done := staged[path]; done {
			continue
		}
		if stored := picture(path); stored != "" {
			result.AllImages = append(result.AllImages, stored)
		}
	}
	if manifest.Cover != "" {
		result.CoverPath = picture(manifest.Cover)
	}

	if failure := activity.Commit(ctx); failure != nil {
		return 0, Result{}, failure
	}
	designID, failure := saveShared(db, owner, platform, sourceURL, result)
	return designID, result, failure
}

// download writes one file to disk. It has to have the size the other server
// announced: a shorter one was cut off, and a longer one is not taken in.
func (link SharedLink) download(ctx context.Context, client *http.Client, file sharedFile, destination string) error {
	limit := downloadTimeout + time.Duration(file.SizeBytes/slowestTransfer)*time.Second
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	ctx, stop := activity.Watch(ctx, transferIdle, errTransferIdle)
	defer stop()
	response, failure := link.open(ctx, client, fmt.Sprintf("%s/files/%d", link.api(), file.ID))
	if failure != nil {
		return failure
	}
	defer response.Body.Close()
	output, failure := os.Create(destination)
	if failure != nil {
		return failure
	}
	written, copyFailure := io.Copy(output, io.LimitReader(activity.Reader(ctx, response.Body), file.SizeBytes+1))
	closeFailure := output.Close()
	if closeFailure != nil {
		return closeFailure
	}
	if copyFailure != nil || written != file.SizeBytes {
		return ErrShareUnreachable
	}
	return nil
}
