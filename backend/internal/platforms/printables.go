package platforms

// Printables downloader. Models come from the GraphQL API, which needs a Prusa
// bearer token obtained through the OAuth2 authorization-code flow with PKCE
// (autoLogin, pure HTTP). The files themselves are loaded via
// Tor where it runs.

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"meshdepot/internal/coerce"
	"meshdepot/internal/logx"
)

// Both count as locked - see SourceLocked.
const (
	PrintablesRequiresPurchase = "error.printables_requires_purchase"
	PrintablesUnavailable      = "error.printables_unavailable"
)

// A variable so tests can point it at a stand-in server.
var printablesGraphQL = "https://api.printables.com/graphql/"

// graphQL tries directly first and retries via Tor with a route change when the
// answer is unusable - a rate limit on the server IP, a non-200, or no "data"
// field - so a temporary block does not abort the download. Every unusable
// answer goes to the log with its status and the start of its body, because
// the error the user sees cannot say what Printables actually answered. They
// are errors, also when a later route worked, so the default LOG_LEVEL=error
// shows every refusal.
func (printables Printables) graphQL(ctx context.Context, body string, headers map[string]string) []byte {
	response, _ := printables.graphQLWithStatus(ctx, body, headers)
	return response
}

// graphQLWithStatus is graphQL that also returns the status of the answer it
// hands back, so a caller can tell a refused token (401) from a missing model.
func (printables Printables) graphQLWithStatus(ctx context.Context, body string, headers map[string]string) ([]byte, int) {
	response, status := directPost(ctx, printablesGraphQL, body, headers)
	if usableGraphQLAnswer(response, status) {
		return response, status
	}
	logx.Errorf("%s", describeUnusableGraphQLAnswer("direct", body, headers, response, status))
	for attempt := 1; attempt <= 2 && printables.Tor != nil && ctx.Err() == nil; attempt++ {
		if failure := printables.Tor.NewCircuit(); failure != nil {
			logx.Warnf("[tor] new circuit failed, the old one stays: %v", failure)
		}
		torResponse, torStatus := printables.torPost(ctx, printablesGraphQL, body, headers)
		if usableGraphQLAnswer(torResponse, torStatus) {
			return torResponse, torStatus
		}
		logx.Errorf("%s", describeUnusableGraphQLAnswer(fmt.Sprintf("tor attempt %d/2", attempt), body, headers, torResponse, torStatus))
		time.Sleep(time.Second)
	}
	return response, status
}

func usableGraphQLAnswer(response []byte, status int) bool {
	return status == 200 && bytes.Contains(response, []byte(`"data"`))
}

const graphQLLogSnippetLength = 300

// describeUnusableGraphQLAnswer names whether a token was sent but never the token.
func describeUnusableGraphQLAnswer(route, query string, headers map[string]string, response []byte, status int) string {
	statusText := fmt.Sprintf("HTTP %d", status)
	if status == 0 {
		statusText = "no answer (connection failed or timed out)"
	}
	_, withToken := headers["Authorization"]
	return fmt.Sprintf("[printables] GraphQL %s: %s, with token: %t, query: %s, answer: %s",
		route, statusText, withToken, logSnippet([]byte(query)), logSnippet(response))
}

// logModelWithoutData covers the answers graphQL lets through - HTTP 200 with
// a "data" field - that still carry no model, such as {"data":{"print":null}}.
func logModelWithoutData(modelID string, withToken bool, response []byte, parseFailure error) {
	parseText := "none"
	if parseFailure != nil {
		parseText = parseFailure.Error()
	}
	logx.Errorf("[printables] model %s: answer without model data, with token: %t, parse error: %s, answer: %s",
		modelID, withToken, parseText, logSnippet(response))
}

func logSnippet(raw []byte) string {
	text := strings.Join(strings.Fields(string(raw)), " ")
	if text == "" {
		return "(empty)"
	}
	characters := []rune(text)
	if len(characters) > graphQLLogSnippetLength {
		return string(characters[:graphQLLogSnippetLength]) + "…"
	}
	return text
}

const printablesUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

const printablesClientID = "EK15sodB6SmoUXmOshtCBS4PA3Bkvwgwnb8Ux5Mj"

