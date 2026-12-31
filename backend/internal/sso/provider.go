package sso

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	"meshdepot/internal/logx"
)

const (
	providerTimeout = 10 * time.Second
	// The provider's own description changes rarely; its signing keys are looked
	// up again by themselves whenever an unknown one appears.
	providerLifetime = time.Hour
	// Anybody can press the sign-in button. While the provider is down they must
	// not be able to make this server knock on it for every press.
	providerFailureLifetime = 10 * time.Second
	// FlowLifetime is how long somebody may take to sign in at the provider.
	FlowLifetime = 10 * time.Minute
)

var httpClient = &http.Client{Timeout: providerTimeout}

type cachedProvider struct {
	provider *oidc.Provider
	failure  error
	expires  time.Time
}

type providerCache struct {
	mutex   sync.Mutex
	entries map[string]cachedProvider
}

func (cache *providerCache) get(issuer string) (*oidc.Provider, error) {
	cache.mutex.Lock()
	defer cache.mutex.Unlock()
	if entry, ok := cache.entries[issuer]; ok && time.Now().Before(entry.expires) {
		return entry.provider, entry.failure
	}
	provider, failure := discover(issuer)
	lifetime := providerLifetime
	if failure != nil {
		lifetime = providerFailureLifetime
	}
	// One issuer is configured at a time, so nothing else is worth keeping.
	cache.entries = map[string]cachedProvider{issuer: {provider, failure, time.Now().Add(lifetime)}}
	return provider, failure
}

// discover asks the provider to describe itself. The context outlives the call,
// because the provider keeps it for fetching signing keys later; the client's
// timeout bounds every request.
func discover(issuer string) (*oidc.Provider, error) {
	ctx := oidc.ClientContext(context.Background(), httpClient)
	provider, failure := oidc.NewProvider(ctx, issuer)
	// "https://id.example" and "https://id.example/" are two names to OIDC and one
	// to whoever types them.
	var mismatch *oidc.IssuerMismatchError
	if errors.As(failure, &mismatch) && strings.TrimSuffix(mismatch.Discovered, "/") == strings.TrimSuffix(issuer, "/") {
		return oidc.NewProvider(ctx, mismatch.Discovered)
	}
	return provider, failure
}

// Check reports whether a provider answers at the issuer, past the cache.
func Check(issuer string) error {
	_, failure := discover(issuer)
	return failure
}

// Flow is one sign-in under way. It travels in an encrypted cookie: that ties
// the answer to the browser that asked, survives a restart, and leaves nothing
// on the server for strangers to pile up.
type Flow struct {
	State       string `json:"state"`
	Nonce       string `json:"nonce"`
	Verifier    string `json:"verifier"`
	RedirectURL string `json:"redirect_url"`
	Issuer      string `json:"issuer"`
	Remember    bool   `json:"remember"`
	// LinkUserID is the account to connect, 0 for a sign-in.
	LinkUserID int   `json:"link_user_id"`
	Expires    int64 `json:"expires"`
}

// Begin returns the provider's address to send the browser to and the sealed
// flow to give it on the way.
func (service *Service) Begin(settings Settings, redirectURL string, remember bool, linkUserID int) (address, sealed string, failure error) {
	provider, failure := service.providers.get(settings.Issuer)
	if failure != nil {
		return "", "", failure
	}
	flow := Flow{
		State: oauth2.GenerateVerifier(), Nonce: oauth2.GenerateVerifier(), Verifier: oauth2.GenerateVerifier(),
		RedirectURL: redirectURL, Issuer: settings.Issuer, Remember: remember, LinkUserID: linkUserID,
		Expires: time.Now().Add(FlowLifetime).Unix(),
	}
	encoded, failure := json.Marshal(flow)
	if failure != nil {
		return "", "", failure
	}
	sealed, failure = service.crypto.Encrypt(string(encoded), flowKeyOwner)
	if failure != nil {
		return "", "", failure
	}
	address = clientFor(settings, provider, redirectURL).AuthCodeURL(flow.State,
		oidc.Nonce(flow.Nonce), oauth2.S256ChallengeOption(flow.Verifier))
	return address, sealed, nil
}

// Resume opens the flow a browser brought back. ok=false covers a missing, old
// or foreign one alike.
func (service *Service) Resume(sealed, state string) (Flow, bool) {
	var flow Flow
	encoded, ok := service.crypto.Decrypt(sealed, flowKeyOwner)
	if !ok || json.Unmarshal([]byte(encoded), &flow) != nil {
		return Flow{}, false
	}
	if flow.State == "" || flow.State != state || time.Now().Unix() > flow.Expires {
		return Flow{}, false
	}
	return flow, true
}

// Person is who the provider says has signed in.
type Person struct {
	Issuer        string
	Subject       string // never changes, unlike the name and the address
	Name          string
	Email         string
	EmailVerified bool
	Groups        []string
	// GroupsKnown is false when the provider could not be asked, which must not be
	// read as "in no group".
	GroupsKnown bool
}

