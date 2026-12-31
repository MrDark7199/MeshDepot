package platforms

// Shared helpers of the platform downloaders: HTTP GET direct and through Tor,
// temp directories, cover download and token resolution.

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"meshdepot/internal/activity"
	"meshdepot/internal/browser"
	"meshdepot/internal/config"
	"meshdepot/internal/crypto"
	"meshdepot/internal/logx"
	"meshdepot/internal/platforms/tor"
	"meshdepot/internal/storage"
)

const (
	minSmallFileBytes    = 50
	minImageFileBytes    = 500
	minValidFileBytes    = 100
	defaultTimeoutSecond = 60
	apiTimeoutSecond     = 30
	userAgent            = "MeshDepot/1.0 (+https://github.com/meshdepot)"

	// The container runs with mem_limit 2g and shares its disk with the library, so
	// a platform answering with an endless stream must not fill either.
	maxDownloadBytes = 4 << 30 // 4 GiB
	// maxResponseBytes caps what is read into memory: API JSON, HTML, images.
	maxResponseBytes = 256 << 20 // 256 MiB
	// sniffBytes is how much of a response is inspected to tell a real file from an
	// HTML or JSON block page served with status 200.
	sniffBytes = 512
)

type Deps struct {
	DB      *sql.DB
	Crypto  *crypto.Crypto
	Tor     *tor.Supervisor // nil when Tor is switched off
	Browser *browser.Runner
	Cfg     config.Config
}

// newOutboundRequest builds a request with our User-Agent and the caller's
// headers. The URL is used as given: percent-escaping the path breaks presigned
// CDN URLs whose signature covers it.
func newOutboundRequest(ctx context.Context, method, rawURL, body string, headers map[string]string) (*http.Request, error) {
	var payload io.Reader
	if body != "" {
		payload = strings.NewReader(body)
	}
	request, failure := http.NewRequestWithContext(ctx, method, rawURL, payload)
	if failure != nil {
		return nil, failure
	}
	request.Header.Set("User-Agent", userAgent)
	for key, value := range headers {
		request.Header.Set(key, value)
	}
	return request, nil
}

// fetch performs one outbound request and reads the body, capped at
// maxResponseBytes. The single place the outbound policy lives; the four
// wrappers below differ only in client and method. (nil, 0) on a transport error.
func fetch(ctx context.Context, client *http.Client, method, rawURL, body string, headers map[string]string) ([]byte, int) {
	request, failure := newOutboundRequest(ctx, method, sanitizeURL(rawURL), body, headers)
	if failure != nil {
		return nil, 0
	}
	response, failure := client.Do(request)
	if failure != nil {
		recordRequest(rawURL, requestKindAPI, 0)
		return nil, 0
	}
	defer response.Body.Close()
	recordRequest(rawURL, requestKindAPI, response.StatusCode)
	activity.Touch(ctx)
	output, _ := io.ReadAll(io.LimitReader(activity.Reader(ctx, response.Body), maxResponseBytes))
	return output, response.StatusCode
}

func apiClient() *http.Client {
	return &http.Client{Timeout: apiTimeoutSecond * time.Second}
}

func directGet(ctx context.Context, rawURL string, headers map[string]string) ([]byte, int) {
	return fetch(ctx, &http.Client{Timeout: defaultTimeoutSecond * time.Second}, http.MethodGet, rawURL, "", headers)
}

// directGetWith is directGet through a caller-supplied client, so an address
// that came from a client can be fetched through the guarded one.
func directGetWith(ctx context.Context, client *http.Client, rawURL string, headers map[string]string) ([]byte, int) {
	return fetch(ctx, client, http.MethodGet, rawURL, "", headers)
}

func directPost(ctx context.Context, rawURL, body string, headers map[string]string) ([]byte, int) {
	return fetch(ctx, apiClient(), http.MethodPost, rawURL, body, headers)
}

