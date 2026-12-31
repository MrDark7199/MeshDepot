package platforms

import (
	"context"
	"database/sql"
	"os"

	"meshdepot/internal/logx"
	"meshdepot/internal/printmeta"
	"meshdepot/internal/storage"
)

// FillPrintDetails reads the settings of the 3MF files that were stored before
// MeshDepot knew how. One without any is marked with an empty text, so the next
// start does not open it again.
func FillPrintDetails(ctx context.Context, database *sql.DB, layout storage.Layout) {
	type pendingFile struct {
		id             int
		filename, path string
	}
	filled, last := 0, 0
	for ctx.Err() == nil {
		rows, failure := database.Query(`SELECT id, filename, path FROM design_file_entries
			WHERE gcode_meta IS NULL AND filename LIKE '%.3mf' AND id > ? ORDER BY id LIMIT 200`, last)
		if failure != nil {
			logx.Warnf("[print-details] files could not be listed: %v", failure)
			return
		}
		var pending []pendingFile
		for rows.Next() {
			var file pendingFile
			if rows.Scan(&file.id, &file.filename, &file.path) == nil {
				pending = append(pending, file)
			}
		}
		rows.Close()
		if len(pending) == 0 {
			break
		}
		for _, file := range pending {
			if ctx.Err() != nil {
				return
			}
			last = file.id
			path := layout.Abs(file.path)
			// Not there at the moment is not the same as without settings.
			if _, failure := os.Stat(path); failure != nil {
				continue
			}
			details := printmeta.ExtractFileJSON(file.filename, path)
			if _, failure := database.Exec("UPDATE design_file_entries SET gcode_meta = ? WHERE id = ? AND gcode_meta IS NULL", details, file.id); failure != nil {
				logx.Warnf("[print-details] file %d could not be updated: %v", file.id, failure)
				continue
			}
			if details != "" {
				filled++
			}
		}
	}
	if filled > 0 {
		logx.Infof("[print-details] print settings read from %d stored 3MF files", filled)
	}
}
