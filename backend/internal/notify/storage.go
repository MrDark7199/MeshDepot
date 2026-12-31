package notify

// The warning a member gets when their own storage is filling up.
//
// It lives here rather than beside the download worker because two paths reach
// it now: a queued download, and an import handed over by the browser
// extension. A copy in each would drift, and this one is easy to get subtly
// wrong - see the comment on when it fires.

import (
	"database/sql"
	"errors"
	"fmt"

	"meshdepot/internal/coerce"
	"meshdepot/internal/dbutil"
	"meshdepot/internal/quota"
)

// StorageNearlyFull tells a member once their own storage crosses the
// warning threshold.
//
// Only on the crossing: the check runs after every download, and a notification
// on each one past 80% would turn the bell into a counter of downloads rather
// than a warning. The previous state is derived from the size just added, which
// is what makes "was below before" answerable without keeping a flag.
func StorageNearlyFull(database *sql.DB, userID int) {
	usage := quota.Of(database, userID)
	if !usage.NearlyFull() {
		return
	}
	var lastAdded int64
	database.QueryRow(`
		SELECT COALESCE(df.size_bytes, 0)
		FROM design_files df JOIN designs d ON d.id = df.design_id
		WHERE d.user_id = ? ORDER BY df.id DESC LIMIT 1`, userID).Scan(&lastAdded)
	before := quota.Usage{UsedBytes: usage.UsedBytes - lastAdded, LimitBytes: usage.LimitBytes}
	if before.NearlyFull() {
		return
	}
	User(database, userID, "user_storage_80",
		"Your storage is nearly full",
		fmt.Sprintf("%d%% of your storage quota is in use. Delete designs or versions you no longer need, or ask an administrator for more space.", usage.Percent()),
		nil)
}

const (
	serverWarnAtPercent = 80
	// Below the threshold by some margin, so a disk hovering around it does not warn
	// again and again.
	serverQuietBelowPercent = 75
	serverWarnedKey         = "server_storage_warned"
)

// ServerStorageNearlyFull tells the administrators once when the server's disk
// crosses the threshold, and again only after it had room in between.
func ServerStorageNearlyFull(database *sql.DB, free, total int64) {
	if total <= 0 {
		return
	}
	percent := int((total - free) * 100 / total)
	var warned string
	if failure := database.QueryRow("SELECT value FROM app_settings WHERE key = ?", serverWarnedKey).
		Scan(&warned); failure != nil && !errors.Is(failure, sql.ErrNoRows) {
		return
	}
	mark := func(value string) bool {
		_, failure := database.Exec(`INSERT INTO app_settings (key, value) VALUES (?, ?)
			ON CONFLICT (key) DO UPDATE SET value = excluded.value`, serverWarnedKey, value)
		return failure == nil
	}
	if warned == "1" {
		if percent < serverQuietBelowPercent {
			mark("0")
		}
		return
	}
	// Marked first: a warning lost is better than one every ten minutes.
	if percent < serverWarnAtPercent || !mark("1") {
		return
	}
	administrators, failure := dbutil.QueryMaps(database, "SELECT id FROM users WHERE admin = 1 AND state = 'active'")
	if failure != nil {
		return
	}
	for _, administrator := range administrators {
		User(database, coerce.Int(administrator["id"]), "storage_80", "The server's storage is nearly full",
			fmt.Sprintf("%d%% of the disk MeshDepot stores its data on is in use.", percent), nil)
	}
}