// torGet rotates the circuit beforehand.
func (deps Deps) torGet(ctx context.Context, rawURL string, headers map[string]string) ([]byte, int) {
	if deps.Tor == nil {
		return nil, 0
	}
	if failure := deps.Tor.NewCircuit(); failure != nil {
		logx.Warnf("[tor] new circuit failed, the old one stays: %v", failure)
	}
	client, failure := deps.Tor.HTTPClient(defaultTimeoutSecond * time.Second)
	if failure != nil {
		return nil, 0
	}
	return fetch(ctx, client, http.MethodGet, rawURL, "", headers)
}

// torPost does not rotate the circuit: a POST usually continues a session.
func (deps Deps) torPost(ctx context.Context, rawURL, body string, headers map[string]string) ([]byte, int) {
	if deps.Tor == nil {
		return nil, 0
	}
	client, failure := deps.Tor.HTTPClient(apiTimeoutSecond * time.Second)
	if failure != nil {
		return nil, 0
	}
	return fetch(ctx, client, http.MethodPost, rawURL, body, headers)
}

// storeImage downloads one image into the user's staging directory and returns
// the absolute path, or "" when the URL yields nothing usable: too small,
// unreachable, or not one of the allowed raster formats. suffix only keeps names
// apart within the same nanosecond.
func storeImage(ctx context.Context, user storage.UserLayout, imageURL string, suffix int) string {
	return storeImageWith(ctx, user, imageURL, suffix, false)
}

// storeImageGuarded is storeImage for an address a client supplied.
func storeImageGuarded(ctx context.Context, user storage.UserLayout, imageURL string, suffix int) string {
	return storeImageWith(ctx, user, imageURL, suffix, true)
}

func storeImageWith(ctx context.Context, user storage.UserLayout, imageURL string, suffix int, guarded bool) string {
	if imageURL == "" {
		return ""
	}
	// Staged in the user's temp directory: the design id only exists once the row
	// does, so SaveDownload moves the file into the pictures directory afterwards.
	directory := filepath.Join(user.Temp(), "images")
	if failure := storage.MkdirAll(directory); failure != nil {
		return ""
	}
	var body []byte
	if guarded {
		body, _ = directGetWith(ctx, guardedDownloadClient(), imageURL, nil)
	} else {
		body, _ = directGet(ctx, imageURL, nil)
	}
	if len(body) <= minImageFileBytes {
		return ""
	}
	extension, ok := imageExtension(body)
	if !ok {
		return ""
	}
	filename := fmt.Sprintf("cover_%d_%d.%s", time.Now().UnixNano(), suffix, extension)
	staged := filepath.Join(directory, filename)
	if failure := storage.WriteFile(staged, body); failure != nil {
		return ""
	}
	// Moved into the design by the time the job ends, or never.
	context.AfterFunc(ctx, func() { _ = os.Remove(staged) })
	return staged
}

// downloadAllImages stores the usable ones. progress reports the
// "downloading_images" phase per image, which would otherwise be a single moment
// invisible to the polling.
func downloadAllImages(ctx context.Context, user storage.UserLayout, imageURLs []string, progress func(step, label string, current, total int)) []string {
	return downloadAllImagesWith(ctx, user, imageURLs, progress, false)
}

// downloadAllImagesGuarded is the same for addresses a client supplied.
func downloadAllImagesGuarded(ctx context.Context, user storage.UserLayout, imageURLs []string) []string {
	return downloadAllImagesWith(ctx, user, imageURLs, nil, true)
}

func downloadAllImagesWith(ctx context.Context, user storage.UserLayout, imageURLs []string,
	progress func(step, label string, current, total int), guarded bool) []string {

	var saved []string
	for index, imageURL := range imageURLs {
		if progress != nil {
			progress("downloading_images", "", index+1, len(imageURLs))
		}
		storedPath := ""
		if guarded {
			storedPath = storeImageGuarded(ctx, user, imageURL, len(saved))
		} else {
			storedPath = storeImage(ctx, user, imageURL, len(saved))
		}
		if storedPath != "" {
			saved = append(saved, storedPath)
		}
	}
	return saved
}

