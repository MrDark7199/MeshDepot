package api

import (
	"errors"
	"net/http"

	"meshdepot/internal/httpx"
	"meshdepot/internal/quota"
)

// ParseMultipartForm's argument only caps how much of the form is buffered in
// memory - everything beyond it Go streams to disk, so a single POST could fill
// /data until the container dies. MaxBytesReader is what actually terminates an
// oversized request.
const (
	maxAvatarUpload = 8 << 20  // 8 MiB - profile pictures.
	maxImageUpload  = 32 << 20 // 32 MiB - design gallery images.
	maxModelUpload  = 2 << 30  // 2 GiB - model/G-code archives; generous on purpose.
)

// limitRequestBody must be called before anything reads the body; the limit takes
// effect at that read and surfaces there as an error - pass it to uploadError.
func limitRequestBody(responseWriter http.ResponseWriter, request *http.Request, limit int64) {
	request.Body = http.MaxBytesReader(responseWriter, request.Body, limit)
}

// requireStorage refuses to take in more for an account over its limit. A limit
// that could not be read is not a limit of zero: refuse for now rather than let
// something past it that nobody could check.
func (server *Server) requireStorage(responseWriter http.ResponseWriter, currentUserID int) bool {
	usage := quota.Of(server.DB, currentUserID)
	if usage.Unknown {
		httpx.Error(responseWriter, http.StatusServiceUnavailable, "error.storage_check_failed")
		return false
	}
	if usage.Exceeded() {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.storage_quota_exceeded")
		return false
	}
	return true
}

// bodyTooLarge reports whether failure came from the MaxBytesReader limit.
func bodyTooLarge(failure error) bool {
	var tooLarge *http.MaxBytesError
	return errors.As(failure, &tooLarge)
}

// uploadError answers 413 when the body exceeded the limit, otherwise the
// handler's own message.
func uploadError(responseWriter http.ResponseWriter, failure error, message string) {
	if bodyTooLarge(failure) {
		httpx.Error(responseWriter, http.StatusRequestEntityTooLarge, "error.upload_too_large")
		return
	}
	httpx.Error(responseWriter, http.StatusUnprocessableEntity, message)
}