var (
	printablesModelIDPattern = regexp.MustCompile(`model/(\d+)`)
	csrfPattern1             = regexp.MustCompile(`(?i)name="csrfmiddlewaretoken"\s+value="([^"]+)"`)
	csrfPattern2             = regexp.MustCompile(`(?i)value="([^"]+)"\s+name="csrfmiddlewaretoken"`)
)

type Printables struct{ Deps }

type printablesModel struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	User        struct {
		PublicUsername string `json:"publicUsername"`
	} `json:"user"`
	Images []struct {
		FilePath string `json:"filePath"`
	} `json:"images"`
	Tags []struct {
		Name string `json:"name"`
	} `json:"tags"`
	Stls []printablesFile `json:"stls"`
	// Slas and Gcodes are finished print files, for resin and filament printers.
	Slas   []printablesFile `json:"slas"`
	Gcodes []printablesFile `json:"gcodes"`
	// OtherFiles are the documents beside the parts, mostly PDF instructions.
	OtherFiles []printablesFile `json:"otherFiles"`
	// Price is set on a model sold one by one, Premium on one that belongs to a
	// club subscription. PurchaseDate is empty until this account bought it.
	Price        any    `json:"price"`
	Premium      bool   `json:"premium"`
	PurchaseDate string `json:"purchaseDate"`
}

type printablesFile struct {
	ID     json.Number `json:"id"`
	Name   string      `json:"name"`
	Folder string      `json:"folder"`
}

// printablesListedFile is a file with the name Printables has for its list.
type printablesListedFile struct {
	printablesFile
	fileType string
}

// allFiles lists what the page shows under "Files", the parts first.
func (model printablesModel) allFiles() []printablesListedFile {
	var all []printablesListedFile
	for _, list := range []struct {
		fileType string
		files    []printablesFile
	}{{"stl", model.Stls}, {"sla", model.Slas}, {"gcode", model.Gcodes}, {"other", model.OtherFiles}} {
		for _, file := range list.files {
			all = append(all, printablesListedFile{file, list.fileType})
		}
	}
	return all
}

// paidButNotBought says nothing about access on its own: a club member and the
// creator reach the files without a purchase date. It only explains a refusal.
func (model printablesModel) paidButNotBought() bool {
	price, _ := strconv.ParseFloat(coerce.NumberText(model.Price), 64)
	return (price > 0 || model.Premium) && model.PurchaseDate == ""
}

type printablesModelAnswer struct {
	Data struct {
		Print *printablesModel `json:"print"`
	} `json:"data"`
	Errors json.RawMessage `json:"errors"`
}