// downloadFileTo writes the response to destPath without holding the file in
// memory, and leaves nothing behind when the response is not a usable file.
//
// The buffered alternative costs a 500 MB heap for a 500 MB 3MF, against a 2 GiB
// container limit and several jobs in flight. It only existed for the soft-block
// check - several platforms answer a blocked download with an error page and
// status 200 - and sniffing the first sniffBytes answers that just as well.
func downloadFileTo(ctx context.Context, client *http.Client, rawURL, destPath string, headers map[string]string) bool {
	ctx, stop := activity.Watch(ctx, transferIdle, errTransferIdle)
	defer stop()
	request, failure := newOutboundRequest(ctx, http.MethodGet, sanitizeURL(rawURL), "", headers)
	if failure != nil {
		return false
	}
	response, failure := client.Do(request)
	if failure != nil {
		return false
	}
	defer response.Body.Close()
	if response.StatusCode >= 400 {
		return false
	}
	head := make([]byte, sniffBytes)
	received := activity.Reader(ctx, response.Body)
	headLength, _ := io.ReadFull(received, head)
	head = head[:headLength]
	if !isFileBody(head) {
		return false
	}
	output, failure := os.Create(destPath)
	if failure != nil {
		return false
	}
	written, copyFailure := io.Copy(output, io.LimitReader(
		io.MultiReader(bytes.NewReader(head), received), maxDownloadBytes))
	closeFailure := output.Close()
	if copyFailure != nil || closeFailure != nil || written < minSmallFileBytes {
		_ = os.Remove(destPath)
		return false
	}
	return true
}

// torOrDirectGet asks through Tor, and directly when Tor is switched off or does
// not get through.
func (deps Deps) torOrDirectGet(ctx context.Context, rawURL string, headers map[string]string) ([]byte, int) {
	if body, status := deps.torGet(ctx, rawURL, headers); status != 0 {
		return body, status
	}
	return directGet(ctx, rawURL, headers)
}

// torOrDirectPost is the same for a POST.
func (deps Deps) torOrDirectPost(ctx context.Context, rawURL, body string, headers map[string]string) ([]byte, int) {
	if answer, status := deps.torPost(ctx, rawURL, body, headers); status != 0 {
		return answer, status
	}
	return directPost(ctx, rawURL, body, headers)
}

// torOrDirectDownloadFileTo tries three Tor circuits and then the direct way,
// which is the only one when Tor is switched off.
func (deps Deps) torOrDirectDownloadFileTo(ctx context.Context, rawURL, destPath string, headers map[string]string) bool {
	for attempt := 1; attempt <= 3 && deps.Tor != nil; attempt++ {
		if deps.torDownloadFileTo(ctx, rawURL, destPath, headers) {
			return true
		}
	}
	return downloadFileTo(ctx, downloadClient(), rawURL, destPath, headers)
}

// torDownloadFileTo is downloadFileTo through a fresh Tor circuit.
func (deps Deps) torDownloadFileTo(ctx context.Context, rawURL, destPath string, headers map[string]string) bool {
	if deps.Tor == nil || ctx.Err() != nil {
		return false
	}
	if failure := deps.Tor.NewCircuit(); failure != nil {
		logx.Warnf("[tor] new circuit failed, the old one stays: %v", failure)
	}
	client, failure := deps.Tor.HTTPClient(0)
	if failure != nil {
		return false
	}
	return downloadFileTo(ctx, client, rawURL, destPath, headers)
}

// downloadClient has no time limit of its own: how long a file takes says
// nothing, only how long nothing of it arrived - see transferIdle.
func downloadClient() *http.Client {
	return &http.Client{}
}

const (
	// transferIdle is how long a file transfer may stand still.
	transferIdle = 2 * time.Minute
	// downloadTimeout limits a whole transfer from an address this server did not
	// choose, where a trickle may be on purpose.
	downloadTimeout = 600 * time.Second
)

var errTransferIdle = errors.New("the transfer stood still")

// A variable so tests can point it at a stand-in server.
var thingiverseHost = "https://api.thingiverse.com"

