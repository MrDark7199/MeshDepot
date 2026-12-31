package api

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"meshdepot/internal/coerce"
	"meshdepot/internal/dateformat"
	"net/http"
	"net/mail"
	"os"
	"path/filepath"
	"strings"

	"meshdepot/internal/auth"
	"meshdepot/internal/dbutil"
	"meshdepot/internal/httpx"
	"meshdepot/internal/quota"
	"meshdepot/internal/storage"
)

// maxCustomCSSBytes leaves room for a pasted framework without letting the login
// payload grow without limit.
const maxCustomCSSBytes = 64 * 1024

// UsersSearch searches active users by name or email, at most 20. An empty query
// lists the first accounts rather than nothing: the share picker opens its list
// before anything is typed. The caller is left out.
func (server *Server) UsersSearch(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	query := strings.TrimSpace(queryStr(request, "q", ""))
	if query == "" {
		rows, _ := dbutil.QueryMaps(server.DB,
			`SELECT public_id AS id, name, email FROM users
			   WHERE state = 'active' AND id != ? ORDER BY name ASC LIMIT 20`, currentUserID)
		httpx.Success(responseWriter, rows)
		return
	}
	rows, _ := dbutil.QueryMaps(server.DB,
		`SELECT public_id AS id, name, email FROM users WHERE state = 'active' AND id != ?
		   AND (name LIKE ? ESCAPE '\' OR email LIKE ? ESCAPE '\') ORDER BY name ASC LIMIT 20`,
		currentUserID, likePattern(query), likePattern(query))
	httpx.Success(responseWriter, rows)
}

func (server *Server) UsersUpdateProfile(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID, ok := server.requireSelf(responseWriter, request)
	if !ok {
		return
	}
	var body map[string]any
	_ = httpx.DecodeJSON(request, &body)
	var assignments []string
	var args []any
	if value, present := body["name"]; present {
		name := strings.TrimSpace(coerce.StringOr(value, ""))
		if !server.refuseTakenIdentifiers(responseWriter, currentUserID, name) {
			return
		}
		// The column is NOT NULL DEFAULT '', so a cleared name is the empty string.
		// Writing NULL failed the whole update with a 500, email included.
		assignments = append(assignments, "name = ?")
		args = append(args, name)
	}
	if value, present := body["email"]; present {
		email := strings.TrimSpace(coerce.StringOr(value, ""))
		if email != "" {
			if _, failure := mail.ParseAddress(email); failure != nil {
				httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_email")
				return
			}
		}
		if !server.refuseTakenIdentifiers(responseWriter, currentUserID, email) {
			return
		}
		// Nobody checked that it is theirs, so single sign-on must not go by it.
		assignments = append(assignments, `email_by_member = CASE WHEN COALESCE(email, '') = ? COLLATE NOCASE
			THEN email_by_member ELSE admin = 0 END`, "email = ?")
		args = append(args, email, nullIfEmpty(email))
	}
	if value, present := body["custom_css"]; present {
		css := coerce.StringOr(value, "")
		// A cap rather than a validator: the stylesheet only reaches the browser of the
		// account that wrote it, but it travels in every /auth/me response.
		if len(css) > maxCustomCSSBytes {
			httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.custom_css_too_long")
			return
		}
		assignments = append(assignments, "custom_css = ?")
		args = append(args, css)
	}
	if value, present := body["language"]; present {
		language := strings.TrimSpace(coerce.StringOr(value, ""))
		// The display language belongs to the account, not the browser: in localStorage
		// the same account answered differently on the next device.
		if language != "en" && language != "de" {
			httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_language")
			return
		}
		assignments = append(assignments, "language = ?")
		args = append(args, language)
	}
	if value, present := body["date_format"]; present {
		format := strings.TrimSpace(coerce.StringOr(value, ""))
		// The value reaches the formatter as a pattern, and an unknown one would render
		// every date as the pattern itself.
		if !dateformat.Valid(format) {
			httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_date_format")
			return
		}
		assignments = append(assignments, "date_format = ?")
		args = append(args, format)
	}
	if len(assignments) > 0 {
		args = append(args, currentUserID)
		if _, failure := server.DB.Exec("UPDATE users SET "+strings.Join(assignments, ", ")+" WHERE id = ?", args...); failure != nil {
			httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
			return
		}
	}
	row, ok := server.fetchRow(responseWriter, "SELECT public_id AS id, name, email, language, custom_css, date_format FROM users WHERE id = ? LIMIT 1", currentUserID)
	if !ok {
		return
	}
	httpx.Success(responseWriter, row)
}