// fetchModel loads a model's metadata and file list. A token Printables turns
// away is renewed once through renewLogin. When that brings no working token,
// the model is asked for without one, which is all a public model needs; the
// token then leaves headers too, so the file downloads that follow go without it.
func (printables Printables) fetchModel(ctx context.Context, modelID string, userID int, headers map[string]string, renewLogin func() string) (*printablesModel, error) {
	query := fmt.Sprintf("{ print(id: %s) { name description price premium purchaseDate user { publicUsername } images { filePath } tags { name } stls { id name fileSize folder } slas { id name fileSize folder } gcodes { id name fileSize folder } otherFiles { id name fileSize folder } } }", modelID)
	body, _ := json.Marshal(map[string]string{"query": query})
	ask := func() (printablesModelAnswer, []byte, int, error) {
		var answer printablesModelAnswer
		response, status := printables.graphQLWithStatus(ctx, string(body), headers)
		parseFailure := json.Unmarshal(response, &answer)
		return answer, response, status, parseFailure
	}

	answer, response, status, parseFailure := ask()
	_, withToken := headers["Authorization"]
	// Printables often revokes access tokens earlier than their JWT exp claim says,
	// answering 401 without data. Fetch a fresh token and try once more.
	if answer.Data.Print == nil && withToken {
		if newToken := renewLogin(); newToken != "" {
			headers["Authorization"] = "Bearer " + newToken
			answer, response, status, parseFailure = ask()
		}
	}
	loginTurnedAway := answer.Data.Print == nil && withToken && status == http.StatusUnauthorized
	if loginTurnedAway {
		logModelWithoutData(modelID, true, response, parseFailure)
		delete(headers, "Authorization")
		withToken = false
		answer, response, status, parseFailure = ask()
		if answer.Data.Print != nil {
			logx.Errorf("[printables] user %d: the stored login was turned away and could not be renewed - model %s "+
				"was loaded without it. Private and paid models need the login fixed in Account Settings → Platforms → Printables.",
				userID, modelID)
		}
	}
	if answer.Data.Print != nil {
		return answer.Data.Print, nil
	}

	logModelWithoutData(modelID, withToken, response, parseFailure)
	if loginTurnedAway {
		return nil, MetadataError("error.printables_auth_failed:Printables turned the stored login away and "+
			"logging in again did not work. Model %s cannot be loaded without it. "+
			"Check the e-mail, password and 2FA seed in Account Settings → Platforms → Printables.", modelID)
	}
	detail := string(answer.Errors)
	// A clean answer without a model: Printables knows no such model, or does
	// not show it to this account.
	if status == http.StatusOK && parseFailure == nil && (detail == "" || detail == "null") {
		return nil, MetadataError(PrintablesUnavailable+":Printables no longer offers model %s to this account. "+
			"It was deleted or set to private.", modelID)
	}
	if detail == "" {
		detail = "no data"
	}
	return nil, MetadataError("Printables API returned no data for model %s. Error: %s. "+
		"The model may be private, deleted, or the API has changed.", modelID, detail)
}

// downloadLink asks for the link of one file. refusal is the reason Printables
// gave for handing out none, and "" when it gave no usable answer at all.
// fileType is the name Printables has for the list the file is in.
func (printables Printables) downloadLink(ctx context.Context, modelID, fileID, fileType string, headers map[string]string) (link, refusal string) {
	mutation := fmt.Sprintf(`mutation{getDownloadLink(printId:"%s",id:"%s",fileType:%s,source:model_detail){ok errors{field messages} output{files{id link} link}}}`, modelID, fileID, fileType)
	body, _ := json.Marshal(map[string]string{"query": mutation})
	var answer struct {
		Data struct {
			GetDownloadLink struct {
				Output struct {
					Link string `json:"link"`
				} `json:"output"`
				Errors []struct {
					Messages []string `json:"messages"`
				} `json:"errors"`
			} `json:"getDownloadLink"`
		} `json:"data"`
	}
	_ = json.Unmarshal(printables.graphQL(ctx, string(body), headers), &answer)
	var reasons []string
	for _, reported := range answer.Data.GetDownloadLink.Errors {
		reasons = append(reasons, reported.Messages...)
	}
	return answer.Data.GetDownloadLink.Output.Link, strings.Join(reasons, ", ")
}

// lockedModelError explains a refused paid model. Without a login Printables
// cannot know what was bought, so "not paid" would be a guess.
func lockedModelError(modelID string, headers map[string]string) error {
	if _, withToken := headers["Authorization"]; !withToken {
		return FilesError("error.printables_auth_failed:Printables did not accept the stored login, "+
			"and paid model %s cannot be loaded without it. "+
			"Check the e-mail, password and 2FA seed in Account Settings → Platforms → Printables.", modelID)
	}
	return FilesError(PrintablesRequiresPurchase+":Printables model %s is a paid model that is not unlocked "+
		"for your account: it was not bought, or the subscription is not active.", modelID)
}