// Finish trades the code for the person behind it. Every check that makes the
// answer trustworthy happens in here: signature, issuer, audience, expiry and
// nonce.
func (service *Service) Finish(ctx context.Context, settings Settings, flow Flow, code string) (Person, error) {
	provider, failure := service.providers.get(settings.Issuer)
	if failure != nil {
		return Person{}, failure
	}
	ctx = oidc.ClientContext(ctx, httpClient)
	token, failure := clientFor(settings, provider, flow.RedirectURL).Exchange(ctx, code, oauth2.VerifierOption(flow.Verifier))
	if failure != nil {
		return Person{}, fmt.Errorf("exchange the code: %w", failure)
	}
	rawIDToken, ok := token.Extra("id_token").(string)
	if !ok || rawIDToken == "" {
		return Person{}, errors.New("the provider sent no id_token")
	}
	idToken, failure := provider.VerifierContext(ctx, &oidc.Config{ClientID: settings.ClientID}).Verify(ctx, rawIDToken)
	if failure != nil {
		return Person{}, fmt.Errorf("verify the id_token: %w", failure)
	}
	if idToken.Nonce != flow.Nonce {
		return Person{}, errors.New("the id_token belongs to another sign-in")
	}
	if idToken.Subject == "" {
		return Person{}, errors.New("the provider named no subject")
	}
	claims := map[string]any{}
	if failure := idToken.Claims(&claims); failure != nil {
		return Person{}, fmt.Errorf("read the id_token: %w", failure)
	}

	// Some providers put the address and the groups only here.
	complete := true
	if provider.UserInfoEndpoint() != "" {
		info, failure := provider.UserInfo(ctx, oauth2.StaticTokenSource(token))
		extra := map[string]any{}
		if failure == nil && info.Subject != idToken.Subject {
			return Person{}, errors.New("the user info belongs to somebody else")
		}
		if failure == nil {
			failure = info.Claims(&extra)
		}
		if failure != nil {
			complete = false
			logx.Warnf("[sso] user info unavailable, using the id_token alone: %v", failure)
		}
		addMissing(claims, extra)
	}
	person := personFrom(claims, settings.GroupClaim, complete)
	person.Issuer, person.Subject = idToken.Issuer, idToken.Subject
	return person, nil
}

// addMissing completes the signed claims without overruling them. The address
// and its verification only mean something together, so they move as a pair.
func addMissing(claims, extra map[string]any) {
	if _, present := claims["email"]; !present {
		delete(claims, "email_verified")
	} else {
		delete(extra, "email_verified")
	}
	for key, value := range extra {
		if _, present := claims[key]; !present {
			claims[key] = value
		}
	}
}

func personFrom(claims map[string]any, groupClaim string, complete bool) Person {
	groups, present := groupsIn(claims, groupClaim)
	person := Person{Email: strings.TrimSpace(text(claims["email"])), Groups: groups, GroupsKnown: present || complete}
	// Some providers send the flag as a string.
	person.EmailVerified = claims["email_verified"] == true || text(claims["email_verified"]) == "true"
	// The short name first, as it is what one signs in with. Some providers put the
	// address there, which would make a poor name.
	if short := text(claims["preferred_username"]); !strings.Contains(short, "@") {
		person.Name = short
	}
	if person.Name == "" {
		person.Name = text(claims["name"])
	}
	if person.Name == "" {
		person.Name, _, _ = strings.Cut(person.Email, "@")
	}
	return person
}

// groupsIn reads the claim by its name, or by a path like "realm_access.roles".
// A claim that is there without naming a group still counts as present.
func groupsIn(claims map[string]any, name string) ([]string, bool) {
	value, present := claims[name]
	if !present {
		value = claims
		for _, part := range strings.Split(name, ".") {
			nested, isObject := value.(map[string]any)
			if !isObject {
				return nil, false
			}
			if value, present = nested[part]; !present {
				return nil, false
			}
		}
	}
	switch typed := value.(type) {
	case string:
		return []string{typed}, true
	case []any:
		var groups []string
		for _, entry := range typed {
			if group := text(entry); group != "" {
				groups = append(groups, group)
			}
		}
		return groups, true
	}
	return nil, true
}

func text(value any) string {
	result, _ := value.(string)
	return result
}

func clientFor(settings Settings, provider *oidc.Provider, redirectURL string) *oauth2.Config {
	scopes := []string{oidc.ScopeOpenID, "profile", "email"}
	if settings.AdminGroup != "" {
		// Asked for only where it exists: an unknown scope makes some providers refuse
		// the whole request, and others send the groups without being asked.
		var description struct {
			Scopes []string `json:"scopes_supported"`
		}
		if provider.Claims(&description) == nil && slices.Contains(description.Scopes, "groups") {
			scopes = append(scopes, "groups")
		}
	}
	return &oauth2.Config{
		ClientID: settings.ClientID, ClientSecret: settings.ClientSecret,
		Endpoint: provider.Endpoint(), RedirectURL: redirectURL, Scopes: scopes,
	}
}
