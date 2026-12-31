package api

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"

	"meshdepot/internal/auth"
	"meshdepot/internal/db"
	"meshdepot/internal/httpx"
)

// unclaimed is the condition for the administrator still being up for grabs,
// with db.UnclaimedHash as its first parameter.
const unclaimed = `hash = ?1 AND admin = 1 AND state = 'active'
	AND NOT EXISTS (SELECT 1 FROM users WHERE hash != ?1 AND admin = 1 AND state = 'active')`

// unclaimedAdmin finds the administrator of a fresh installation that nobody has
// taken yet. Once somebody else is an administrator, through single sign-on for
// example, it is no longer up for grabs.
func (server *Server) unclaimedAdmin() (int, bool, error) {
	var id int
	failure := server.DB.QueryRow("SELECT id FROM users WHERE "+unclaimed+" LIMIT 1", db.UnclaimedHash).Scan(&id)
	if errors.Is(failure, sql.ErrNoRows) {
		return 0, false, nil
	}
	return id, failure == nil, failure
}

// Setup gives the administrator of a fresh installation its name and password
// and signs in to it. Whoever opens the app first does this, and only once.
func (server *Server) Setup(responseWriter http.ResponseWriter, request *http.Request) {
	var body struct {
		Name     string `json:"name"`
		Password string `json:"password"`
		Language string `json:"language"`
		Remember bool   `json:"remember"`
	}
	_ = httpx.DecodeJSON(request, &body)
	id, open, failure := server.unclaimedAdmin()
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if !open {
		httpx.Error(responseWriter, http.StatusConflict, "error.setup_done")
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.name_required")
		return
	}
	if problem := auth.PasswordProblem(body.Password); problem != "" {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, problem)
		return
	}
	if !server.refuseTakenIdentifiers(responseWriter, id, name) {
		return
	}
	if body.Language != "de" {
		body.Language = "en"
	}
	hash, failure := auth.HashPassword(body.Password)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	// Asked again as part of the write: somebody else may have done the setup, or
	// become an administrator, in the meantime.
	result, failure := server.DB.Exec("UPDATE users SET name = ?2, hash = ?3, language = ?4 WHERE id = ?5 AND "+unclaimed,
		db.UnclaimedHash, name, hash, body.Language, id)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if changed, _ := result.RowsAffected(); changed == 0 {
		httpx.Error(responseWriter, http.StatusConflict, "error.setup_done")
		return
	}
	server.Auth.SignIn(responseWriter, request, id, body.Remember)
}