func (printables Printables) Download(ctx context.Context, sourceURL string, owner Owner, progress func(step, label string, current, total int)) (Result, error) {
	// The numeric id is only for credentials; every path comes from owner.Layout.
	userID := owner.ID
	if progress == nil {
		progress = func(string, string, int, int) {}
	}

	match := printablesModelIDPattern.FindStringSubmatch(sourceURL)
	if match == nil {
		return Result{}, fmt.Errorf("Cannot extract Printables model ID from URL: %s", sourceURL)
	}
	modelID := match[1]

	bearer := printables.resolveToken(userID, progress)

	baseHeaders := map[string]string{
		"Content-Type": "application/json",
		"Accept":       "application/json",
		"User-Agent":   "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
		"Referer":      "https://www.printables.com/",
	}
	if bearer != "" {
		baseHeaders["Authorization"] = "Bearer " + bearer
	}

	// - Step 1: metadata + file lists --------------------
	progress("fetching_metadata", "", 0, 0)
	print, failure := printables.fetchModel(ctx, modelID, userID, baseHeaders, func() string {
		return printables.Deps.forceLogin(userID, "printables")
	})
	if failure != nil {
		return Result{}, failure
	}

	name := print.Name
	if name == "" {
		name = "Printables #" + modelID
	}
	author := print.User.PublicUsername
	var tags []string
	for _, tag := range print.Tags {
		if tag.Name != "" {
			tags = append(tags, tag.Name)
		}
	}

	tempDir, failure := makeTempDir(ctx, owner.Layout)
	if failure != nil {
		return Result{}, failure
	}

	// - Step 2: per file a getDownloadLink mutation, then the download ---
	downloadHeaders := map[string]string{
		"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
		"Referer":    "https://www.printables.com/model/" + modelID,
	}
	var files []DownloadedFile
	var missing []string
	linksGiven := 0
	listedFiles := print.allFiles()
	total := len(listedFiles)
	for index, listed := range listedFiles {
		// Without the parts the rest is not the design, and on a resync it would even
		// replace the parts already stored. A model that has no parts to offer is
		// complete with its print files, but never with instructions alone.
		if len(files) == 0 && (listed.fileType == "other" || listed.fileType != "stl" && len(print.Stls) > 0) {
			break
		}
		fileID := listed.ID.String()
		if fileID == "" {
			continue
		}
		filename := listed.Name
		if filename == "" {
			filename = fmt.Sprintf("file_%d", len(files))
			if listed.fileType == "stl" {
				filename += ".stl"
			}
		}
		folder := strings.TrimSpace(listed.Folder)

		safeName := sanitizeRel(filename)
		safeFolder := ""
		if folder != "" {
			safeFolder = sanitizeRel(folder)
		}
		relativePath := safeName
		if safeFolder != "" {
			relativePath = safeFolder + "/" + safeName
		}

		downloadURL, refusal := printables.downloadLink(ctx, modelID, fileID, listed.fileType, baseHeaders)
		if downloadURL == "" {
			logx.Errorf("[printables] model %s: no download link for file %s, reason: %s", modelID, fileID, refusal)
			// The lock is on the model, not on one file: with the first refusal the
			// answer is known, and asking for every other file only costs requests.
			if refusal != "" && linksGiven == 0 && print.paidButNotBought() {
				return Result{}, lockedModelError(modelID, baseHeaders)
			}
		}
		// Reported only now, so a locked model never looks like a running download.
		progress("downloading_files", "", index+1, total)
		if downloadURL == "" {
			missing = append(missing, relativePath)
			continue
		}
		linksGiven++

		subDirectory := tempDir
		if safeFolder != "" {
			subDirectory = filepath.Join(tempDir, safeFolder)
			_ = os.MkdirAll(subDirectory, 0o775)
		}
		tempPath := freeTempPath(subDirectory, filepath.Base(safeName))

		if !printables.torOrDirectDownloadFileTo(ctx, downloadURL, tempPath, downloadHeaders) {
			missing = append(missing, relativePath)
			continue
		}
		files = append(files, DownloadedFile{TempPath: tempPath, Name: relativePath})
	}

	if len(files) == 0 {
		message := fmt.Sprintf("%d file(s) found but none could be downloaded.", total)
		if total == len(print.OtherFiles) {
			message = "No model or print files found in model metadata."
		}
		return Result{}, FilesError("error.printables_no_files:Downloaded 0 files from Printables model %s. "+
			"The model may be private/paid (login required), have no downloadable model files, or the API has changed. %s", modelID, message)
	}

	// - Step 3: images -----------------------------
	var imageURLs []string
	for _, image := range print.Images {
		if image.FilePath != "" {
			imageURLs = append(imageURLs, "https://media.printables.com/"+image.FilePath)
		}
	}
	progress("downloading_images", "", 0, len(imageURLs))
	allImages := downloadAllImages(ctx, owner.Layout, imageURLs, progress)
	var coverPath string
	if len(allImages) > 0 {
		coverPath = allImages[0]
	}

	return Result{
		Name:        name,
		Description: print.Description,
		Author:      author,
		SourceID:    modelID,
		CoverPath:   coverPath,
		AllImages:   allImages,
		Tags:        tags,
		Files:       files,
		Missing:     missing,
	}, nil
}

