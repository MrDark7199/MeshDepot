// Package sso signs people in through an OpenID Connect provider.
//
// It knows the configuration, the conversation with the provider and how a
// provider account maps onto a MeshDepot one. Cookies, redirects and sessions
// stay with the HTTP handlers in internal/api.
package sso

import (
	"database/sql"
	"net/url"
	"strings"

	"meshdepot/internal/config"
	"meshdepot/internal/crypto"
	"meshdepot/internal/db"
)

const (
	enabledKey       = "sso_enabled"
	nameKey          = "sso_name"
	issuerKey        = "sso_issuer"
	clientIDKey      = "sso_client_id"
	clientSecretKey  = "sso_client_secret" // stored encrypted
	autoCreateKey    = "sso_auto_create"
	linkByEmailKey   = "sso_link_by_email"
	adminGroupKey    = "sso_admin_group"
	groupClaimKey    = "sso_group_claim"
	passwordLoginKey = "sso_password_login"
)

// The encryption key is derived per user id. Neither value belongs to a member,
// so both use ids no account can have, which also keeps them from being
// swapped for each other.
const (
	secretKeyOwner = 0
	flowKeyOwner   = -1
)

const (
	defaultName       = "SSO"
	defaultGroupClaim = "groups"
)

// Settings is the configuration in effect.
type Settings struct {
	Enabled      bool
	Name         string // shown on the button: "Sign in with <Name>"
	Issuer       string
	ClientID     string
	ClientSecret string // empty for a public client, which PKCE protects
	// AutoCreate gives everyone the provider lets through an account.
	AutoCreate bool
	// LinkByEmail connects a first sign-in to the account with the same address.
	// Off by default: whoever controls the address at the provider controls the
	// account here.
	LinkByEmail bool
	AdminGroup  string // members of this group become administrators; empty = off
	GroupClaim  string
	// PasswordLogin=false closes the password form for everyone but administrators.
	PasswordLogin bool
	// FromEnvironment: the connection comes from OIDC_* variables and cannot be
	// changed in the app.
	FromEnvironment bool
}

// Usable reports whether signing in through the provider is on offer.
func (settings Settings) Usable() bool {
	return settings.Enabled && settings.Issuer != "" && settings.ClientID != ""
}

// PasswordLoginAllowed is false only while the provider is an alternative:
// switching SSO off opens the password form again for everyone.
func (settings Settings) PasswordLoginAllowed() bool {
	return settings.PasswordLogin || !settings.Usable()
}

// Validate returns the error key of the first thing that keeps the settings
// from working, or "".
func (settings Settings) Validate() string {
	if settings.Issuer != "" {
		parsed, failure := url.Parse(settings.Issuer)
		if failure != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") ||
			parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
			return "error.sso_issuer_invalid"
		}
	}
	if settings.Enabled && !settings.Usable() {
		return "error.sso_incomplete"
	}
	return ""
}

// Service holds what every sign-in needs.
type Service struct {
	db          *sql.DB
	crypto      *crypto.Crypto
	environment config.OIDC
	providers   providerCache
}

func New(db *sql.DB, cryptoHelper *crypto.Crypto, environment config.OIDC) *Service {
	return &Service{db: db, crypto: cryptoHelper, environment: environment}
}

// Load reads the settings; the environment wins over what is stored. An error
// means the database could not be read, not that nothing is configured.
func (service *Service) Load() (Settings, error) {
	stored := map[string]string{}
	rows, failure := service.db.Query("SELECT key, COALESCE(value, '') FROM app_settings WHERE key LIKE 'sso_%'")
	if failure != nil {
		return Settings{}, failure
	}
	defer rows.Close()
	for rows.Next() {
		var key, value string
		if failure := rows.Scan(&key, &value); failure != nil {
			return Settings{}, failure
		}
		stored[key] = value
	}
	if failure := rows.Err(); failure != nil {
		return Settings{}, failure
	}

	settings := Settings{
		Enabled:       stored[enabledKey] == "1",
		Name:          stored[nameKey],
		Issuer:        stored[issuerKey],
		ClientID:      stored[clientIDKey],
		AutoCreate:    stored[autoCreateKey] == "1",
		LinkByEmail:   stored[linkByEmailKey] == "1",
		AdminGroup:    stored[adminGroupKey],
		GroupClaim:    stored[groupClaimKey],
		PasswordLogin: stored[passwordLoginKey] != "0",
	}
	if encrypted := stored[clientSecretKey]; encrypted != "" {
		settings.ClientSecret, _ = service.crypto.Decrypt(encrypted, secretKeyOwner)
	}
	if service.environment.Issuer != "" {
		settings.FromEnvironment = true
		settings.Enabled = true
		settings.Issuer = NormalizeIssuer(service.environment.Issuer)
		settings.ClientID = service.environment.ClientID
		settings.ClientSecret = service.environment.ClientSecret
		settings.Name = service.environment.Name
	}
	if settings.Name == "" {
		settings.Name = defaultName
	}
	if settings.GroupClaim == "" {
		settings.GroupClaim = defaultGroupClaim
	}
	return settings, nil
}

// Save stores the settings in one transaction, so a half-written connection is
// never in effect. The connection itself is left alone while the environment
// provides it.
func (service *Service) Save(settings Settings) error {
	values := map[string]string{
		autoCreateKey:    flag(settings.AutoCreate),
		linkByEmailKey:   flag(settings.LinkByEmail),
		adminGroupKey:    settings.AdminGroup,
		groupClaimKey:    settings.GroupClaim,
		passwordLoginKey: flag(settings.PasswordLogin),
	}
	if !settings.FromEnvironment {
		values[enabledKey] = flag(settings.Enabled)
		values[nameKey] = settings.Name
		values[issuerKey] = settings.Issuer
		values[clientIDKey] = settings.ClientID
		values[clientSecretKey] = ""
		if settings.ClientSecret != "" {
			encrypted, failure := service.crypto.Encrypt(settings.ClientSecret, secretKeyOwner)
			if failure != nil {
				return failure
			}
			values[clientSecretKey] = encrypted
		}
	}
	transaction, failure := service.db.Begin()
	if failure != nil {
		return failure
	}
	defer transaction.Rollback()
	for key, value := range values {
		if _, failure := transaction.Exec(
			"INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
			key, value); failure != nil {
			return failure
		}
	}
	return transaction.Commit()
}

// rowQuerier is a database or a transaction on it.
type rowQuerier interface {
	QueryRow(query string, args ...any) *sql.Row
}

// HasPasswordAdmin reports whether an administrator could still get in without
// the provider. Accounts created by a sign-in have no password.
func (service *Service) HasPasswordAdmin() bool {
	return OtherPasswordAdmins(service.db, 0) > 0
}

// OtherPasswordAdmins counts the active administrators with a password, leaving
// one account out. They are who can repair a broken provider.
func OtherPasswordAdmins(database rowQuerier, exceptUserID int) int {
	var count int
	_ = database.QueryRow(
		"SELECT COUNT(*) FROM users WHERE admin = 1 AND state = 'active' AND hash NOT IN ('', ?) AND id != ?",
		db.UnclaimedHash,
		exceptUserID).Scan(&count)
	return count
}

// NormalizeIssuer accepts the discovery address as well, which is what many
// providers display. A trailing slash is kept: it is part of the name for some.
func NormalizeIssuer(raw string) string {
	return strings.TrimSuffix(strings.TrimSpace(raw), "/.well-known/openid-configuration")
}

func flag(value bool) string {
	if value {
		return "1"
	}
	return "0"
}
