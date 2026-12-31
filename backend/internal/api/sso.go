package api

// Single sign-on: the way to the provider and back, the connection of the
// member's own account, and the server settings. What the provider says is
// judged in internal/sso.

import (
	"errors"
	"net/http"
	"net/url"
	"strings"

	"meshdepot/internal/auth"
	"meshdepot/internal/httpx"
	"meshdepot/internal/logx"
	"meshdepot/internal/sso"
)

const (
	ssoCookie       = "meshdepot_sso"
	ssoCookiePath   = "/api/v1/auth/sso"
	ssoCallbackPath = ssoCookiePath + "/callback"
	// The longest provider message passed on to an administrator.
	maxSSODetail = 300
)

// ssoSettings loads the configuration. ok=false means a 500 was written.
func (server *Server) ssoSettings(responseWriter http.ResponseWriter) (sso.Settings, bool) {
	settings, failure := server.SSO.Load()
	if failure != nil {
		logx.Errorf("[sso] settings: %v", failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return settings, false
	}
	return settings, true
}

// ssoRedirectURL is where the provider sends the browser back to. It has to
// match what is registered there, so the configured address wins over what the
// request says.
func (server *Server) ssoRedirectURL(request *http.Request) string {
	if origin := strings.TrimRight(server.Cfg.AppURL, "/"); origin != "" {
		return origin + ssoCallbackPath
	}
	host := httpx.ForwardedHost(request)
	if host == "" {
		host = request.Host
	}
	scheme := "http"
	if server.Cfg.AppHTTPS || httpx.IsSecureConnection(request) {
		scheme = "https"
	}
	return scheme + "://" + host + ssoCallbackPath
}

// setSSOCookie hands the browser its half of a sign-in, or takes it back when
// value is empty. Lax rather than Strict like the session: it has to come along
// when the provider sends the browser here from another site.
func (server *Server) setSSOCookie(responseWriter http.ResponseWriter, value string) {
	maxAge := int(sso.FlowLifetime.Seconds())
	if value == "" {
		maxAge = -1
	}
	http.SetCookie(responseWriter, &http.Cookie{
		Name: ssoCookie, Value: value, Path: ssoCookiePath, MaxAge: maxAge,
		HttpOnly: true, Secure: server.Cfg.AppHTTPS, SameSite: http.SameSiteLaxMode,
	})
}

// ssoReturn sends the browser back into the app, which reads the outcome from
// the query and removes it from the address.
func ssoReturn(responseWriter http.ResponseWriter, request *http.Request, key, value string) {
	responseWriter.Header().Set("Cache-Control", "no-store")
	http.Redirect(responseWriter, request, "/?"+url.Values{key: {value}}.Encode(), http.StatusSeeOther)
}

// SSOInfo tells the sign-in page what to offer. Public, so it says nothing about
// the provider beyond its name.
func (server *Server) SSOInfo(responseWriter http.ResponseWriter, request *http.Request) {
	settings, ok := server.ssoSettings(responseWriter)
	if !ok {
		return
	}
	_, setup, failure := server.unclaimedAdmin()
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	name := ""
	if settings.Usable() {
		name = settings.Name
	}
	httpx.Success(responseWriter, map[string]any{
		"enabled": settings.Usable(), "name": name, "password_login": settings.PasswordLoginAllowed(),
		"passkeys": server.Auth.PasskeysOffered(), "setup": setup,
	})
}

// SSOLogin starts a sign-in. A plain address rather than an API call, because
// the browser itself has to go to the provider.
func (server *Server) SSOLogin(responseWriter http.ResponseWriter, request *http.Request) {
	settings, failure := server.SSO.Load()
	if failure != nil || !settings.Usable() {
		ssoReturn(responseWriter, request, "sso_error", "error.sso_disabled")
		return
	}
	address, sealed, failure := server.SSO.Begin(settings, server.ssoRedirectURL(request), request.URL.Query().Get("remember") == "1", 0)
	if failure != nil {
		logx.Errorf("[sso] start: %v", failure)
		ssoReturn(responseWriter, request, "sso_error", "error.sso_unreachable")
		return
	}
	server.setSSOCookie(responseWriter, sealed)
	responseWriter.Header().Set("Cache-Control", "no-store")
	http.Redirect(responseWriter, request, address, http.StatusSeeOther)
}

// SSOCallback is where the provider sends the browser back to. The session
// cookie is SameSite=Strict and does not come along, so whom a connection is for
// is taken from the sealed flow.
func (server *Server) SSOCallback(responseWriter http.ResponseWriter, request *http.Request) {
	sealed := ""
	if cookie, failure := request.Cookie(ssoCookie); failure == nil {
		sealed = cookie.Value
	}
	server.setSSOCookie(responseWriter, "") // good for one attempt
	query := request.URL.Query()
	flow, ok := server.SSO.Resume(sealed, query.Get("state"))
	if !ok {
		ssoReturn(responseWriter, request, "sso_error", "error.sso_expired")
		return
	}
	settings, failure := server.SSO.Load()
	if failure != nil || !settings.Usable() || settings.Issuer != flow.Issuer {
		ssoReturn(responseWriter, request, "sso_error", "error.sso_disabled")
		return
	}
	if reason := query.Get("error"); reason != "" {
		logx.Warnf("[sso] the provider refused: %q %q", reason, query.Get("error_description"))
		ssoReturn(responseWriter, request, "sso_error", "error.sso_denied")
		return
	}
	person, failure := server.SSO.Finish(request.Context(), settings, flow, query.Get("code"))
	if failure != nil {
		logx.Errorf("[sso] sign-in: %v", failure)
		ssoReturn(responseWriter, request, "sso_error", "error.sso_failed")
		return
	}

	if flow.LinkUserID != 0 {
		if failure := server.SSO.Link(person, flow.LinkUserID); failure != nil {
			ssoReturn(responseWriter, request, "sso_error", ssoErrorKey(failure))
			return
		}
		ssoReturn(responseWriter, request, "sso", "linked")
		return
	}
	signedInUserID, failure := server.SSO.SignIn(settings, person)
	if failure != nil {
		ssoReturn(responseWriter, request, "sso_error", ssoErrorKey(failure))
		return
	}
	// The second factor is the provider's part, unless the member wants the own
	// one as well.
	secondStep, failure := server.Auth.SecondStepAfterSSO(responseWriter, signedInUserID, flow.Remember)
	if failure != nil {
		logx.Errorf("[sso] second factor: %v", failure)
		ssoReturn(responseWriter, request, "sso_error", "error.sso_failed")
		return
	}
	if secondStep {
		ssoReturn(responseWriter, request, "sso", "second_factor")
		return
	}
	server.Auth.Sessions().StartAfterSSO(responseWriter, signedInUserID, flow.Remember)
	outcome := "session"
	if flow.Remember {
		outcome = "remember"
	}
	ssoReturn(responseWriter, request, "sso", outcome)
}

// ssoErrorKey names what the person can act on; anything else goes to the log.
func ssoErrorKey(failure error) string {
	for _, known := range []error{sso.ErrNoAccount, sso.ErrEmailTaken, sso.ErrAlreadyLinked, sso.ErrDeactivated, sso.ErrPasswordOwed} {
		if errors.Is(failure, known) {
			return known.Error()
		}
	}
	logx.Errorf("[sso] account: %v", failure)
	return "error.sso_failed"
}

// ownSSO is what decides about the connection of one account.
type ownSSO struct {
	identity    sso.Identity
	hash        string
	hasPassword bool
	canUnlink   bool
}

func (server *Server) loadOwnSSO(responseWriter http.ResponseWriter, settings sso.Settings, currentUserID int) (ownSSO, bool) {
	var own ownSSO
	var admin int
	failure := server.DB.QueryRow("SELECT hash, admin FROM users WHERE id = ?", currentUserID).Scan(&own.hash, &admin)
	if failure == nil && settings.Issuer != "" {
		own.identity, failure = server.SSO.IdentityOf(settings, currentUserID)
	}
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return own, false
	}
	own.hasPassword = own.hash != ""
	// Whoever cannot use a password would lock themselves out.
	own.canUnlink = own.hasPassword && (settings.PasswordLoginAllowed() || admin == 1)
	return own, true
}

