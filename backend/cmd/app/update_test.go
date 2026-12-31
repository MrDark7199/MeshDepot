package main

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"meshdepot/internal/activity"
	"meshdepot/internal/config"
	"meshdepot/internal/db"
	"meshdepot/internal/platforms"
	"meshdepot/internal/publicid"
	"meshdepot/internal/worker"
)

type fakePlatform struct {
	result  platforms.Result
	failure error
	asked   int
	during  func(context.Context)
}

func (platform *fakePlatform) Download(context.Context, string, platforms.Owner, func(string, string, int, int)) (platforms.Result, error) {
	platform.asked++
	return platform.result, platform.failure
}

func newUpdate(t *testing.T) (*sql.DB, *fakePlatform, func() error) {
	t.Helper()
	database, failure := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if failure != nil {
		t.Fatal(failure)
	}
	t.Cleanup(func() { database.Close() })
	if failure := db.InitSchema(database); failure != nil {
		t.Fatal(failure)
	}
	owner := publicid.New()
	database.Exec("DELETE FROM users")
	if _, failure := database.Exec("INSERT INTO users (id, email, hash, name, state, public_id) VALUES (1, 'a@example.org', 'x', 'ada', 'active', ?)", owner); failure != nil {
		t.Fatal(failure)
	}
	if _, failure := database.Exec(`INSERT INTO designs (id, user_id, public_id, name, description, author, source_url, source_platform)
		VALUES (1, 1, ?, 'Holder', 'Old text', 'ada', 'https://www.thingiverse.com/thing:42', 'thingiverse')`, publicid.New()); failure != nil {
		t.Fatal(failure)
	}
	platform := &fakePlatform{}
	process := updateProcess(database, config.Config{BasePathData: t.TempDir()}, platforms.Registry{"thingiverse": platform})
	return database, platform, func() error {
		ctx, stop := activity.Watch(context.Background(), time.Minute, errors.New("stalled"))
		defer stop()
		if platform.during != nil {
			platform.during(ctx)
		}
		file := filepath.Join(t.TempDir(), "part.stl")
		os.WriteFile(file, []byte("solid part"), 0o644)
		platform.result.Files = []platforms.DownloadedFile{{TempPath: file, Name: "part.stl"}}
		return process(ctx, worker.Job{DesignID: 1, UserID: 1, UserPublicID: owner, Platform: "thingiverse"})
	}
}

func text(t *testing.T, database *sql.DB, query string) string {
	t.Helper()
	var value string
	if failure := database.QueryRow(query).Scan(&value); failure != nil {
		t.Fatal(failure)
	}
	return value
}

func TestAnUpdateKeepsWhatTheOwnerWrote(t *testing.T) {
	database, platform, update := newUpdate(t)
	fields := "SELECT name || '|' || description || '|' || author FROM designs"

	platform.result = platforms.Result{Name: "Holder", Description: "New text", Author: "grace"}
	if failure := update(); failure != nil {
		t.Fatal(failure)
	}
	if got := text(t, database, fields); got != "Holder|New text|grace" {
		t.Fatalf("the refresh left %q", got)
	}

	platform.result = platforms.Result{Name: "Holder"}
	if failure := update(); failure != nil {
		t.Fatal(failure)
	}
	if got := text(t, database, fields); got != "Holder|New text|grace" {
		t.Fatalf("an answer with gaps left %q", got)
	}

	database.Exec("UPDATE designs SET description = 'Mine', edited_fields = 'description'")
	platform.result = platforms.Result{Name: "Holder", Description: "Newer text", Author: "linus"}
	if failure := update(); failure != nil {
		t.Fatal(failure)
	}
	if got := text(t, database, fields); got != "Holder|Mine|linus" {
		t.Fatalf("after an edit by hand the refresh left %q", got)
	}
}

func TestAnUpdateNotesThatTheSourceIsGone(t *testing.T) {
	database, platform, update := newUpdate(t)
	gone := func() string { return text(t, database, "SELECT source_deleted FROM designs") }

	platform.failure = errors.New("no answer")
	update()
	if gone() != "0" {
		t.Fatal("a missing answer was taken for a deleted model")
	}
	platform.failure = errors.New(platforms.ThingiverseUnavailable + ":gone")
	update()
	if gone() != "1" {
		t.Fatal("the deleted model was not noted")
	}
	platform.failure = nil
	if failure := update(); failure != nil {
		t.Fatal(failure)
	}
	if gone() != "0" {
		t.Fatal("the model is back, but still noted as gone")
	}
}

func TestAnUpdateStopsAtTheStorageLimit(t *testing.T) {
	database, platform, update := newUpdate(t)
	database.Exec("UPDATE users SET storage_quota_bytes = 10")
	database.Exec("INSERT INTO design_files (design_id, filename, path, size_bytes) VALUES (1, 'a', 'a', 10)")

	failure := update()
	if failure == nil || !strings.HasPrefix(failure.Error(), "error.storage_quota_exceeded") || platform.asked != 0 {
		t.Fatalf("the update answered %v after %d requests", failure, platform.asked)
	}
}

// Files the platform did not hand out are noted until a check brings them, and
// a cancelled check stores nothing.
func TestAnUpdateNotesMissingFiles(t *testing.T) {
	database, platform, update := newUpdate(t)
	missing := func() string {
		return text(t, database, "SELECT missing_files || '|' || (missing_since IS NOT NULL) FROM designs")
	}

	platform.result = platforms.Result{Missing: []string{"part.stl", "lid.stl"}, Interrupted: "error.makerworld_captcha"}
	var interrupted *platforms.InterruptedError
	if failure := update(); !errors.As(failure, &interrupted) {
		t.Fatalf("the interruption was reported as %v", failure)
	}
	if missing() != `["lid.stl"]|1` {
		t.Fatalf("%s is noted", missing())
	}
	if body := text(t, database, "SELECT body FROM notifications WHERE type = 'sync_update'"); !strings.Contains(body, "1 file(s) could not be loaded: lid.stl") {
		t.Fatalf("the notification says %q", body)
	}

	platform.result = platforms.Result{}
	if failure := update(); failure != nil {
		t.Fatal(failure)
	}
	if missing() != "|0" {
		t.Fatalf("%s is still noted", missing())
	}
}

func TestACancelledUpdateStoresNothing(t *testing.T) {
	database, platform, update := newUpdate(t)
	cancelled := errors.New("cancelled")
	platform.result = platforms.Result{Description: "New text"}
	platform.during = func(ctx context.Context) { activity.Cancel(ctx, cancelled) }

	if failure := update(); !errors.Is(failure, cancelled) {
		t.Fatalf("the update answered %v", failure)
	}
	if got := text(t, database, "SELECT description || (SELECT COUNT(*) FROM design_files) FROM designs"); got != "Old text0" {
		t.Fatalf("the cancelled update left %q", got)
	}
}