// thingiverseAPI returns the decoded JSON, or nil on error or invalid JSON, and
// the status: 0 when there was no answer.
func thingiverseAPI(ctx context.Context, path, token string) (any, int) {
	headers := map[string]string{}
	if token != "" {
		headers["Authorization"] = "Bearer " + token
	}
	body, status := directGet(ctx, thingiverseHost+path, headers)
	if body == nil {
		return nil, status
	}
	var decoded any
	if json.Unmarshal(body, &decoded) != nil {
		return nil, status
	}
	return decoded, status
}

func sanitizeURL(raw string) string {
	parsed, failure := url.Parse(raw)
	if failure != nil || parsed.Scheme == "" || parsed.Host == "" {
		return raw
	}
	segments := strings.Split(parsed.Path, "/")
	for index, segment := range segments {
		segments[index] = url.PathEscape(segment)
	}
	output := parsed.Scheme + "://" + parsed.Host + strings.Join(segments, "/")
	if parsed.RawQuery != "" {
		output += "?" + parsed.RawQuery
	}
	return output
}

func makeTempDir(ctx context.Context, user storage.UserLayout) (string, error) {
	directory := filepath.Join(user.Temp(),
		fmt.Sprintf("dl_%d_%d", time.Now().UnixNano(), os.Getpid()))
	if failure := storage.MkdirAll(directory); failure != nil {
		return "", failure
	}
	// What is kept has been moved out by the time the job ends. Whatever is left is
	// from one that failed or was cancelled.
	context.AfterFunc(ctx, func() { _ = os.RemoveAll(directory) })
	return directory, nil
}

var coverFilenamePattern = regexp.MustCompile(`[^\w.\-]`)

// downloadCover returns the absolute path of the staged title image.
func downloadCover(ctx context.Context, user storage.UserLayout, imageURL string) string {
	return storeImage(ctx, user, imageURL, os.Getpid())
}

// SVG is deliberately absent: it is a document format that can carry <script>,
// and these files are served from the app's own origin.
var imageExtensions = map[string]string{
	"image/jpeg": "jpg",
	"image/png":  "png",
	"image/gif":  "gif",
	"image/webp": "webp",
}

// imageExtension reads the format from the bytes. The URL extension cannot be
// trusted - a platform may point at .../x.svg, and http.ServeFile derives the
// Content-Type from it, so arbitrary HTML would be served on the app origin with
// the viewer's session in reach.
func imageExtension(body []byte) (string, bool) {
	contentType := http.DetectContentType(body)
	if index := strings.IndexByte(contentType, ';'); index >= 0 {
		contentType = strings.TrimSpace(contentType[:index])
	}
	extension, ok := imageExtensions[strings.ToLower(contentType)]
	return extension, ok
}

// PlatformToken returns the user's decrypted platform token. Tokens come from
// the account alone; there is no server-wide fallback.
func (deps Deps) PlatformToken(userID int, platform string) string {
	var encrypted sql.NullString
	failure := deps.DB.QueryRow(
		"SELECT token FROM platform_accounts WHERE user_id = ? AND platform = ? LIMIT 1",
		userID, platform,
	).Scan(&encrypted)
	if failure == nil && encrypted.Valid && encrypted.String != "" {
		if decrypted, ok := deps.Crypto.Decrypt(encrypted.String, userID); ok {
			return decrypted
		}
	}
	return ""
}

func sanitizeFileName(name string) string {
	return coverFilenamePattern.ReplaceAllString(name, "_")
}

const totpAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

// generateTotp computes the 6-digit code (30-second window, HMAC-SHA1).
func generateTotp(secret string) string {
	secret = strings.ToUpper(strings.ReplaceAll(secret, " ", ""))
	var buffer uint64
	var bits uint
	var key []byte
	for index := 0; index < len(secret); index++ {
		position := strings.IndexByte(totpAlphabet, secret[index])
		if position < 0 {
			continue
		}
		buffer = buffer<<5 | uint64(position)
		bits += 5
		if bits >= 8 {
			bits -= 8
			key = append(key, byte(buffer>>bits))
		}
	}
	counter := uint64(time.Now().Unix() / 30)
	counterBytes := make([]byte, 8)
	binary.BigEndian.PutUint64(counterBytes, counter)
	hasher := hmac.New(sha1.New, key)
	hasher.Write(counterBytes)
	sum := hasher.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	code := (binary.BigEndian.Uint32(sum[offset:offset+4]) & 0x7fffffff) % 1000000
	return fmt.Sprintf("%06d", code)
}

