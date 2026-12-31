package platforms

// Typed download error with phase marking. The worker (RunOnce) uses the phase
// to write a precise log line when a job fails: "no metadata" (model info not
// found) vs. "files failed" (model found, but no download succeeded).

import (
	"fmt"
	"slices"
	"strings"
)

// lockedErrors are the answers of a platform that is reachable but keeps the
// model from the account. For a design already in the library that is no failure.
var lockedErrors = []string{
	PrintablesRequiresPurchase, PrintablesUnavailable,
	Cults3DRequiresPurchase,
	MyMiniFactoryRequiresPurchase, MyMiniFactoryUnavailable,
	ThingiverseUnavailable,
}

// goneErrors are the ones among them that say the model itself is gone.
var goneErrors = []string{PrintablesUnavailable, MyMiniFactoryUnavailable, ThingiverseUnavailable}

// SourceGone reports whether the platform answered that it no longer has the
// model. A missing answer never counts.
func SourceGone(message string) bool {
	return slices.ContainsFunc(goneErrors, func(key string) bool { return strings.HasPrefix(message, key) })
}

// SourceLocked reports whether an error message means that the source is closed
// to this account, rather than that something went wrong on the way.
func SourceLocked(message string) bool {
	for _, key := range lockedErrors {
		if strings.HasPrefix(message, key) {
			return true
		}
	}
	return false
}

// FailStage marks in which phase of Download() the error occurred.
type FailStage int

const (
	// StageOther: everything else (URL parse, missing credentials/token …).
	StageOther FailStage = iota
	// StageMetadata: model info (name, description, file list) could not be
	// loaded at all - nothing was found.
	StageMetadata
	// StageFiles: metadata OK, but not a single file could be loaded.
	StageFiles
)

// DownloadError additionally carries the failure phase. Error() returns the
// inner string unchanged so that i18n keys (e.g. error.printables_no_files) and
// the permanence/frontend classification keep working as before.
type DownloadError struct {
	Stage FailStage
	Err   error
}

func (downloadError *DownloadError) Error() string { return downloadError.Err.Error() }
func (downloadError *DownloadError) Unwrap() error { return downloadError.Err }

// MetadataError marks an error of the metadata phase (situation 2).
func MetadataError(format string, args ...any) error {
	return &DownloadError{Stage: StageMetadata, Err: fmt.Errorf(format, args...)}
}

// FilesError marks an error of the file phase (situation 1).
func FilesError(format string, args ...any) error {
	return &DownloadError{Stage: StageFiles, Err: fmt.Errorf(format, args...)}
}
