package api

// Which second factors members may use, whether they need one, and the way out
// for a member who has lost theirs.

import (
	"net/http"

	"meshdepot/internal/auth"
	"meshdepot/internal/httpx"
	"meshdepot/internal/logx"
)

func (server *Server) GetSignInSecurity(responseWriter http.ResponseWriter, _ *http.Request) {
	policy, failure := server.Auth.Policy()
	if failure != nil {
		logx.Errorf("[auth] second factor rules: %v", failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	httpx.Success(responseWriter, policy)
}

func (server *Server) SaveSignInSecurity(responseWriter http.ResponseWriter, request *http.Request) {
	var policy auth.Policy
	if httpx.DecodeJSON(request, &policy) != nil {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_request")
		return
	}
	if policy.Required && !policy.Totp && !policy.Passkeys {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.second_factor_no_method")
		return
	}
	// Otherwise nobody could meet the demand here, the administrator included.
	if policy.Required && !policy.Totp && !auth.PasskeysPossibleAt(request) {
		httpx.Error(responseWriter, http.StatusConflict, "error.second_factor_passkeys_only")
		return
	}
	if failure := server.Auth.SavePolicy(policy); failure != nil {
		logx.Errorf("[auth] save second factor rules: %v", failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	httpx.Success(responseWriter, policy)
}

// AdminResetSecondFactor lets a member back in who has lost both the factor and
// the recovery codes. Not for the own account, where it would go around the
// password that the account settings ask for.
func (server *Server) AdminResetSecondFactor(responseWriter http.ResponseWriter, request *http.Request) {
	id, ok := server.requireUserByPublicID(responseWriter, request)
	if !ok {
		return
	}
	if own, _ := auth.UserIDFromContext(request.Context()); id == own {
		httpx.Error(responseWriter, http.StatusConflict, "error.second_factor_own_reset")
		return
	}
	if failure := server.Auth.ResetSecondFactor(id); failure != nil {
		logx.Errorf("[auth] reset second factor: %v", failure)
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	httpx.Success(responseWriter, nil)
}
