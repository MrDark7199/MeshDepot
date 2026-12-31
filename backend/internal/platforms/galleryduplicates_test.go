package platforms

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"

	"meshdepot/internal/db"
	"meshdepot/internal/storage"
)

func galleryFixture(t *testing.T) (*sql.DB, storage.Layout, Owner, int) {
	t.Helper()
	database, failure := db.Open(filepath.Join(t.TempDir(), "p.db"))
	if failure != nil {
		t.Fatal(failure)
	}
	t.Cleanup(func() { database.Close() })
	if failure := db.InitSchema(database); failure != nil {
		t.Fatal(failure)
	}
	layout := storage.New(t.TempDir())
	owner := Owner{ID: 1, Layout: layout.User("a3f1c8e94b2d7f0a5c6e1b8d4a9f2c37")}
	result, failure := database.Exec("INSERT INTO designs (user_id, name, source_platform) VALUES (1, 'Tensioner', 'printables')")
	if failure != nil {
		t.Fatal(failure)
	}
	insertedID, _ := result.LastInsertId()
	return database, layout, owner, int(insertedID)
}

func stageImage(t *testing.T, owner Owner, name, content string) string {
	t.Helper()
	path := filepath.Join(owner.Layout.Temp(), "images", name)
	if failure := storage.WriteFile(path, []byte(content)); failure != nil {
		t.Fatal(failure)
	}
	return path
}

func fileCount(t *testing.T, directory string) int {
	t.Helper()
	entries, _ := os.ReadDir(directory)
	return len(entries)
}

// Every check downloads the gallery again under new names; the same pictures must
// not be added a second time.
func TestAddImagesRecognisesPicturesItAlreadyHas(t *testing.T) {
	database, _, owner, designID := galleryFixture(t)
	for _, run := range []string{"1", "2", "3"} {
		AddImages(database, owner, designID, []string{
			stageImage(t, owner, "cover_"+run+"_0.png", "first"),
			stageImage(t, owner, "cover_"+run+"_1.png", "second"),
		})
	}
	AddImages(database, owner, designID, []string{stageImage(t, owner, "cover_4_0.png", "third")})

	if images := galleryOf(database, designID); len(images) != 3 {
		t.Fatalf("the gallery holds %d images, want 3", len(images))
	}
	if count := fileCount(t, owner.Layout.Pictures(designID)); count != 3 {
		t.Fatalf("%d files are stored, want 3", count)
	}
	if count := fileCount(t, filepath.Join(owner.Layout.Temp(), "images")); count != 0 {
		t.Fatalf("%d staged files were left behind", count)
	}
}

func TestRemoveDuplicateImagesKeepsCoverAndUploads(t *testing.T) {
	database, layout, owner, designID := galleryFixture(t)
	add := func(name, content string, sortOrder int) string {
		path := filepath.Join(owner.Layout.Pictures(designID), name)
		if failure := storage.WriteFile(path, []byte(content)); failure != nil {
			t.Fatal(failure)
		}
		database.Exec("INSERT INTO design_images (design_id, path, sort_order) VALUES (?, ?, ?)", designID, owner.Layout.Rel(path), sortOrder)
		return owner.Layout.Rel(path)
	}
	add("cover_1_0.png", "aaaa", 0)
	second := add("cover_1_1.png", "bbbb", 1)
	chosen := add("cover_2_0.png", "aaaa", 2)
	add("cover_2_1.png", "bbbb", 3)
	upload := add("img_1.png", "aaaa", 4)
	secondUpload := add("img_2.png", "aaaa", 5)
	database.Exec("UPDATE designs SET cover_path=? WHERE id=?", chosen, designID)
	database.Exec("UPDATE design_images SET is_cover=(path=?) WHERE design_id=?", chosen, designID)

	RemoveDuplicateImages(database, layout)
	RemoveDuplicateImages(database, layout)

	want := []string{chosen, second, upload, secondUpload}
	images := galleryOf(database, designID)
	if len(images) != len(want) {
		t.Fatalf("the gallery holds %d images, want %d", len(images), len(want))
	}
	for index, image := range images {
		if image.path != want[index] {
			t.Fatalf("image %d is %q, want %q", index, image.path, want[index])
		}
		if image.isCover != (image.path == chosen) {
			t.Fatalf("image %q has is_cover=%v", image.path, image.isCover)
		}
	}
	if count := fileCount(t, owner.Layout.Pictures(designID)); count != len(want) {
		t.Fatalf("%d files are left, want %d", count, len(want))
	}
}
