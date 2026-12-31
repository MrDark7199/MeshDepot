package worker

import (
	"context"
	"testing"
	"time"

	"meshdepot/internal/activity"
	"meshdepot/internal/platforms"
)

func shorten(t *testing.T, stall time.Duration) {
	previousStall, previousGrace := stallTimeout, abortGrace
	stallTimeout, abortGrace = stall, time.Second
	t.Cleanup(func() { stallTimeout, abortGrace = previousStall, previousGrace })
}

// Cancelling reaches the download, and nothing is reported about it.
func TestCancelStopsTheDownload(t *testing.T) {
	database := newTestDB(t)
	id := enqueue(t, database, "printables")
	var queueWorker *QueueWorker
	var committed error
	queueWorker = NewQueueWorker(database, func(ctx context.Context, job Job) (int, error) {
		database.Exec("DELETE FROM job_queue WHERE id = ?", job.ID)
		queueWorker.Cancel(job.ID)
		select {
		case <-ctx.Done():
		case <-time.After(5 * time.Second):
			t.Error("the download was not cancelled")
		}
		committed = activity.Commit(ctx)
		return 0, committed
	}, func(string) int { return 0 })
	queueWorker.RunOnce()

	if committed == nil {
		t.Fatal("a cancelled download may still store its files")
	}
	var rows, notifications int
	database.QueryRow("SELECT COUNT(*) FROM job_queue WHERE id = ?", id).Scan(&rows)
	database.QueryRow("SELECT COUNT(*) FROM notifications").Scan(&notifications)
	if rows != 0 || notifications != 0 {
		t.Fatalf("%d rows and %d notifications are left", rows, notifications)
	}
}

// Slow is fine, silent is not.
func TestOnlyASilentDownloadCountsAsHanging(t *testing.T) {
	shorten(t, 200*time.Millisecond)
	database := newTestDB(t)
	id := enqueue(t, database, "printables")
	slow := true
	queueWorker := NewQueueWorker(database, func(ctx context.Context, job Job) (int, error) {
		if !slow {
			<-ctx.Done()
			return 0, ctx.Err()
		}
		for range 10 {
			time.Sleep(50 * time.Millisecond)
			activity.Touch(ctx)
		}
		return 1, activity.Commit(ctx)
	}, func(string) int { return 0 })
	queueWorker.RunOnce()
	if status, _, _ := statusOf(t, database, id); status != "done" {
		t.Fatalf("the slow download ended as %s", status)
	}

	slow = false
	id = enqueue(t, database, "thangs")
	queueWorker.RunOnce()
	if status, retry, _ := statusOf(t, database, id); status != "pending" || retry != 1 {
		t.Fatalf("the silent download ended as %s/%d", status, retry)
	}
}

// A job this process works on is not reset, however old it is.
func TestResetStuckLeavesTheOwnJobsAlone(t *testing.T) {
	database := newTestDB(t)
	id := enqueue(t, database, "printables")
	database.Exec("UPDATE job_queue SET status = 'running', started_at = datetime('now', '-2 hours')")
	queueWorker := NewQueueWorker(database, nil, nil)
	queueWorker.setRunning(id, context.Background())
	queueWorker.ResetStuck()
	if status, _, _ := statusOf(t, database, id); status != "running" {
		t.Fatalf("the job was set to %s", status)
	}
	queueWorker.setRunning(id, nil)
	queueWorker.ResetStuck()
	if status, _, _ := statusOf(t, database, id); status != "pending" {
		t.Fatalf("the abandoned job is %s", status)
	}
}

// The files that came are kept, and the platform still gets its pause.
func TestAnInterruptedDownloadIsDoneAndPausesThePlatform(t *testing.T) {
	database := newTestDB(t)
	id := enqueue(t, database, "makerworld")
	database.Exec("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('queue_block_threshold', '1')")
	queueWorker := NewQueueWorker(database, func(context.Context, Job) (int, error) {
		return 1, &platforms.InterruptedError{Reason: "error.makerworld_captcha:stopped"}
	}, func(string) int { return 0 })
	queueWorker.RunOnce()
	if status, _, _ := statusOf(t, database, id); status != "done" {
		t.Fatalf("the job is %s", status)
	}
	var until string
	database.QueryRow("SELECT value FROM app_settings WHERE key = 'queue_block_until_makerworld'").Scan(&until)
	if until == "" {
		t.Fatal("the platform goes on")
	}
}
