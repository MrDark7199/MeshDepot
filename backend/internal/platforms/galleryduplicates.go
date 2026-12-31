package platforms

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"
	"strings"

	"meshdepot/internal/dbutil"
	"meshdepot/internal/logx"
	"meshdepot/internal/storage"
)

type galleryImage struct {
	id, sortOrder int
	path          string
	isCover       bool
}

// galleryOf returns the images of a design in the order the gallery shows them.
func galleryOf(db dbutil.Querier, designID int) []galleryImage {
	rows, failure := db.Query(
		"SELECT id, path, sort_order, is_cover FROM design_images WHERE design_id=? ORDER BY sort_order ASC, created_at ASC, id ASC", designID)
	if failure != nil {
		logx.Errorf("[images] design %d: gallery not readable: %v", designID, failure)
		return nil
	}
	defer rows.Close()
	var images []galleryImage
	for rows.Next() {
		var image galleryImage
		if rows.Scan(&image.id, &image.path, &image.sortOrder, &image.isCover) == nil {
			images = append(images, image)
		}
	}
	return images
}

// fileHash identifies a file by its content, or is "" when it cannot be read.
func fileHash(path string) string {
	file, failure := os.Open(path)
	if failure != nil {
		return ""
	}
	defer file.Close()
	hasher := sha256.New()
	if _, failure := io.Copy(hasher, file); failure != nil {
		return ""
	}
	return hex.EncodeToString(hasher.Sum(nil))
}

// isDownloadedImage tells an image a platform delivered from one its owner
// uploaded. The two are stored side by side and differ only in the file name, see
// storeImageWith and the upload handler.
func isDownloadedImage(path string) bool {
	return strings.HasPrefix(filepath.Base(path), "cover_")
}

// RemoveDuplicateImages takes the copies out of the galleries that update checks
// filled with the same pictures over and over, before AddImages compared content.
//
// Only downloaded images are considered, and only when another downloaded image of
// the same design holds exactly the same bytes. Of each set one stays: the cover if
// it is among them, otherwise the first. Runs on every start; without two files of
// equal size in a design nothing is read.
func RemoveDuplicateImages(db *sql.DB, layout storage.Layout) {
	rows, failure := db.Query("SELECT design_id FROM design_images GROUP BY design_id HAVING COUNT(*) > 1")
	if failure != nil {
		logx.Errorf("[images] looking for duplicates: %v", failure)
		return
	}
	var designIDs []int
	for rows.Next() {
		var designID int
		if rows.Scan(&designID) == nil {
			designIDs = append(designIDs, designID)
		}
	}
	rows.Close()

	removed := 0
	for _, designID := range designIDs {
		removed += removeDuplicateImagesOf(db, layout, designID)
	}
	if removed > 0 {
		logx.Infof("[images] removed %d duplicate gallery images", removed)
	}
}

func removeDuplicateImagesOf(db *sql.DB, layout storage.Layout, designID int) int {
	bySize := map[int64][]galleryImage{}
	for _, image := range galleryOf(db, designID) {
		if !isDownloadedImage(image.path) {
			continue
		}
		if fileInfo, failure := os.Stat(layout.Abs(image.path)); failure == nil {
			bySize[fileInfo.Size()] = append(bySize[fileInfo.Size()], image)
		}
	}
	var cover sql.NullString
	_ = db.QueryRow("SELECT cover_path FROM designs WHERE id=?", designID).Scan(&cover)

	removed := 0
	for _, sameSize := range bySize {
		if len(sameSize) < 2 {
			continue
		}
		byContent := map[string][]galleryImage{}
		for _, image := range sameSize {
			if hash := fileHash(layout.Abs(image.path)); hash != "" {
				byContent[hash] = append(byContent[hash], image)
			}
		}
		for _, copies := range byContent {
			if len(copies) > 1 {
				removed += keepOneImage(db, layout, copies, cover.String)
			}
		}
	}
	return removed
}

func keepOneImage(db *sql.DB, layout storage.Layout, copies []galleryImage, cover string) int {
	kept := copies[0]
	for _, image := range copies {
		if image.isCover {
			kept = image
		}
	}
	// The path the design itself names wins over the marker: losing that file would
	// leave the design without a picture.
	for _, image := range copies {
		if image.path == cover {
			kept = image
		}
	}
	if kept.sortOrder != copies[0].sortOrder {
		dbutil.ExecLogged(db, "UPDATE design_images SET sort_order=? WHERE id=?", copies[0].sortOrder, kept.id)
	}
	removed := 0
	for _, image := range copies {
		if image.id == kept.id {
			continue
		}
		if image.isCover {
			dbutil.ExecLogged(db, "UPDATE design_images SET is_cover=1 WHERE id=?", kept.id)
		}
		if _, failure := db.Exec("DELETE FROM design_images WHERE id=?", image.id); failure != nil {
			logx.Errorf("[images] duplicate %d not removed: %v", image.id, failure)
			continue
		}
		removed++
		// A row pointing at the same file, in this design or another, still needs it.
		var used int
		if db.QueryRow("SELECT (SELECT COUNT(*) FROM design_images WHERE path=?) + (SELECT COUNT(*) FROM designs WHERE cover_path=?)",
			image.path, image.path).Scan(&used) != nil || used > 0 {
			continue
		}
		if absolute := layout.Abs(image.path); layout.Contains(absolute) {
			_ = os.Remove(absolute)
		}
	}
	return removed
}
