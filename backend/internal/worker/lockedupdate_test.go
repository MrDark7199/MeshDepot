package worker

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"meshdepot/internal/platforms"
)

func runLocked(t *testing.T, database *sql.DB, key string) {
	t.Helper()
	NewQueueWorker(database, func(context.Context, Job) (int, error) {
		return 0, platforms.FilesError("%s:Printables says no.", key)
	}, func(string) int { return 0 }).RunOnce()
}

func countNotifications(t *testing.T, database *sql.DB, notificationType string) int {
	t.Helper()
	var count int
	if failure := database.QueryRow("SELECT COUNT(*) FROM notifications WHERE type=?", notificationType).Scan(&count); failure != nil {
		t.Fatal(failure)
	}
	return count
}

func TestLockedSourceLeavesTheDesignAloneAndTellsTheBell(t *testing.T) {
	database := newTestDB(t)
	id := enqueueUpdate(t, database, 7, "printables", false)
	runLocked(t, database, platforms.PrintablesRequiresPurchase)

	if status, _, _ := statusOf(t, database, id); status != "done" {
		t.Errorf("an update check on a locked source must not show as failed, got %s", status)
	}
	var message string
	database.QueryRow("SELECT COALESCE(error_msg, '') FROM job_queue WHERE id=?", id).Scan(&message)
	if !platforms.SourceLocked(message) {
		t.Errorf("the reason must stay on the job, got %q", message)
	}
	if countNotifications(t, database, "sync_update") != 1 || countNotifications(t, database, "download_failed") != 0 {
		t.Error("expected exactly one note and no failure in the bell")
	}
}

func TestScheduledCheckReportsALockOnlyOnce(t *testing.T) {
	database := newTestDB(t)
	for run := 0; run < 3; run++ {
		enqueueUpdate(t, database, 7, "printables", true)
		runLocked(t, database, platforms.PrintablesRequiresPurchase)
	}
	if count := countNotifications(t, database, "sync_update"); count != 1 {
		t.Errorf("expected one note for three scheduled checks, got %d", count)
	}

	enqueueUpdate(t, database, 7, "printables", false)
	runLocked(t, database, platforms.PrintablesRequiresPurchase)
	if count := countNotifications(t, database, "sync_update"); count != 2 {
		t.Errorf("a check somebody asked for must be answered, got %d notes", count)
	}
}

func TestLockIsReportedAgainAfterItWasLifted(t *testing.T) {
	database := newTestDB(t)
	enqueueUpdate(t, database, 7, "printables", true)
	runLocked(t, database, platforms.PrintablesRequiresPurchase)
	enqueueUpdate(t, database, 7, "printables", true)
	NewQueueWorker(database, func(context.Context, Job) (int, error) { return 7, nil }, func(string) int { return 0 }).RunOnce()
	enqueueUpdate(t, database, 7, "printables", true)
	runLocked(t, database, platforms.PrintablesRequiresPurchase)
	if count := countNotifications(t, database, "sync_update"); count != 2 {
		t.Errorf("expected a second note after the lock came back, got %d", count)
	}
}

func TestUnpaidImportAndOrdinaryUpdateFailureStillFail(t *testing.T) {
	database := newTestDB(t)
	imported := enqueue(t, database, "printables")
	runLocked(t, database, platforms.PrintablesRequiresPurchase)
	if status, retry, _ := statusOf(t, database, imported); status != "failed" || retry != 0 {
		t.Errorf("an unpaid import must fail at once, got %s/%d", status, retry)
	}

	update := enqueueUpdate(t, database, 7, "printables", false)
	NewQueueWorker(database, func(context.Context, Job) (int, error) {
		return 0, errors.New("error.printables_no_files:nothing")
	}, func(string) int { return 0 }).RunOnce()
	if status, _, _ := statusOf(t, database, update); status != "failed" {
		t.Errorf("an ordinary failure must stay one, got %s", status)
	}
}
