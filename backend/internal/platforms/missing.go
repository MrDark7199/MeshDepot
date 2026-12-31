package platforms

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"

	"meshdepot/internal/dbutil"
	"meshdepot/internal/logx"
)

// InterruptedError reports a download that brought some files before the
// platform stopped answering. What it brought is stored.
type InterruptedError struct{ Reason string }

func (interrupted *InterruptedError) Error() string { return interrupted.Reason }

// NoteMissing records which files of a design the platform lists and the current
// version does not have. An earlier copy kept by SaveSyncVersion counts as
// having it. The first time stays noted: the scheduler tries again soon, but not
// for ever.
func NoteMissing(db *sql.DB, designID int, missing []string) {
	var absent []string
	for _, name := range missing {
		var stored int
		path := sanitizeRel(name)
		if db.QueryRow(`SELECT COUNT(*) FROM design_file_entries dfe JOIN design_files df ON df.id = dfe.design_file_id
			WHERE df.design_id = ? AND df.is_current = 1 AND dfe.relative_path IN (?, ?)`,
			designID, path, asciiOnly.ReplaceAllString(path, "_")).Scan(&stored) == nil && stored == 0 {
			absent = append(absent, name)
		}
	}
	if len(absent) == 0 {
		dbutil.ExecLogged(db, "UPDATE designs SET missing_files = '', missing_since = NULL WHERE id = ? AND missing_files <> ''", designID)
		return
	}
	encoded, _ := json.Marshal(absent)
	dbutil.ExecLogged(db, "UPDATE designs SET missing_files = ?, missing_since = COALESCE(missing_since, CURRENT_TIMESTAMP) WHERE id = ?",
		string(encoded), designID)
}

// MissingFiles returns what NoteMissing recorded.
func MissingFiles(db *sql.DB, designID int) []string {
	var encoded string
	if failure := db.QueryRow("SELECT missing_files FROM designs WHERE id = ?", designID).Scan(&encoded); failure != nil {
		logx.Warnf("[missing] design %d could not be read: %v", designID, failure)
	}
	var missing []string
	_ = json.Unmarshal([]byte(encoded), &missing)
	return missing
}

// DescribeMissing is the sentence for a notification.
func DescribeMissing(missing []string) string {
	const named = 5
	list := strings.Join(missing[:min(named, len(missing))], ", ")
	if len(missing) > named {
		list += fmt.Sprintf(" and %d more", len(missing)-named)
	}
	return fmt.Sprintf("%d file(s) could not be loaded: %s", len(missing), list)
}
