package platforms

// The second step of the Prusa login. Prusa answers a correct password with a
// page that asks for a code whenever it does not know the device, which is every
// time here. Only the code of an authenticator app can be answered unattended,
// so the account needs that kind of 2FA and its seed stored here.

import (
	"crypto/sha256"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/html"
)

const (
	printablesInvalidCredentials = "error.printables_invalid_credentials"
	printablesTotpRequired       = "error.printables_totp_required"
	printablesInvalidTotp        = "error.printables_invalid_totp"
	printablesLoginUnavailable   = "error.printables_login_unavailable"
)

// Variables so tests can point the login at a stand-in and skip the waiting.
var (
	prusaAccount  = "https://account.prusa3d.com"
	totpNow       = time.Now
	totpWaitUntil = func(moment time.Time) { time.Sleep(time.Until(moment)) }
)

// codeForm is the form of a page that asks for a one-time code.
type codeForm struct {
	action    string
	codeField string
	fields    url.Values // hidden fields, sent back as they came
}

var codeFieldPattern = regexp.MustCompile(`(?i)otp|code|token|verif|one-time`)

// findCodeForm returns the first form with a field for a code. Its names are read
// from the page instead of being assumed, so a renamed field does not break the
// login. seen lists the visible fields of the page, for the log.
func findCodeForm(page []byte) (form codeForm, found bool, seen []string) {
	root, failure := html.Parse(strings.NewReader(string(page)))
	if failure != nil {
		return codeForm{}, false, nil
	}
	var visit func(node *html.Node, current *codeForm)
	visit = func(node *html.Node, current *codeForm) {
		if node.Type == html.ElementNode && node.Data == "form" {
			current = &codeForm{action: attribute(node, "action"), fields: url.Values{}}
			defer func() {
				if !found && current.codeField != "" {
					form, found = *current, true
				}
			}()
		}
		if node.Type == html.ElementNode && node.Data == "input" {
			name, kind := attribute(node, "name"), strings.ToLower(attribute(node, "type"))
			switch kind {
			case "hidden":
				if current != nil && name != "" {
					current.fields.Add(name, attribute(node, "value"))
				}
			case "", "text", "tel", "number", "password":
				seen = append(seen, name)
				hints := name + " " + attribute(node, "id") + " " + attribute(node, "autocomplete")
				if current != nil && name != "" && current.codeField == "" && codeFieldPattern.MatchString(hints) {
					current.codeField = name
				}
			}
		}
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			visit(child, current)
		}
	}
	visit(root, nil)
	return form, found, seen
}

func attribute(node *html.Node, name string) string {
	for _, candidate := range node.Attr {
		if candidate.Key == name {
			return candidate.Val
		}
	}
	return ""
}

// target resolves the form's action against its page. "" when it leads off
// Prusa's own site, where a code has no business.
func (form codeForm) target(pageURL string) string {
	page, failure := url.Parse(pageURL)
	if failure != nil {
		return ""
	}
	destination, failure := page.Parse(form.action)
	if failure != nil || destination.Scheme+"://"+destination.Host != prusaAccount {
		return ""
	}
	return destination.String()
}

const totpWindow = 30 * time.Second

var (
	totpUseMutex sync.Mutex
	// totpLastUse holds the window each seed was last used in, by its hash.
	totpLastUse = map[[sha256.Size]byte]int64{}
)

// unusedTotp returns a code this server has not sent before. A one-time code is
// commonly accepted once, and checking the login in the settings and the sync
// that follows can fall into the same 30 seconds; the second then waits for the
// next window.
func unusedTotp(secret string) string {
	totpUseMutex.Lock()
	defer totpUseMutex.Unlock()
	key := sha256.Sum256([]byte(secret))
	window := totpNow().Unix() / int64(totpWindow.Seconds())
	if last, used := totpLastUse[key]; used && window <= last {
		window = last + 1
		totpWaitUntil(time.Unix(window*int64(totpWindow.Seconds()), 0))
	}
	totpLastUse[key] = window
	return generateTotp(secret)
}