func (server *Server) UsersSSO(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID, ok := server.requireSelf(responseWriter, request)
	if !ok {
		return
	}
	settings, ok := server.ssoSettings(responseWriter)
	if !ok {
		return
	}
	own, ok := server.loadOwnSSO(responseWriter, settings, currentUserID)
	if !ok {
		return
	}
	httpx.Success(responseWriter, map[string]any{
		"enabled": settings.Usable(), "name": settings.Name,
		"linked": own.identity.Linked, "email": own.identity.Email, "linked_at": own.identity.LinkedAt,
		"has_password": own.hasPassword, "can_unlink": own.canUnlink,
	})
}

// UsersLinkSSO starts connecting the own account and returns the address to go
// to. It asks for the password for the same reason changing it does: a session
// alone must not be enough to take an account over for good.
func (server *Server) UsersLinkSSO(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID, ok := server.requireSelf(responseWriter, request)
	if !ok {
		return
	}
	settings, ok := server.ssoSettings(responseWriter)
	if !ok {
		return
	}
	if !settings.Usable() {
		httpx.Error(responseWriter, http.StatusConflict, "error.sso_disabled")
		return
	}
	own, ok := server.loadOwnSSO(responseWriter, settings, currentUserID)
	if !ok {
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	_ = httpx.DecodeJSON(request, &body)
	if own.hasPassword && !auth.VerifyPassword(own.hash, body.Password) {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.wrong_password")
		return
	}
	address, sealed, failure := server.SSO.Begin(settings, server.ssoRedirectURL(request), false, currentUserID)
	if failure != nil {
		logx.Errorf("[sso] start: %v", failure)
		httpx.Error(responseWriter, http.StatusBadGateway, "error.sso_unreachable")
		return
	}
	server.setSSOCookie(responseWriter, sealed)
	httpx.Success(responseWriter, map[string]any{"url": address})
}

func (server *Server) UsersUnlinkSSO(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID, ok := server.requireSelf(responseWriter, request)
	if !ok {
		return
	}
	settings, ok := server.ssoSettings(responseWriter)
	if !ok {
		return
	}
	own, ok := server.loadOwnSSO(responseWriter, settings, currentUserID)
	if !ok {
		return
	}
	if !own.canUnlink {
		httpx.Error(responseWriter, http.StatusConflict, "error.sso_only_way_in")
		return
	}
	if server.SSO.Unlink(currentUserID) != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	httpx.Success(responseWriter, nil)
}

type ssoBody struct {
	Enabled       bool   `json:"enabled"`
	Name          string `json:"name"`
	Issuer        string `json:"issuer"`
	ClientID      string `json:"client_id"`
	ClientSecret  string `json:"client_secret"`
	AutoCreate    bool   `json:"auto_create"`
	LinkByEmail   bool   `json:"link_by_email"`
	AdminGroup    string `json:"admin_group"`
	GroupClaim    string `json:"group_claim"`
	PasswordLogin bool   `json:"password_login"`
}

// GetSSOSettings returns the configuration with the secret replaced by a
// placeholder. Admin only.
func (server *Server) GetSSOSettings(responseWriter http.ResponseWriter, request *http.Request) {
	settings, ok := server.ssoSettings(responseWriter)
	if !ok {
		return
	}
	secret := ""
	if settings.ClientSecret != "" {
		secret = passwordPlaceholder
	}
	httpx.Success(responseWriter, map[string]any{
		"enabled": settings.Enabled, "name": settings.Name, "issuer": settings.Issuer,
		"client_id": settings.ClientID, "client_secret": secret,
		"auto_create": settings.AutoCreate, "link_by_email": settings.LinkByEmail,
		"admin_group": settings.AdminGroup, "group_claim": settings.GroupClaim,
		"password_login":   settings.PasswordLogin,
		"from_environment": settings.FromEnvironment,
		// What has to be registered at the provider.
		"redirect_url": server.ssoRedirectURL(request),
	})
}

func (server *Server) SaveSSOSettings(responseWriter http.ResponseWriter, request *http.Request) {
	var body ssoBody
	if httpx.DecodeJSON(request, &body) != nil {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_request")
		return
	}
	settings, ok := server.ssoSettings(responseWriter)
	if !ok {
		return
	}
	settings.AutoCreate, settings.LinkByEmail, settings.PasswordLogin = body.AutoCreate, body.LinkByEmail, body.PasswordLogin
	settings.AdminGroup, settings.GroupClaim = strings.TrimSpace(body.AdminGroup), strings.TrimSpace(body.GroupClaim)
	if !settings.FromEnvironment {
		settings.Enabled, settings.Name = body.Enabled, strings.TrimSpace(body.Name)
		settings.Issuer, settings.ClientID = sso.NormalizeIssuer(body.Issuer), strings.TrimSpace(body.ClientID)
		if body.ClientSecret != passwordPlaceholder {
			settings.ClientSecret = strings.TrimSpace(body.ClientSecret)
		}
		if key := settings.Validate(); key != "" {
			httpx.Error(responseWriter, http.StatusUnprocessableEntity, key)
			return
		}
	}
	// Otherwise a provider that is down leaves nobody who could change this back.
	if !settings.PasswordLogin && !server.SSO.HasPasswordAdmin() {
		httpx.Error(responseWriter, http.StatusConflict, "error.last_password_admin")
		return
	}
	if failure := server.SSO.Save(settings); failure != nil {
		logx.Errorf("[sso] save: %v", failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	server.GetSSOSettings(responseWriter, request)
}

// TestSSOSettings asks the provider in the request to describe itself, so an
// address can be tried before it is saved. Client ID and secret only show
// whether they are right in a real sign-in. Admin only.
func (server *Server) TestSSOSettings(responseWriter http.ResponseWriter, request *http.Request) {
	var body ssoBody
	if httpx.DecodeJSON(request, &body) != nil {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_request")
		return
	}
	settings := sso.Settings{Issuer: sso.NormalizeIssuer(body.Issuer)}
	key := settings.Validate()
	if settings.Issuer == "" {
		key = "error.sso_issuer_invalid"
	}
	if key != "" {
		httpx.Success(responseWriter, map[string]any{"ok": false, "error": key})
		return
	}
	if failure := sso.Check(settings.Issuer); failure != nil {
		detail := []rune(failure.Error())
		httpx.Success(responseWriter, map[string]any{
			"ok": false, "error": "error.sso_unreachable", "detail": string(detail[:min(len(detail), maxSSODetail)]),
		})
		return
	}
	httpx.Success(responseWriter, map[string]any{"ok": true})
}
