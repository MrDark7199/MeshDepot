package platforms

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

const prusaTestSeed = "JBSWY3DPEHPK3PXP"

// prusaStandIn plays the Prusa login: password, then a page that asks for a code
// among other forms, then the way back to Printables.
func prusaStandIn(t *testing.T, asksForCode bool) (codesSeen *[]string) {
	t.Helper()
	codesSeen = &[]string{}
	const page = `<title>Prusa Account</title>
		<form action="/language/"><input type="hidden" name="csrfmiddlewaretoken" value="x"><input name="search"></form>
		<form method="post"><input type="hidden" name="csrfmiddlewaretoken" value="verify-csrf">
		<input type="text" name="otp_code" autocomplete="one-time-code"><button name="resend">again</button></form>`
	router := http.NewServeMux()
	router.HandleFunc("/login/", func(writer http.ResponseWriter, request *http.Request) {
		if request.Method == http.MethodGet {
			fmt.Fprint(writer, `<input name="csrfmiddlewaretoken" value="login-csrf">`)
			return
		}
		if request.FormValue("password") != "right" {
			return // the form again
		}
		http.SetCookie(writer, &http.Cookie{Name: "session", Value: "half"})
		if asksForCode {
			writer.Header().Set("Location", "/login/verify/?next="+url.QueryEscape(request.FormValue("next")))
		} else {
			writer.Header().Set("Location", request.FormValue("next"))
		}
		writer.WriteHeader(http.StatusFound)
	})
	router.HandleFunc("/login/verify/", func(writer http.ResponseWriter, request *http.Request) {
		if request.Method == http.MethodGet {
			fmt.Fprint(writer, page)
			return
		}
		code := request.FormValue("otp_code")
		*codesSeen = append(*codesSeen, code)
		cookie, _ := request.Cookie("session")
		if code != generateTotp(prusaTestSeed) || request.FormValue("csrfmiddlewaretoken") != "verify-csrf" || cookie == nil {
			fmt.Fprint(writer, page)
			return
		}
		writer.Header().Set("Location", request.URL.Query().Get("next"))
		writer.WriteHeader(http.StatusFound)
	})
	router.HandleFunc("/o/authorize/", func(writer http.ResponseWriter, _ *http.Request) {
		writer.Header().Set("Location", "https://www.printables.com/login?state=s&code=auth")
		writer.WriteHeader(http.StatusFound)
	})
	router.HandleFunc("/o/token/", func(writer http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(writer, `{"access_token":"fresh"}`)
	})
	server := httptest.NewServer(router)
	previousAccount, previousWait := prusaAccount, totpWaitUntil
	prusaAccount, totpWaitUntil = server.URL, func(time.Time) {}
	t.Cleanup(func() {
		server.Close()
		prusaAccount, totpWaitUntil = previousAccount, previousWait
	})
	return codesSeen
}

func TestPrintablesLoginNamesWhatIsMissing(t *testing.T) {
	cases := []struct {
		name, password, seed string
		asksForCode          bool
		token, reason        string
	}{
		{"seed answers the code", "right", prusaTestSeed, true, "fresh", ""},
		{"no code asked, no seed needed", "right", "", false, "fresh", ""},
		{"code asked, no seed", "right", "", true, "", printablesTotpRequired},
		{"wrong seed", "right", "GEZDGNBVGY3TQOJQ", true, "", printablesInvalidTotp},
		{"wrong password", "wrong", prusaTestSeed, true, "", printablesInvalidCredentials},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			prusaStandIn(t, testCase.asksForCode)
			token, reason := printablesLogin("member@example.org", testCase.password, testCase.seed)
			if token != testCase.token || reason != testCase.reason {
				t.Errorf("got token %q, reason %q", token, reason)
			}
		})
	}
}

func TestCodeIsNotUsedTwice(t *testing.T) {
	previousNow, previousWait := totpNow, totpWaitUntil
	defer func() { totpNow, totpWaitUntil = previousNow, previousWait }()
	now := time.Unix(1_800_000_010, 0)
	var waits []time.Duration
	totpNow = func() time.Time { return now }
	totpWaitUntil = func(moment time.Time) { waits = append(waits, moment.Sub(now)); now = moment }

	unusedTotp("MFRGGZDF")
	unusedTotp("MFRGGZDF")
	if len(waits) != 1 || waits[0] <= 0 || waits[0] > totpWindow {
		t.Fatalf("expected one wait for the next window, got %v", waits)
	}
	now = now.Add(totpWindow)
	unusedTotp("MFRGGZDF")
	if len(waits) != 1 {
		t.Errorf("a new window needs no wait, got %v", waits)
	}
}

func TestCodeStaysOnPrusa(t *testing.T) {
	for action, want := range map[string]string{
		"":                           "https://account.prusa3d.com/login/verify/?next=x",
		"/login/check/":              "https://account.prusa3d.com/login/check/",
		"https://evil.example/":      "",
		"//evil.example/":            "",
		"http://account.prusa3d.com": "",
	} {
		if got := (codeForm{action: action}).target("https://account.prusa3d.com/login/verify/?next=x"); got != want {
			t.Errorf("action %q leads to %q, want %q", action, got, want)
		}
	}
}
