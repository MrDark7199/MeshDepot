package platforms

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// The merge rule is the point of this path, so it is tested without a network:
// gaps are filled, existing values kept, and the description replaced only when
// the platform genuinely has more. Printables hands out a summary line to the
// page and the whole text to its API, which is what this is for.
func TestEnrichKeepsWhatTheBrowserFound(t *testing.T) {
	request := BrowserImportRequest{
		Name:        "From the page",
		Author:      "someone",
		Description: "A first sentence.",
		Tags:        []string{"page-tag"},
		CoverURL:    "https://example.invalid/cropped-for-sharing.png",
		ImageURLs:   []string{"https://example.invalid/thumbnail.png"},
	}
	public := PublicMeta{
		Name:        "From the API",
		Author:      "somebody else",
		Description: "A first sentence. And four paragraphs more, which the page never showed.",
		Tags:        []string{"api-tag"},
		ImageURLs:   []string{"https://example.invalid/from-api.png"},
	}
	mergePublicMetadata(&request, public)

	if request.Name != "From the page" || request.Author != "someone" {
		t.Fatalf("an existing value was overwritten: %q / %q", request.Name, request.Author)
	}
	if len(request.Tags) != 1 || request.Tags[0] != "page-tag" {
		t.Fatalf("tags were replaced: %v", request.Tags)
	}
	if request.Description != public.Description {
		t.Fatalf("the longer description did not win: %q", request.Description)
	}
	// The page's pictures are smaller copies of the same ones.
	if got := pictureURLs(request); !slices.Equal(got, public.ImageURLs) {
		t.Fatalf("only the originals should be left, got %v", got)
	}
}

func TestPagePicturesStayWhenThePlatformNamesNone(t *testing.T) {
	request := BrowserImportRequest{
		CoverURL:  "https://example.invalid/a.png",
		ImageURLs: []string{"https://example.invalid/a.png", "https://example.invalid/b.png"},
	}
	mergePublicMetadata(&request, PublicMeta{Name: "Spool Bot"})
	if got := pictureURLs(request); !slices.Equal(got, []string{"https://example.invalid/a.png", "https://example.invalid/b.png"}) {
		t.Fatalf("the page's pictures were lost: %v", got)
	}
}

// The other direction: nothing read from the page, everything from the platform.
func TestEnrichFillsEveryGap(t *testing.T) {
	request := BrowserImportRequest{}
	public := PublicMeta{
		Name: "Spool Bot", Author: "mantisrobot",
		Description: "The whole text.", Tags: []string{"robot"},
		ImageURLs: []string{"https://example.invalid/a.png"},
	}
	mergePublicMetadata(&request, public)

	if request.Name != "Spool Bot" || request.Author != "mantisrobot" ||
		request.Description != "The whole text." || len(request.Tags) != 1 || len(request.ImageURLs) != 1 {
		t.Fatalf("a gap was left unfilled: %+v", request)
	}
}

// A shorter answer must not cost the description the browser already had.
func TestEnrichNeverShortensTheDescription(t *testing.T) {
	request := BrowserImportRequest{Description: "A long description read straight from the page."}
	mergePublicMetadata(&request, PublicMeta{Description: "Short."})

	if request.Description != "A long description read straight from the page." {
		t.Fatalf("the longer description was replaced by a shorter one: %q", request.Description)
	}
}

// A platform lists everything the designer uploaded. The instructions belong to
// the design, the photos do not.
func TestPreferPrintableKeepsPartsAndInstructions(t *testing.T) {
	chosen := preferPrintable([]BrowserImportFile{
		{Name: "Instructions.PDF", URL: "https://example.invalid/brochure.pdf"},
		{Name: "body.stl", URL: "https://example.invalid/body.stl"},
		{Name: "photo.jpg", URL: "https://example.invalid/photo.jpg"},
		{Name: "case.3mf", URL: "https://example.invalid/case.3mf"},
	})
	if len(chosen) != 3 || chosen[0].Name != "Instructions.PDF" || chosen[1].Name != "body.stl" || chosen[2].Name != "case.3mf" {
		t.Fatalf("expected the instructions and the two models, got %+v", chosen)
	}
}

// Without a name from the client - Chrome does not know one when it reports a
// download - the address carries it instead.
func TestPreferPrintableFallsBackToTheAddress(t *testing.T) {
	chosen := preferPrintable([]BrowserImportFile{
		{URL: "https://example.invalid/files/photo.jpg"},
		{URL: "https://example.invalid/files/bracket.stl?signature=abc"},
	})
	if len(chosen) != 1 || chosen[0].URL != "https://example.invalid/files/bracket.stl?signature=abc" {
		t.Fatalf("expected the model judged by its address, got %+v", chosen)
	}
}

// Nothing recognisable means nothing is dropped. A Printables download is one
// archive with no printable extension of its own, and a design whose files are
// named unusually should still arrive whole.
func TestPreferPrintableKeepsEverythingWhenNothingMatches(t *testing.T) {
	entries := []BrowserImportFile{
		{Name: "all-files.zip", URL: "https://example.invalid/all.zip"},
		{Name: "notes.txt", URL: "https://example.invalid/notes.txt"},
	}
	if chosen := preferPrintable(entries); len(chosen) != 2 {
		t.Fatalf("expected both kept, got %+v", chosen)
	}
}

func TestGeneratedPDFIsDroppedOnceTheRealOnesAreFound(t *testing.T) {
	const part, manual, summary = "body.stl", "manual.pdf", "lamp.pdf"
	sizes := map[string]int{part: 300, manual: 200, summary: 100}
	cases := []struct {
		name     string
		files    []string
		uploaded []int64
		want     []string
	}{
		{"nothing uploaded, so it is the summary", []string{part, summary}, nil, []string{part}},
		{"instructions and summary", []string{part, manual, summary}, []int64{200}, []string{part, manual}},
		{"one of the uploads not recognised", []string{part, manual, summary}, []int64{200, 999}, []string{part, manual, summary}},
		{"nothing but a PDF", []string{summary}, nil, []string{summary}},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			var files []DownloadedFile
			for _, name := range testCase.files {
				path := filepath.Join(t.TempDir(), name)
				if failure := os.WriteFile(path, make([]byte, sizes[name]), 0o644); failure != nil {
					t.Fatal(failure)
				}
				files = append(files, DownloadedFile{TempPath: path, Name: name})
			}
			var got []string
			for _, file := range dropGeneratedPDF(files, testCase.uploaded) {
				got = append(got, file.Name)
			}
			if !slices.Equal(got, testCase.want) {
				t.Errorf("kept %q, want %q", got, testCase.want)
			}
		})
	}
}