func (server *Server) UsersChangePassword(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID, ok := server.requireSelf(responseWriter, request)
	if !ok {
		return
	}
	var body struct {
		Current string `json:"current_password"`
		New     string `json:"new_password"`
		// RevokeKeys ends the account's API keys along with its sessions. Asked for
		// rather than implied: a slicer or the browser extension stops working.
		RevokeKeys bool `json:"revoke_api_keys"`
	}
	_ = httpx.DecodeJSON(request, &body)
	if body.Current == "" || body.New == "" {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.credentials_required")
		return
	}
	if problem := auth.PasswordProblem(body.New); problem != "" {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, problem)
		return
	}
	var hash string
	if failure := server.DB.QueryRow("SELECT hash FROM users WHERE id = ?", currentUserID).Scan(&hash); failure != nil {
		httpx.Error(responseWriter, http.StatusUnauthorized, "error.unauthorized")
		return
	}
	if !server.Auth.ConfirmPassword(responseWriter, currentUserID, hash, body.Current) {
		return
	}
	server.setPassword(responseWriter, request, currentUserID, body.New, body.RevokeKeys, "Password changed")
}

// UsersForcePassword sets a new password without the old one, for
// must_change_password.
func (server *Server) UsersForcePassword(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID, ok := server.requireSelf(responseWriter, request)
	if !ok {
		return
	}
	// Only while a change is owed. Otherwise this route set a new password from the
	// session alone and made the current-password check of change-password moot:
	// anyone holding a session could take the account over for good.
	var mustChange int
	if failure := server.DB.QueryRow("SELECT must_change_password FROM users WHERE id = ?", currentUserID).Scan(&mustChange); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if mustChange != 1 {
		httpx.Error(responseWriter, http.StatusForbidden, "error.forbidden")
		return
	}
	var body struct {
		New string `json:"new_password"`
	}
	_ = httpx.DecodeJSON(request, &body)
	if problem := auth.PasswordProblem(body.New); problem != "" {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, problem)
		return
	}
	server.setPassword(responseWriter, request, currentUserID, body.New, false, "Password set")
}

// setPassword writes the new hash and clears must_change_password. Every
// existing session is invalidated - a hijacked one is locked out and the id
// rotates against fixation - and a fresh session is issued on this response, so
// the user stays logged in on the current device.
func (server *Server) setPassword(responseWriter http.ResponseWriter, request *http.Request, currentUserID int, newPassword string, revokeKeys bool, message string) {
	hash, failure := auth.HashPassword(newPassword)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if failure := server.storePassword(currentUserID, hash, false, revokeKeys); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	server.Auth.Sessions().Renew(responseWriter, request, currentUserID)
	httpx.SuccessMessage(responseWriter, nil, message)
}

// storePassword writes a password hash and, when asked to, revokes the
// account's API keys with it - both or neither.
func (server *Server) storePassword(accountID int, hash string, mustChange, revokeKeys bool) error {
	transaction, failure := server.DB.Begin()
	if failure != nil {
		return failure
	}
	defer transaction.Rollback()
	if _, failure := transaction.Exec("UPDATE users SET hash = ?, must_change_password = ?, password_temporary = ? WHERE id = ?", hash, mustChange, mustChange, accountID); failure != nil {
		return failure
	}
	if revokeKeys {
		if _, failure := transaction.Exec(
			"UPDATE api_keys SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND revoked_at IS NULL", accountID); failure != nil {
			return failure
		}
	}
	return transaction.Commit()
}

var avatarMime = map[string]string{
	"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
}

func (server *Server) UsersUploadAvatar(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID, ok := server.requireSelf(responseWriter, request)
	if !ok {
		return
	}
	limitRequestBody(responseWriter, request, maxAvatarUpload)
	if failure := request.ParseMultipartForm(16 << 20); failure != nil {
		uploadError(responseWriter, failure, "error.upload_failed")
		return
	}
	file, _, failure := request.FormFile("avatar")
	if failure != nil {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.upload_failed")
		return
	}
	defer file.Close()
	headBytes := make([]byte, 512)
	readCount, _ := io.ReadFull(file, headBytes)
	mimeType := http.DetectContentType(headBytes[:readCount])
	extension, allowed := avatarMime[mimeType]
	if !allowed {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_image_type")
		return
	}
	if _, failure := file.Seek(0, io.SeekStart); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	directory := server.userLayout(request).Avatar()
	_ = storage.MkdirAll(directory)
	// The numeric id has no business in a path; the directory already names the
	// account.
	filename := "avatar_" + randomHex6() + "." + extension
	destination := filepath.Join(directory, filename)

	if oldPath := server.avatarFile("SELECT avatar_path FROM users WHERE id = ?", currentUserID); oldPath != "" {
		_ = os.Remove(oldPath)
	}
	destFile, failure := os.Create(destination)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.upload_failed")
		return
	}
	if _, failure := io.Copy(destFile, file); failure != nil {
		destFile.Close()
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.upload_failed")
		return
	}
	destFile.Close()
	dbutil.ExecLogged(server.DB, "UPDATE users SET avatar_path = ? WHERE id = ?", server.layout().Rel(destination), currentUserID)
	httpx.Success(responseWriter, map[string]any{"avatar_url": "/api/v1/users/" + publicID(request) + "/avatar"})
}