// ValidateReason checks the credentials and names the part that is wrong, so the
// frontend can tell a wrong password from a missing or wrong 2FA seed.
func (printables Printables) ValidateReason(credentials Credentials) string {
	if credentials.Email == "" || credentials.Password == "" {
		return printablesInvalidCredentials
	}
	_, reason := printablesLogin(credentials.Email, credentials.Password, credentials.TOTP)
	return reason
}

// resolveToken returns the stored token while it is valid, otherwise one from
// autoLogin, persisted encrypted. Besides the stored expiry it honours the JWT
// exp claim, since Printables revokes tokens well before the 28 days.
func (printables Printables) resolveToken(userID int, progress func(string, string, int, int)) string {
	token, _ := printables.Deps.resolveToken(userID, "printables", progress)
	return token
}

// autoLoginPrintables returns the token alone, for use during a download.
func autoLoginPrintables(email, password, totpSecret string) string {
	token, _ := printablesLogin(email, password, totpSecret)
	return token
}

// printablesLogin runs the Prusa OAuth2 flow with PKCE. It returns the token
// plus an i18n key that, on failure, says what to fix.
func printablesLogin(email, password, totpSecret string) (token, reason string) {
	state := randHex(6)
	verifier := base64URL(randBytes(32))
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64URL(sum[:])
	redirectURI := "https://www.printables.com/login?state=" + state
	next := "/o/authorize/?client_id=" + printablesClientID +
		"&response_type=code&code_challenge=" + challenge +
		"&code_challenge_method=S256&scope=basic_info" +
		"&redirect_uri=" + url.QueryEscape(redirectURI)
	loginURL := prusaAccount + "/login/?next=" + url.QueryEscape(next)

	client := noRedirectClient()

	// Step 1: the login page, for the CSRF token and cookies.
	status1, header1, body1 := rawRequest(client, http.MethodGet, loginURL, "", map[string]string{
		"User-Agent": printablesUserAgent, "Accept": "text/html", "Accept-Language": "en-US,en;q=0.9",
	})
	if status1 != 200 || len(body1) == 0 {
		logx.Errorf("[printables] login: the Prusa login page answered HTTP %d", status1)
		return "", printablesLoginUnavailable
	}
	cookies := collectCookies(nil, header1)
	csrfToken := ""
	if csrfMatch := csrfPattern1.FindStringSubmatch(string(body1)); csrfMatch != nil {
		csrfToken = csrfMatch[1]
	} else if csrfMatch := csrfPattern2.FindStringSubmatch(string(body1)); csrfMatch != nil {
		csrfToken = csrfMatch[1]
	}
	if csrfToken == "" {
		logx.Errorf("[printables] login: the Prusa login page carries no CSRF token - the page has probably changed")
		return "", printablesLoginUnavailable
	}

	// Step 2: post the credentials without following the redirect.
	form := url.Values{
		"csrfmiddlewaretoken": {csrfToken},
		"next":                {next},
		"email":               {email},
		"password":            {password},
	}.Encode()
	status2, header2, _ := rawRequest(client, http.MethodPost, loginURL, form, map[string]string{
		"User-Agent": printablesUserAgent, "Referer": loginURL,
		"Content-Type": "application/x-www-form-urlencoded",
		"Accept":       "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9",
		"Origin": prusaAccount, "Cookie": strings.Join(cookies, "; "),
	})
	if status2 < 300 || status2 >= 400 {
		logx.Errorf("[printables] login: Prusa did not accept the e-mail and password (HTTP %d instead of a redirect)", status2)
		// The form shown again is a wrong password; anything else is not about it.
		if status2 != http.StatusOK {
			return "", printablesLoginUnavailable
		}
		return "", printablesInvalidCredentials
	}
	cookies = collectCookies(cookies, header2)
	currentURL := absLocation(header2.Get("Location"))
	// Where the login sent us, hop by hop, for the log when no code arrives.
	hops := []string{"login form " + describeLoginHop(status2, currentURL, nil)}

	// Step 3: follow the redirect chain until printables.com?code=…
	authCode := ""
	codeSent := false
	for index := 0; index < 8 && currentURL != ""; index++ {
		if parsed, failure := url.Parse(currentURL); failure == nil && (parsed.Host == "www.printables.com" || parsed.Host == "printables.com") {
			authCode = parsed.Query().Get("code")
			break
		}
		if destination := interstitialDestination(currentURL); destination != "" {
			hops = append(hops, "skipped the page in between")
			currentURL = destination
			continue
		}
		status3, header3, body3 := rawRequest(client, http.MethodGet, currentURL, "", map[string]string{
			"User-Agent": printablesUserAgent, "Cookie": strings.Join(cookies, "; "),
		})
		cookies = collectCookies(cookies, header3)
		pageURL := currentURL
		currentURL = absLocation(header3.Get("Location"))
		hops = append(hops, describeLoginHop(status3, currentURL, body3))
		if form, found, seen := findCodeForm(body3); status3 == 200 && currentURL == "" {
			target := form.target(pageURL)
			if !found || target == "" {
				logx.Errorf("[printables] login: stopped on a page without a field for a code, its fields: %q", seen)
				break
			}
			if codeSent {
				logx.Errorf("[printables] login: Prusa asked for a second code after accepting the first")
				break
			}
			if totpSecret == "" {
				logx.Errorf("[printables] login: Prusa accepted the password and asks for a code, but no 2FA seed is stored")
				return "", printablesTotpRequired
			}
			codeSent = true
			form.fields.Set(form.codeField, unusedTotp(totpSecret))
			status, header, page := rawRequest(client, http.MethodPost, target, form.fields.Encode(), map[string]string{
				"User-Agent": printablesUserAgent, "Referer": pageURL,
				"Content-Type": "application/x-www-form-urlencoded",
				"Accept":       "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.9",
				"Origin": prusaAccount, "Cookie": strings.Join(cookies, "; "),
			})
			cookies = collectCookies(cookies, header)
			currentURL = absLocation(header.Get("Location"))
			hops = append(hops, "code form "+describeLoginHop(status, currentURL, page))
			if status == 200 {
				logx.Errorf("[printables] login: Prusa did not accept the code made from the 2FA seed (field %q)", form.codeField)
				return "", printablesInvalidTotp
			}
			status3 = status
		}
		if status3 >= 400 {
			break
		}
	}
	if authCode == "" {
		logx.Errorf("[printables] login: the redirects after the login never reached Printables with a code "+
			"(a consent page may be asking for something). Hops: %s", strings.Join(hops, " → "))
		return "", printablesLoginUnavailable
	}

	// Step 4: exchange the auth code for an access_token.
	tokenForm := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {authCode},
		"client_id":     {printablesClientID},
		"code_verifier": {verifier},
		"redirect_uri":  {redirectURI},
	}.Encode()
	tokenRaw, _ := directPost(context.Background(), prusaAccount+"/o/token/", tokenForm, map[string]string{
		"User-Agent": printablesUserAgent, "Content-Type": "application/x-www-form-urlencoded",
	})
	var tokenResponse struct {
		AccessToken string `json:"access_token"`
	}
	_ = json.Unmarshal(tokenRaw, &tokenResponse)
	if tokenResponse.AccessToken == "" {
		logx.Errorf("[printables] login: the code was not exchanged for a token, answer: %s", logSnippet(tokenRaw))
		return "", printablesLoginUnavailable
	}
	return tokenResponse.AccessToken, ""
}

