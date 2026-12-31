package platforms

// Designs handed from one MeshDepot to another.
//
// They travel in two ways. A package is a ZIP with the files, the pictures and a
// design.json, saved on the share page and uploaded here. A share link is asked
// directly: this server reads the public view behind it and fetches what it
// lists, which also works for servers that do not know packages yet.
//
// Both end in SaveShared, and both carry what a stranger wrote. Everything is
// checked again here: names, sizes, addresses and picture formats.

import (
	"database/sql"
	"errors"
	"net/url"
	"regexp"
	"strings"

	"meshdepot/internal/dbutil"
)

const (
	// PackageFormat is the version of design.json written here. Raise it only when
	// an older server would import something wrong; it refuses a higher one.
	PackageFormat = 1

	PackageManifestName = "design.json"
	PackageFilesFolder  = "files"
	PackageImagesFolder = "images"
	PackageExtension    = ".meshdepot.zip"
)

// PackageManifest is the design.json of a package.
type PackageManifest struct {
	Format           int    `json:"format"`
	Name             string `json:"name"`
	Description      string `json:"description,omitempty"`
	Author           string `json:"author,omitempty"`
	SourceURL        string `json:"source_url,omitempty"`
	SourcePlatform   string `json:"source_platform,omitempty"`
	SourceID         string `json:"source_id,omitempty"`
	Category         string `json:"category,omitempty"`
	License          string `json:"license,omitempty"`
	PrintTimeMinutes int    `json:"print_time_minutes,omitempty"`
	Version          string `json:"version,omitempty"`
	// Images are the paths of the pictures in the package, in their order. Cover is
	// the title picture, usually one of them.
	Images []string `json:"images"`
	Cover  string   `json:"cover,omitempty"`
}

var (
	ErrPackageInvalid = errors.New("error.package_invalid")
	ErrPackageTooNew  = errors.New("error.package_too_new")
)

// Bounds for what a stranger's design may put into the library as text.
const (
	maxSharedNameRunes  = 255
	maxSharedFieldRunes = 255
	maxSharedTextRunes  = 200_000
	maxSharedURLLength  = 2048
	maxSharedPrintTime  = 1_000_000
	maxSharedImages     = 100
)

// importedVersion is what a version number has to look like to be taken over. It
// becomes a folder name and is sorted as a number.
var importedVersion = regexp.MustCompile(`^\d{1,5}(\.\d{1,3})?$`)

// sharedDetails turns the details of a stranger's design into a Result without
// files, and says where the design came from in the first place.
func sharedDetails(manifest PackageManifest) (result Result, platform, sourceURL string) {
	result = Result{
		Name:        shorten(manifest.Name, maxSharedNameRunes),
		Description: shorten(manifest.Description, maxSharedTextRunes),
		Author:      shorten(manifest.Author, maxSharedFieldRunes),
		Category:    shorten(manifest.Category, maxSharedFieldRunes),
		License:     shorten(manifest.License, maxSharedFieldRunes),
	}
	if result.Name == "" {
		result.Name = "Untitled"
	}
	if manifest.PrintTimeMinutes > 0 && manifest.PrintTimeMinutes <= maxSharedPrintTime {
		result.PrintTimeMinutes = manifest.PrintTimeMinutes
	}
	if importedVersion.MatchString(manifest.Version) {
		result.Version = manifest.Version
	}
	sourceURL = sharedSourceURL(manifest.SourceURL)
	// Derived from the address rather than believed: it decides which platform is
	// asked for updates later.
	platform = DetectPlatform(sourceURL)
	if platform == "" {
		platform = "manual"
	}
	// The id only counts when the address carries it, or a made-up one would keep
	// another design out of the library sync.
	if id := strings.TrimSpace(manifest.SourceID); platform != "manual" && id != "" && strings.Contains(sourceURL, id) {
		result.SourceID = id
	}
	return result, platform, sourceURL
}

// sharedSourceURL keeps web addresses only. It ends up in a link.
func sharedSourceURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if len(raw) > maxSharedURLLength {
		return ""
	}
	parsed, failure := url.Parse(raw)
	if failure != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" {
		return ""
	}
	return raw
}

func shorten(text string, limit int) string {
	text = strings.TrimSpace(strings.ToValidUTF8(text, ""))
	if runes := []rune(text); len(runes) > limit {
		return strings.TrimSpace(string(runes[:limit]))
	}
	return text
}

// ExistingDesign is a design of the library that comes from the same source.
type ExistingDesign struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// FindBySource looks for a design from the same source. Without a source there is
// nothing to compare, and nil is the answer.
func FindBySource(db dbutil.Querier, userID int, platform, sourceID, sourceURL string) (*ExistingDesign, error) {
	if sourceURL == "" {
		return nil, nil
	}
	var existing ExistingDesign
	failure := db.QueryRow(`SELECT public_id, name FROM designs WHERE user_id = ?
		AND (source_url = ? OR (? <> '' AND source_platform = ? AND source_id = ?)) LIMIT 1`,
		userID, sourceURL, sourceID, platform, sourceID).Scan(&existing.ID, &existing.Name)
	if errors.Is(failure, sql.ErrNoRows) {
		return nil, nil
	}
	if failure != nil {
		return nil, failure
	}
	return &existing, nil
}

// refuseKnown is the error for a design the library has already. Nothing is
// overwritten.
func refuseKnown(db *sql.DB, userID int, platform, sourceID, sourceURL string) error {
	existing, failure := FindBySource(db, userID, platform, sourceID, sourceURL)
	if failure != nil {
		return errors.New("error.server")
	}
	if existing != nil {
		return errors.New("error.duplicate_design:" + existing.Name)
	}
	return nil
}

// saveShared stores a design that arrived with its files and pictures.
func saveShared(db *sql.DB, owner Owner, platform, sourceURL string, result Result) (int, error) {
	if failure := refuseKnown(db, owner.ID, platform, result.SourceID, sourceURL); failure != nil {
		return 0, failure
	}
	// Importing by hand outranks an earlier "delete and keep it gone".
	LiftSyncExclusion(db, owner.ID, platform, result.SourceID, sourceURL)
	designID, failure := SaveDownload(db, owner, platform, sourceURL, result)
	if failure != nil {
		return 0, failure
	}
	NoteMissing(db, designID, result.Missing)
	return designID, nil
}