func (server *Server) UsersDeleteAvatar(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID, ok := server.requireSelf(responseWriter, request)
	if !ok {
		return
	}
	if path := server.avatarFile("SELECT avatar_path FROM users WHERE id = ?", currentUserID); path != "" {
		_ = os.Remove(path)
	}
	dbutil.ExecLogged(server.DB, "UPDATE users SET avatar_path = NULL WHERE id = ?", currentUserID)
	httpx.Success(responseWriter, nil)
}

func (server *Server) UsersServeAvatar(responseWriter http.ResponseWriter, request *http.Request) {
	// Addressed by the public id, so the endpoint cannot be walked by counting.
	path := server.avatarFile("SELECT avatar_path FROM users WHERE public_id = ?", request.PathValue("id"))
	if path == "" {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return
	}
	responseWriter.Header().Set("Cache-Control", "public, max-age=3600")
	serveImageFile(responseWriter, request, path)
}

func (server *Server) UsersStats(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID, ok := server.requireSelf(responseWriter, request)
	if !ok {
		return
	}
	countScalar := func(query string) int {
		var count int
		_ = server.DB.QueryRow(query, currentUserID).Scan(&count)
		return count
	}
	platformCounts, _ := dbutil.QueryMaps(server.DB,
		`SELECT source_platform, COUNT(*) as cnt FROM designs
		 WHERE user_id = ? AND source_platform IS NOT NULL AND source_platform != ''
		 GROUP BY source_platform ORDER BY cnt DESC`, currentUserID)
	var newest any
	var newestStr string
	if failure := server.DB.QueryRow("SELECT created_at FROM designs WHERE user_id = ? ORDER BY created_at DESC LIMIT 1", currentUserID).Scan(&newestStr); failure == nil {
		newest = newestStr
	}
	httpx.Success(responseWriter, map[string]any{
		"design_count": countScalar("SELECT COUNT(*) FROM designs WHERE user_id = ?"),
		"entry_count": countScalar(`SELECT COUNT(*) FROM design_file_entries dfe
			JOIN design_files df ON df.id = dfe.design_file_id
			JOIN designs d ON d.id = df.design_id WHERE d.user_id = ?`),
		"used_bytes": countScalar(`SELECT COALESCE(SUM(df.size_bytes), 0) FROM design_files df
			JOIN designs d ON d.id = df.design_id WHERE d.user_id = ?`),
		"tag_count":        countScalar("SELECT COUNT(*) FROM tags WHERE user_id = ?"),
		"collection_count": countScalar("SELECT COUNT(*) FROM collections WHERE user_id = ?"),
		"synced_count":     countScalar("SELECT COUNT(*) FROM designs WHERE user_id = ? AND source_url IS NOT NULL AND source_url != ''"),
		"platforms":        platformCounts,
		"newest_design_at": newest,
		// The member's own limit, 0 when they have none. The page had the arithmetic for
		// a fill level but nothing ever supplied a maximum.
		"max_bytes": quota.Of(server.DB, currentUserID).LimitBytes,
	})
}

// avatarFile resolves a stored avatar path against the data root; the column
// holds the root-relative form. "" when there is none.
func (server *Server) avatarFile(query string, args ...any) string {
	var stored string
	if failure := server.DB.QueryRow(query, args...).Scan(&stored); failure != nil || stored == "" {
		return ""
	}
	return server.layout().Abs(stored)
}

// identifierTaken reports whether another account already answers to value as
// its name or email, compared as the login compares: case-insensitively. Either
// field logs in, so a name must not equal another account's email either. An
// empty value is never taken. ok=false means a 500 was written.
func (server *Server) identifierTaken(responseWriter http.ResponseWriter, value string, exceptUserID int) (taken, ok bool) {
	if value == "" {
		return false, true
	}
	var found int
	failure := server.DB.QueryRow(
		`SELECT 1 FROM users WHERE id != ? AND (email = ? COLLATE NOCASE OR name = ? COLLATE NOCASE) LIMIT 1`,
		exceptUserID, value, value).Scan(&found)
	if errors.Is(failure, sql.ErrNoRows) {
		return false, true
	}
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return false, false
	}
	return true, true
}

// refuseTakenIdentifiers checks every identifier a request wants to set and
// answers 409 for the first one in use. ok=false means a response was written.
func (server *Server) refuseTakenIdentifiers(responseWriter http.ResponseWriter, exceptUserID int, values ...string) bool {
	for _, value := range values {
		taken, ok := server.identifierTaken(responseWriter, value, exceptUserID)
		if !ok {
			return false
		}
		if taken {
			httpx.Error(responseWriter, http.StatusConflict, "error.identifier_taken")
			return false
		}
	}
	return true
}

func nullIfEmpty(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func randomHex6() string {
	randomBytes := make([]byte, 6)
	_, _ = rand.Read(randomBytes)
	return hex.EncodeToString(randomBytes)
}
