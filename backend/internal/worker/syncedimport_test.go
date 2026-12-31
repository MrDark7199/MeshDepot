package worker

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"meshdepot/internal/jobqueue"
)

const syncedURL = "https://www.printables.com/model/5"

// syncAndRun is one library sync that meets the design, and the attempt after it.
func syncAndRun(t *testing.T, database *sql.DB, failure error) int {
	t.Helper()
	id, enqueueFailure := jobqueue.EnqueueSyncedImport(database, 1, syncedURL, "printables")
	if enqueueFailure != nil || id == 0 {
		t.Fatalf("the sync must queue the design, got %d with %v", id, enqueueFailure)
	}
	NewQueueWorker(database, func(context.Context, Job) (int, error) { return 7, failure }, func(string) int { return 0 }).RunOnce()
	return id
}

func TestSyncTriesAFailedDesignAgainWithoutReportingItAgain(t *testing.T) {
	database := newTestDB(t)
	unpaid := errors.New("error.printables_requires_purchase:Paid.")
	first := syncAndRun(t, database, unpaid)
	for run := 0; run < 2; run++ {
		if again := syncAndRun(t, database, unpaid); again != first {
			t.Errorf("expected the old entry %d, got %d", first, again)
		}
	}
	if status, _, _ := statusOf(t, database, first); status != "failed" {
		t.Errorf("the entry must stay visible as failed, got %s", status)
	}
	if count := countNotifications(t, database, "download_failed"); count != 1 {
		t.Errorf("expected one notification for three syncs, got %d", count)
	}
}

func TestDesignBoughtLaterLoadsOnTheNextSync(t *testing.T) {
	database := newTestDB(t)
	syncAndRun(t, database, errors.New("error.printables_requires_purchase:Paid."))
	id := syncAndRun(t, database, nil)
	if status, _, _ := statusOf(t, database, id); status != "done" {
		t.Errorf("expected the bought design to load, got %s", status)
	}
	if countNotifications(t, database, "download_done") != 1 {
		t.Error("a download that worked must be announced")
	}
}