func noRedirectClient() *http.Client {
	return &http.Client{
		Timeout:       25 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// rawRequest performs one request without following redirects.
func rawRequest(client *http.Client, method, rawURL, body string, headers map[string]string) (int, http.Header, []byte) {
	var reader *strings.Reader
	if body != "" {
		reader = strings.NewReader(body)
	} else {
		reader = strings.NewReader("")
	}
	request, failure := http.NewRequest(method, rawURL, reader)
	if failure != nil {
		return 0, http.Header{}, nil
	}
	for key, value := range headers {
		request.Header.Set(key, value)
	}
	response, failure := client.Do(request)
	if failure != nil {
		return 0, http.Header{}, nil
	}
	defer response.Body.Close()
	output, _ := io.ReadAll(io.LimitReader(response.Body, maxResponseBytes))
	return response.StatusCode, response.Header, output
}

// collectCookies appends the name=value pairs, preserving order and dropping
// exact duplicates.
func collectCookies(existing []string, header http.Header) []string {
	seen := map[string]bool{}
	output := make([]string, 0, len(existing))
	for _, cookie := range existing {
		if !seen[cookie] {
			seen[cookie] = true
			output = append(output, cookie)
		}
	}
	for _, setCookie := range header["Set-Cookie"] {
		nameValue := setCookie
		if index := strings.IndexByte(nameValue, ';'); index >= 0 {
			nameValue = nameValue[:index]
		}
		nameValue = strings.TrimSpace(nameValue)
		if nameValue != "" && !seen[nameValue] {
			seen[nameValue] = true
			output = append(output, nameValue)
		}
	}
	return output
}

// interstitialDestination returns where a page that Prusa puts between the
// login and the authorization leads - an offer to set up a passkey, for one -
// so the login goes on there instead of stopping on a page meant for a person.
// Such a page names its destination in next. The login and authorization pages
// carry next as well, but they are steps of the flow, not detours. Only a path
// on Prusa's own site is followed.
func interstitialDestination(rawURL string) string {
	parsed, failure := url.Parse(rawURL)
	if failure != nil || parsed.Scheme+"://"+parsed.Host != prusaAccount {
		return ""
	}
	if strings.HasPrefix(parsed.Path, "/login") || strings.HasPrefix(parsed.Path, "/o/") {
		return ""
	}
	destination := parsed.Query().Get("next")
	if !strings.HasPrefix(destination, "/") || strings.HasPrefix(destination, "//") {
		return ""
	}
	return absLocation(destination)
}

var pageTitlePattern = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)

// describeLoginHop names one step of the login's redirect chain. Query values
// stay out of it - they carry the state and, at the end, the code itself - only
// their names are kept. A page that redirects nowhere is named by its title,
// which is what tells a second-factor or consent page from an error.
func describeLoginHop(status int, location string, page []byte) string {
	if location == "" {
		description := fmt.Sprintf("HTTP %d, no further redirect", status)
		if title := pageTitlePattern.FindSubmatch(page); title != nil {
			description += fmt.Sprintf(", page title %q", logSnippet(title[1]))
		}
		return description
	}
	parsed, failure := url.Parse(location)
	if failure != nil {
		return fmt.Sprintf("HTTP %d to an unreadable address", status)
	}
	var parameterNames []string
	for name := range parsed.Query() {
		parameterNames = append(parameterNames, name)
	}
	sort.Strings(parameterNames)
	description := fmt.Sprintf("HTTP %d to %s%s", status, parsed.Host, parsed.Path)
	if len(parameterNames) > 0 {
		description += " with " + strings.Join(parameterNames, ", ")
	}
	return description
}

func absLocation(location string) string {
	location = strings.TrimSpace(location)
	if location != "" && !strings.HasPrefix(location, "http") {
		return prusaAccount + location
	}
	return location
}

func tokenExpired(timestamp string) bool {
	for _, layout := range []string{"2006-01-02 15:04:05", time.RFC3339, "2006-01-02T15:04:05"} {
		if parsed, failure := time.Parse(layout, timestamp); failure == nil {
			return parsed.Before(time.Now())
		}
	}
	return false
}

func randBytes(length int) []byte {
	randomBytes := make([]byte, length)
	_, _ = rand.Read(randomBytes)
	return randomBytes
}

func randHex(length int) string { return hex.EncodeToString(randBytes(length)) }

func base64URL(raw []byte) string {
	return base64.RawURLEncoding.EncodeToString(raw)
}