// streamDownload streams a URL to disk and returns the written size and HTTP
// status, for the 403 and magic-byte checks.
func streamDownload(ctx context.Context, rawURL, destPath string, headers map[string]string) (int64, int) {
	budget := int64(maxDownloadBytes)
	return streamDownloadWith(ctx, downloadClient(), rawURL, destPath, headers, &budget)
}

// streamDownloadGuarded is streamDownload for an address this server did not
// choose: every connection is checked against the private ranges. outboundguard.go
// explains why that belongs at the socket rather than at the URL.
func streamDownloadGuarded(ctx context.Context, rawURL, destPath string, headers map[string]string) (int64, int) {
	budget := int64(maxDownloadBytes)
	return streamDownloadWith(ctx, guardedDownloadClient(), rawURL, destPath, headers, &budget)
}

// streamDownloadWith treats a file that goes over the budget as a failed one.
// Whatever was transferred is taken off the budget, also when it came to nothing.
func streamDownloadWith(ctx context.Context, client *http.Client, rawURL, destPath string, headers map[string]string, budget *int64) (int64, int) {
	ctx, stop := activity.Watch(ctx, transferIdle, errTransferIdle)
	defer stop()
	// Unsanitised: these are presigned CDN links whose signature covers the path.
	request, failure := newOutboundRequest(ctx, http.MethodGet, rawURL, "", headers)
	if failure != nil {
		return 0, 0
	}
	response, failure := client.Do(request)
	if failure != nil {
		recordRequest(rawURL, requestKindDownload, 0)
		return 0, 0
	}
	defer response.Body.Close()
	recordRequest(rawURL, requestKindDownload, response.StatusCode)
	// Status first: creating the file before checking left a 0-byte corpse behind
	// every 403.
	if response.StatusCode >= 400 {
		return 0, response.StatusCode
	}
	if response.ContentLength > *budget {
		return 0, response.StatusCode
	}
	output, failure := os.Create(destPath)
	if failure != nil {
		return 0, response.StatusCode
	}
	written, copyFailure := io.Copy(output, io.LimitReader(activity.Reader(ctx, response.Body), *budget+1))
	*budget -= written
	closeFailure := output.Close()
	if copyFailure != nil || closeFailure != nil || *budget < 0 {
		// A truncated file would pass the size checks in SaveDownload and land in the
		// library as a corrupt model.
		_ = os.Remove(destPath)
		return 0, response.StatusCode
	}
	return written, response.StatusCode
}

// jwtExpired reads the exp claim. Anything that is not a JWT, a cookie for
// instance, counts as not expired.
func jwtExpired(token string) bool {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return false
	}
	payload, failure := base64.RawURLEncoding.DecodeString(parts[1])
	if failure != nil {
		payload, failure = base64.StdEncoding.DecodeString(parts[1])
		if failure != nil {
			return false
		}
	}
	var claims struct {
		Exp int64 `json:"exp"`
	}
	if json.Unmarshal(payload, &claims) != nil || claims.Exp == 0 {
		return false
	}
	return time.Now().Unix() >= claims.Exp
}

// uniqueStrings preserves order. Not slices.Compact: that drops only consecutive
// duplicates and would need a sort first.
func uniqueStrings(values []string) []string {
	seen := map[string]bool{}
	output := make([]string, 0, len(values))
	for _, value := range values {
		if !seen[value] {
			seen[value] = true
			output = append(output, value)
		}
	}
	return output
}

func mapStrings(values []string, transform func(string) string) []string {
	output := make([]string, len(values))
	for index, value := range values {
		output[index] = transform(value)
	}
	return output
}
