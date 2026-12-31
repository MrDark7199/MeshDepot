package api

import (
	"database/sql"
	"fmt"
	"io"
	"meshdepot/internal/coerce"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"meshdepot/internal/dbutil"
	"meshdepot/internal/httpx"
	"meshdepot/internal/jobqueue"
	"meshdepot/internal/platforms"
	"meshdepot/internal/publicid"
	"meshdepot/internal/storage"
	"meshdepot/internal/translate"
)

// Translation fragments: the German display translations as name_de and
// description_de next to the canonical fields (designs alias d).
const translationSelect = `, tr_name_de.content AS name_de, tr_desc_de.content AS description_de`

const translationJoin = `
	LEFT JOIN design_translations tr_name_de ON tr_name_de.design_id = d.id AND tr_name_de.field = 'name' AND tr_name_de.lang = 'de'
	LEFT JOIN design_translations tr_desc_de ON tr_desc_de.design_id = d.id AND tr_desc_de.field = 'description' AND tr_desc_de.lang = 'de'`

// maxTagFilters caps the tag ids the filter accepts - each adds a self-join.
const maxTagFilters = 20

// maxCustomFieldFilters caps the custom-field conditions one request may carry;
// each adds a subquery.
const maxCustomFieldFilters = 10

// designID resolves the outward public id to designs.id; ok=false means a 404 or
// 500 was written. The rowid never leaves the process: it is sequential, so a
// link to design 70 told its reader that 1..69 exist.
func (server *Server) designID(responseWriter http.ResponseWriter, request *http.Request, name string) (int, bool) {
	id, found, failure := publicid.ResolveIn(server.DB, "designs", request.PathValue(name))
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return 0, false
	}
	if !found {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return 0, false
	}
	return id, true
}

// requireOwnership loads a design and checks ownership; ok=false means a
// response was written. A design belonging to someone else is answered with 404
// rather than 403, which would confirm the id exists.
func (server *Server) requireOwnership(responseWriter http.ResponseWriter, designID, currentUserID int) (designRow, bool) {
	design, found, failure := loadDesign(server.DB, designID)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return designRow{}, false
	}
	if !found || design.UserID != currentUserID {
		httpx.Error(responseWriter, http.StatusNotFound, "error.not_found")
		return designRow{}, false
	}
	return design, true
}

// DesignsIndex returns visible designs (own and shared) with filters, pagination
// and attached tags.
func (server *Server) DesignsIndex(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	search := strings.TrimSpace(queryStr(request, "search", ""))
	platform := queryStr(request, "source_platform", "")
	if platform == "" {
		platform = queryStr(request, "platform", "")
	}
	tagIDsParam := queryStr(request, "tag_ids", "")
	sharedOnly := queryBool(request, "shared_only")
	showHidden := queryBool(request, "show_hidden")
	page := max(1, queryInt(request, "page", 1))
	perPage := min(1000, max(1, queryInt(request, "per_page", 50)))
	offset := (page - 1) * perPage
	// Applied globally, before the pagination, or each page would be an
	// independently sorted updated_at window.
	sortField := queryStr(request, "sort", "updated_at")
	if sortField != "name" && sortField != "platform" && sortField != "updated_at" {
		sortField = "updated_at"
	}
	sortDir := queryStr(request, "dir", "desc")
	if sortDir != "asc" {
		sortDir = "desc"
	}

	sharedSelect := `SELECT d.*, df.id AS current_file_id, df.version AS current_version,
		df.filename, df.size_bytes, df.file_count, 1 AS is_shared, u.name AS shared_by_name` + translationSelect + `
		FROM design_shares ds
		JOIN designs d ON d.id = ds.design_id
		JOIN users u ON u.id = ds.owner_user_id
		LEFT JOIN design_files df ON df.design_id = d.id AND df.is_current = 1` + translationJoin

	// Sorting and pagination happen in SQL: doing it in memory materialized 10.000
	// rows to serve a page of 50.
	orderClause := " ORDER BY " + sortColumn(sortField) + " " + strings.ToUpper(sortDir) + ", id DESC"

	// The filters hold for the own designs and the shared ones alike. Hiding is
	// not among them: it is what the owner did with a design in the own library.
	whereClause := ""
	args := []any{}
	if search != "" {
		whereClause += " AND (d.name LIKE ? ESCAPE '\\' OR d.author LIKE ? ESCAPE '\\' OR d.description LIKE ? ESCAPE '\\')"
		like := likePattern(search)
		args = append(args, like, like, like)
	}
	if platform != "" {
		whereClause += " AND d.source_platform = ?"
		args = append(args, platform)
	}
	// Filters on the user's own fields, sent as cf_<field id>=<value>. The field is
	// required to belong to the reader, so a borrowed id matches nothing rather
	// than reaching into somebody else's fields.
	customFilters := 0
	for parameter, values := range request.URL.Query() {
		if !strings.HasPrefix(parameter, "cf_") || len(values) == 0 || strings.TrimSpace(values[0]) == "" {
			continue
		}
		fieldID, failure := strconv.Atoi(strings.TrimPrefix(parameter, "cf_"))
		if failure != nil || fieldID <= 0 {
			httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_input")
			return
		}
		customFilters++
		if customFilters > maxCustomFieldFilters {
			httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.too_many_filters")
			return
		}
		wanted := strings.TrimSpace(values[0])

		// "No" on a yes/no field means everything that is not a yes - a stored no as
		// well as a design nobody ever set it on. Matching "0" alone would find only
		// the first, and the difference is not one a reader has in mind.
		var fieldType string
		_ = server.DB.QueryRow("SELECT field_type FROM custom_fields WHERE id = ? AND user_id = ?",
			fieldID, currentUserID).Scan(&fieldType)
		if fieldType == "boolean" && wanted == "0" {
			whereClause += ` AND EXISTS (SELECT 1 FROM custom_fields f WHERE f.id = ? AND f.user_id = ?)
				AND NOT EXISTS (SELECT 1 FROM design_custom_values v
					WHERE v.design_id = d.id AND v.field_id = ? AND v.value = '1')`
			args = append(args, fieldID, currentUserID, fieldID)
			continue
		}

		// A multiselect holds its values as a JSON array, so the match runs over the
		// entries rather than over the text - "A1" must not match "A1 mini".
		if fieldType == "multiselect" {
			whereClause += ` AND EXISTS (SELECT 1 FROM design_custom_values v
				JOIN custom_fields f ON f.id = v.field_id
				JOIN json_each(v.value) choice
				WHERE v.design_id = d.id AND f.user_id = ? AND f.id = ?
				  AND json_valid(v.value) AND choice.value = ?)`
			args = append(args, currentUserID, fieldID, wanted)
			continue
		}

		whereClause += ` AND EXISTS (SELECT 1 FROM design_custom_values v
			JOIN custom_fields f ON f.id = v.field_id
			WHERE v.design_id = d.id AND f.user_id = ? AND f.id = ? AND v.value = ?)`
		args = append(args, currentUserID, fieldID, wanted)
	}

	// Every tag id becomes its own JOIN (AND semantics). Only validated ints are
	// interpolated and the count is capped: an unparsable id silently became
	// tag_id = 0, and ?tag_ids=1,1,1,… built an arbitrarily large self-join.
	tagJoin := ""
	if tagIDsParam != "" {
		rawIDs := strings.Split(tagIDsParam, ",")
		if len(rawIDs) > maxTagFilters {
			httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.too_many_tag_filters")
			return
		}
		for index, rawTagID := range rawIDs {
			id, failure := strconv.Atoi(strings.TrimSpace(rawTagID))
			if failure != nil || id <= 0 {
				httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_input")
				return
			}
			tagJoin += fmt.Sprintf(" JOIN design_tags dt%d ON dt%d.design_id = d.id AND dt%d.tag_id = %d", index, index, index, id)
		}
	}

	// since_id is gone with the numeric ids: it filtered by rowid, which no client
	// is told any more.
	query := sharedSelect + tagJoin + " WHERE ds.shared_with_user_id = ?" + whereClause
	queryArgs := append([]any{currentUserID}, args...)
	if !sharedOnly {
		ownClause := " WHERE d.user_id = ?"
		if !showHidden {
			ownClause += " AND d.is_hidden = 0"
		}
		// One result set, so the database can sort and paginate across both.
		query = `SELECT d.*, df.id AS current_file_id, df.version AS current_version,
			df.filename, df.size_bytes, df.file_count, 0 AS is_shared, NULL AS shared_by_name` + translationSelect + `
			FROM designs d
			LEFT JOIN design_files df ON df.design_id = d.id AND df.is_current = 1` + translationJoin + tagJoin +
			ownClause + whereClause + " UNION ALL " + query
		queryArgs = append(queryArgs, queryArgs...)
	}

	var total int
	if failure := server.DB.QueryRow("SELECT COUNT(*) FROM ("+query+")", queryArgs...).Scan(&total); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	pagedDesigns, failure := dbutil.QueryMaps(server.DB,
		"SELECT * FROM ("+query+")"+orderClause+" LIMIT ? OFFSET ?",
		append(queryArgs, perPage, offset)...)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	server.attachTags(pagedDesigns, currentUserID)
	withoutOwnerNotes(pagedDesigns, currentUserID)
	httpx.Success(responseWriter, map[string]any{"items": pagedDesigns, "total": total})
}

// sortColumn maps the sort parameter to a column, comparing names
// case-insensitively as the previous in-memory sort did.
func sortColumn(sortField string) string {
	switch sortField {
	case "name":
		return "LOWER(name)"
	case "platform":
		return "source_platform"
	default:
		return "updated_at"
	}
}

// withoutOwnerNotes blanks the private notes of designs that belong to somebody
// else: sharing a design hands over the design, not what its owner wrote down
// about it.
func withoutOwnerNotes(designs []map[string]any, currentUserID int) {
	for _, design := range designs {
		if coerce.Int(design["user_id"]) != currentUserID {
			design["notes"] = nil
		}
	}
}

func (server *Server) DesignsShow(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "id")
	if !ok {
		return
	}
	design, ok := server.fetchRow(responseWriter, `
		SELECT d.*,
			CASE WHEN d.user_id != ? THEN 1 ELSE 0 END AS is_shared,
			shared_u.name AS shared_by_name`+translationSelect+`
		FROM designs d
		LEFT JOIN design_shares ds_check ON ds_check.design_id = d.id AND ds_check.shared_with_user_id = ?
		LEFT JOIN users shared_u ON shared_u.id = ds_check.owner_user_id`+translationJoin+`
		WHERE d.id = ? AND (d.user_id = ? OR ds_check.shared_with_user_id = ?)
		LIMIT 1`, currentUserID, currentUserID, designID, currentUserID, currentUserID)
	if !ok {
		return
	}
	tags, _ := dbutil.QueryMaps(server.DB, `
		SELECT t.id, t.name, t.color,
			(SELECT COUNT(*) FROM design_tags dt2 WHERE dt2.tag_id = t.id) AS usage_count
		FROM design_tags dt JOIN tags t ON t.id = dt.tag_id
		WHERE dt.design_id = ? ORDER BY usage_count DESC, t.name ASC`, designID)
	design["tags"] = tags
	images, _ := dbutil.QueryMaps(server.DB, "SELECT * FROM design_images WHERE design_id = ? ORDER BY sort_order ASC, created_at ASC", designID)
	design["images"] = images
	// Read through the reader's own fields, so a shared design shows the reader
	// their fields and no values rather than the owner's.
	design["custom_fields"] = customValuesFor(server.DB, designID, currentUserID)
	design["sync_blocked_reason"] = ""
	if coerce.StringOr(design["source_url"], "") != "" && coerce.Int(design["user_id"]) == currentUserID {
		if ok, reason := server.platformCredsOK(coerce.StringOr(design["source_platform"], ""), currentUserID); !ok {
			design["sync_blocked_reason"] = reason
		}
	}
	if coerce.Int(design["user_id"]) == currentUserID {
		shares, _ := dbutil.QueryMaps(server.DB, `
			SELECT ds.id, ds.shared_with_user_id, u.name AS shared_with_name,
				u.email AS shared_with_email, ds.created_at
			FROM design_shares ds JOIN users u ON u.id = ds.shared_with_user_id
			WHERE ds.design_id = ? AND ds.owner_user_id = ? ORDER BY u.name ASC`, designID, currentUserID)
		design["shares"] = shares
	} else {
		design["shares"] = []any{}
	}
	withoutOwnerNotes([]map[string]any{design}, currentUserID)
	httpx.Success(responseWriter, design)
}

func (server *Server) DesignsStore(responseWriter http.ResponseWriter, request *http.Request) {
	var body map[string]any
	_ = httpx.DecodeJSON(request, &body)
	name, _ := body["name"].(string)
	if strings.TrimSpace(name) == "" {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.name_required")
		return
	}
	// Checked on the way in as well as on update: a design created with a dead
	// source url is one the sync can never resolve.
	sourceURL, ok := normalizeSourceURL(coerce.StringOr(body["source_url"], ""))
	if !ok {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_url")
		return
	}
	body["source_url"] = sourceURL
	platform := coerce.StringOr(body["source_platform"], "manual")
	insertResult, failure := server.DB.Exec(
		`INSERT INTO designs (user_id, public_id, name, description, source_url, source_platform, source_id, category, license, author)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		userID(request), publicid.New(), name, nullStr(body["description"]), nullStr(body["source_url"]), platform,
		nullStr(body["source_id"]), nullStr(body["category"]), nullStr(body["license"]), nullStr(body["author"]))
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.internal")
		return
	}
	id, _ := insertResult.LastInsertId()
	row, ok := server.fetchRow(responseWriter, "SELECT * FROM designs WHERE id = ? LIMIT 1", id)
	if !ok {
		return
	}
	httpx.SuccessStatus(responseWriter, http.StatusCreated, row, "Design created")
}

var designUpdatable = []string{"name", "description", "source_url", "source_platform", "source_id", "category", "license", "author", "rating", "print_time_minutes", "notes", "is_hidden"}
var designIntFields = map[string]bool{"rating": true, "print_time_minutes": true, "is_hidden": true}

// hostLabel is one label of a hostname: letters, digits and hyphens, and no
// hyphen at either end.
var hostLabel = regexp.MustCompile(`^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$`)

// normalizeSourceURL validates the source url and returns what should be stored;
// an empty value is kept. The column feeds the link in the UI and the sync, so
// merely parsing is not enough - "http://a" has a host and no such site exists.
// A registrable name is required: two labels with a letters-only tld, or an IP.
// The scheme may be left out and is prefixed rather than refused.
func normalizeSourceURL(raw string) (string, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", true
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	parsed, failure := url.Parse(raw)
	if failure != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", false
	}
	if !validHostname(parsed.Hostname()) {
		return "", false
	}
	return parsed.String(), true
}

func validHostname(host string) bool {
	if host == "" {
		return false
	}
	if net.ParseIP(host) != nil {
		return true
	}
	labels := strings.Split(strings.TrimSuffix(host, "."), ".")
	if len(labels) < 2 {
		return false
	}
	for _, label := range labels {
		if len(label) > 63 || !hostLabel.MatchString(label) {
			return false
		}
	}
	// The tld carries no digits or hyphens, which is what separates a real address
	// from a typo like "http://afeefafefefaffefef".
	tld := labels[len(labels)-1]
	if len(tld) < 2 {
		return false
	}
	for _, character := range tld {
		if character < 'a' || character > 'z' {
			if character < 'A' || character > 'Z' {
				return false
			}
		}
	}
	return true
}

// DesignsUpdate changes existing fields of a design.
func (server *Server) DesignsUpdate(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "id")
	if !ok {
		return
	}
	if _, ok := server.requireOwnership(responseWriter, designID, currentUserID); !ok {
		return
	}
	var body map[string]any
	_ = httpx.DecodeJSON(request, &body)
	if value, present := body["source_url"]; present {
		normalized, ok := normalizeSourceURL(coerce.StringOr(value, ""))
		if !ok {
			httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.invalid_url")
			return
		}
		// Stored with the scheme the input may have left out, so the sync and the
		// outgoing link get an address they can use.
		body["source_url"] = normalized
	}
	var assignments []string
	var args []any
	if edited, changed := server.editedFields(designID, body); changed {
		assignments, args = append(assignments, "edited_fields = ?"), append(args, edited)
	}
	for _, field := range designUpdatable {
		value, present := body[field]
		if !present {
			continue
		}
		assignments = append(assignments, field+" = ?")
		if designIntFields[field] {
			args = append(args, nullInt(value))
		} else {
			args = append(args, value)
		}
	}
	if len(assignments) > 0 {
		args = append(args, designID)
		if _, failure := server.DB.Exec("UPDATE designs SET "+strings.Join(assignments, ", ")+" WHERE id = ?", args...); failure != nil {
			httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
			return
		}
	}

	// Values of the user's own fields, addressed by field id. Sent as a map so a
	// field left out keeps what it had.
	if raw, present := body["custom_values"]; present {
		if values, ok := raw.(map[string]any); ok {
			storeCustomValues(server.DB, designID, currentUserID, values)
		}
	}

	// Re-translate into canonical EN plus the display languages; storeOriginal=false
	// keeps the platform originals for the sync. A dead endpoint leaves the input
	// saved rather than failing the update.
	if _, hasName := body["name"]; hasName || hasKey(body, "description") {
		var name string
		var description sql.NullString
		if server.DB.QueryRow("SELECT name, description FROM designs WHERE id=?", designID).Scan(&name, &description) == nil {
			var descriptionPointer *string
			if description.Valid {
				descriptionPointer = &description.String
			}
			translate.New(server.DB).ApplyToDesign(designID, name, descriptionPointer, false)
		}
	}
	httpx.SuccessMessage(responseWriter, nil, "Updated")
}

// editedFields adds the fields of body that differ from what is stored to the
// ones the owner has already made their own. The form sends every field, so
// being sent says nothing.
func (server *Server) editedFields(designID int, body map[string]any) (string, bool) {
	stored, found, failure := dbutil.QueryMap(server.DB,
		"SELECT name, description, author, edited_fields FROM designs WHERE id = ?", designID)
	if failure != nil || !found {
		return "", false
	}
	edited := strings.Fields(strings.ReplaceAll(coerce.StringOr(stored["edited_fields"], ""), ",", " "))
	changed := false
	for _, field := range []string{"name", "description", "author"} {
		value, sent := body[field]
		if sent && !slices.Contains(edited, field) && coerce.StringOr(value, "") != coerce.StringOr(stored[field], "") {
			edited, changed = append(edited, field), true
		}
	}
	return strings.Join(edited, ","), changed
}

func hasKey(body map[string]any, key string) bool {
	_, ok := body[key]
	return ok
}

func (server *Server) DesignsDestroy(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "id")
	if !ok {
		return
	}
	if _, ok := server.requireOwnership(responseWriter, designID, currentUserID); !ok {
		return
	}
	// Read the content before the rows go: the cascade takes the entries with the
	// design, and nothing would connect it to its blobs afterwards.
	released := entriesToRelease(server.DB, "df.design_id = ?", designID)

	// Remembered before the row is gone, so the library sync does not hand the
	// design straight back on its next run.
	if request.URL.Query().Get("exclude_from_sync") == "1" {
		server.excludeDesignFromSync(designID, currentUserID)
	}

	// The row first, the files after: a directory removed up front would be gone
	// even if the delete failed.
	if _, failure := server.DB.Exec("DELETE FROM designs WHERE id = ?", designID); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	user := server.userLayout(request)
	_ = os.RemoveAll(user.Design(designID))
	releaseEntries(user, released)
	httpx.SuccessMessage(responseWriter, nil, "Deleted")
}

// excludeDesignFromSync notes a design's platform origin so the library sync
// skips it. A design uploaded by hand has no origin and nothing to note.
func (server *Server) excludeDesignFromSync(designID, currentUserID int) {
	row, found, failure := dbutil.QueryMap(server.DB,
		"SELECT source_platform, source_id, source_url FROM designs WHERE id = ? AND user_id = ?",
		designID, currentUserID)
	if failure != nil || !found {
		return
	}
	platform := coerce.StringOr(row["source_platform"], "")
	sourceID := coerce.StringOr(row["source_id"], "")
	sourceURL := coerce.StringOr(row["source_url"], "")
	if platform == "" || platform == "manual" || (sourceID == "" && sourceURL == "") {
		return
	}
	dbutil.ExecLogged(server.DB, `INSERT OR IGNORE INTO sync_exclusions
		(user_id, source_platform, source_id, source_url) VALUES (?, ?, ?, ?)`,
		currentUserID, platform, sourceID, sourceURL)
}

func (server *Server) DesignsSync(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "id")
	if !ok {
		return
	}
	design, ok := server.requireOwnership(responseWriter, designID, currentUserID)
	if !ok {
		return
	}
	if design.SourceURL == "" {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.no_source_url")
		return
	}
	// The same check the download queue makes, before anything is queued.
	if ok, reason := server.platformCredsOK(design.SourcePlatform, currentUserID); !ok {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, reason)
		return
	}
	// Asked for by a person, so it goes ahead of the scheduler's checks. A check
	// that cannot be confirmed as new is reported rather than queued twice.
	added, failure := jobqueue.EnqueueUpdate(server.DB, currentUserID, designID, false)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if !added {
		httpx.SuccessMessage(responseWriter, map[string]any{"design_id": request.PathValue("id"), "status": "already_queued"}, "Already queued")
		return
	}
	httpx.SuccessMessage(responseWriter, map[string]any{"design_id": request.PathValue("id"), "status": "queued"}, "Sync queued")
}

// DesignsDuplicates finds possible duplicates by source_url and name. SQLite has
// no SOUNDEX, so the name match is a LIKE prefix.
func (server *Server) DesignsDuplicates(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "id")
	if !ok {
		return
	}
	design, ok := server.requireOwnership(responseWriter, designID, currentUserID)
	if !ok {
		return
	}
	duplicates := []map[string]any{}
	// Keyed by public id. The design itself is excluded by both queries; this guards
	// a candidate matching on the url as well as on the name.
	seen := map[string]bool{}
	collect := func(rows []map[string]any) {
		for _, candidate := range rows {
			if id := coerce.StringOr(candidate["id"], ""); id != "" && !seen[id] {
				seen[id] = true
				duplicates = append(duplicates, candidate)
			}
		}
	}
	if design.SourceURL != "" {
		rows, _ := dbutil.QueryMaps(server.DB, "SELECT public_id AS id, name, source_url, cover_path FROM designs WHERE user_id = ? AND source_url = ? AND id != ? LIMIT 5", currentUserID, design.SourceURL, designID)
		collect(rows)
	}
	prefix := strings.ToLower(design.Name)
	if len(prefix) > 10 {
		prefix = prefix[:10]
	}
	rows, _ := dbutil.QueryMaps(server.DB, "SELECT public_id AS id, name, source_url, cover_path FROM designs WHERE user_id = ? AND id != ? AND LOWER(name) LIKE ? ESCAPE '\\' LIMIT 5", currentUserID, designID, likePattern(prefix))
	collect(rows)
	httpx.Success(responseWriter, duplicates)
}

func (server *Server) DesignCollections(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "id")
	if !ok {
		return
	}
	// The read-only view hides hidden collections; the edit form asks with
	// include_hidden, so a design already in one can still be removed from it.
	hiddenClause := "AND c.is_hidden = 0"
	if request.URL.Query().Get("include_hidden") == "1" {
		hiddenClause = ""
	}
	rows, _ := dbutil.QueryMaps(server.DB, `
		SELECT c.* FROM collections c
		JOIN design_collections dc ON dc.collection_id = c.id
		WHERE dc.design_id = ? AND c.user_id = ? `+hiddenClause+`
		ORDER BY c.name ASC`, designID, currentUserID)
	httpx.Success(responseWriter, rows)
}

var platformPatterns = map[string]*regexp.Regexp{
	"thingiverse": regexp.MustCompile(`(?i)(?:thing[:\-/])(\d+)`),
	"printables":  regexp.MustCompile(`model/(\d+)`),
	"makerworld":  regexp.MustCompile(`(?i)models/(\d+)`),
	"thangs":      regexp.MustCompile(`(?i)(?:model|3dmodel)/(\d+)`),
}

func (server *Server) DesignsCheckUrl(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	sourceURL := strings.TrimSpace(queryStr(request, "url", ""))
	noResult := map[string]any{"exists": false, "design": nil}
	if sourceURL == "" {
		httpx.Success(responseWriter, noResult)
		return
	}
	// The address as it is first: it also finds designs from websites that are no
	// platform.
	known, found, failure := dbutil.QueryMap(server.DB, "SELECT public_id AS id, name FROM designs WHERE user_id = ? AND source_url = ? LIMIT 1", currentUserID, sourceURL)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	if found {
		httpx.Success(responseWriter, map[string]any{"exists": true, "design": known})
		return
	}
	platform := detectPlatform(sourceURL)
	if platform == "" {
		httpx.Success(responseWriter, noResult)
		return
	}
	sourceID := extractSourceID(platform, sourceURL)
	if sourceID == "" {
		httpx.Success(responseWriter, noResult)
		return
	}
	design, found, failure := dbutil.QueryMap(server.DB, "SELECT public_id AS id, name FROM designs WHERE user_id = ? AND source_platform = ? AND source_id = ? LIMIT 1", currentUserID, platform, sourceID)
	if failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	httpx.Success(responseWriter, map[string]any{"exists": found, "design": design})
}

// detectPlatform delegates to platforms.DetectPlatform, so both layers share the
// same host-anchored logic - a substring match would be an SSRF vector.
func detectPlatform(url string) string {
	return platforms.DetectPlatform(url)
}

var cults3dSlugPattern = regexp.MustCompile(`(?i)cults3d\.com/[^/]+/3d-model/([^/]+/[^/?#]+)`)
var cults3dIDPattern = regexp.MustCompile(`/3d-model/.*?-(\d+)(?:[/?#]|$)`)
var myMiniFactoryObjectPattern = regexp.MustCompile(`(?i)myminifactory\.com/object/([^/?#]+)`)
var trailingIDPattern = regexp.MustCompile(`-(\d+)$`)

func extractSourceID(platform, url string) string {
	switch platform {
	case "cults3d":
		if match := cults3dSlugPattern.FindStringSubmatch(url); match != nil {
			return match[1]
		}
		if match := cults3dIDPattern.FindStringSubmatch(url); match != nil {
			return match[1]
		}
		return strings.TrimRight(url[strings.LastIndex(url, "/")+1:], "/")
	case "myminifactory":
		if match := myMiniFactoryObjectPattern.FindStringSubmatch(url); match != nil {
			if id := trailingIDPattern.FindStringSubmatch(match[1]); id != nil {
				return id[1]
			}
			return match[1]
		}
		return ""
	default:
		if pattern := platformPatterns[platform]; pattern != nil {
			if match := pattern.FindStringSubmatch(url); match != nil {
				return match[1]
			}
		}
		return ""
	}
}

func (server *Server) attachTags(designs []map[string]any, currentUserID int) {
	if len(designs) == 0 {
		return
	}
	designIDs := make([]any, 0, len(designs))
	placeholders := make([]string, 0, len(designs))
	for _, design := range designs {
		designIDs = append(designIDs, coerce.Int(design["id"]))
		placeholders = append(placeholders, "?")
	}
	args := append([]any{currentUserID}, designIDs...)
	rows, _ := dbutil.QueryMaps(server.DB, `
		SELECT dt.design_id, t.id, t.name, t.color,
			(SELECT COUNT(*) FROM design_tags dt2 WHERE dt2.tag_id = t.id
			   AND dt2.design_id IN (SELECT id FROM designs WHERE user_id = ?)) AS usage_count
		FROM design_tags dt JOIN tags t ON t.id = dt.tag_id
		WHERE dt.design_id IN (`+strings.Join(placeholders, ",")+`)
		ORDER BY usage_count DESC, t.name ASC`, args...)
	byDesign := map[int][]map[string]any{}
	for _, row := range rows {
		designID := coerce.Int(row["design_id"])
		byDesign[designID] = append(byDesign[designID], map[string]any{"id": row["id"], "name": row["name"], "color": row["color"]})
	}
	for _, design := range designs {
		tagList := byDesign[coerce.Int(design["id"])]
		if tagList == nil {
			tagList = []map[string]any{}
		}
		design["tags"] = tagList
	}
}

func (server *Server) DesignsFetchCover(responseWriter http.ResponseWriter, request *http.Request) {
	currentUserID := userID(request)
	designID, ok := server.designID(responseWriter, request, "id")
	if !ok {
		return
	}
	design, ok := server.requireOwnership(responseWriter, designID, currentUserID)
	if !ok {
		return
	}
	if design.SourceURL == "" {
		httpx.Error(responseWriter, http.StatusUnprocessableEntity, "error.no_source_url")
		return
	}
	coverPath := server.downloadCover(design.SourceURL, design.SourcePlatform, server.owner(request), designID)
	if coverPath == "" {
		httpx.Error(responseWriter, http.StatusBadGateway, "error.cover_fetch_failed")
		return
	}
	if _, failure := server.DB.Exec("UPDATE designs SET cover_path = ? WHERE id = ?", coverPath, designID); failure != nil {
		httpx.Error(responseWriter, http.StatusInternalServerError, "error.server")
		return
	}
	httpx.Success(responseWriter, map[string]any{"cover_path": coverPath})
}

// downloadCover fetches the cover (Thingiverse REST, Printables GraphQL) and
// stores it as the design's cover.{ext}.
func (server *Server) downloadCover(url, platform string, owner platforms.Owner, designID int) string {
	imageURL := ""
	switch {
	case platform == "thingiverse":
		if match := regexp.MustCompile(`thing:(\d+)`).FindStringSubmatch(url); match != nil {
			token := server.Deps.PlatformToken(owner.ID, "thingiverse")
			body := httpGet(fmt.Sprintf("https://api.thingiverse.com/things/%s/images", match[1]), map[string]string{"Authorization": "Bearer " + token})
			imageURL = jsonPath(body, "0.sizes.0.url")
		}
	case platform == "printables":
		if match := regexp.MustCompile(`printables\.com/model/(\d+)`).FindStringSubmatch(url); match != nil {
			query := `{"query":"query{print(id:` + match[1] + `){ image{filePath} }}"}`
			body := httpPostJSON("https://api.printables.com/graphql/", query)
			if filePath := jsonPath(body, "data.print.image.filePath"); filePath != "" {
				imageURL = "https://media.printables.com/" + filePath
			}
		}
	}
	if imageURL == "" {
		return ""
	}
	data := httpGetBytes(imageURL)
	if len(data) == 0 {
		return ""
	}
	destination := owner.Layout.Cover(designID, filepath.Ext(imageURL))
	if failure := storage.WriteFile(destination, data); failure != nil {
		return ""
	}
	return owner.Layout.Rel(destination)
}

func httpGet(url string, headers map[string]string) string {
	return string(httpDo(url, "GET", "", headers))
}

func httpGetBytes(url string) []byte { return httpDo(url, "GET", "", nil) }

func httpPostJSON(url, body string) string {
	return string(httpDo(url, "POST", body, map[string]string{"Content-Type": "application/json"}))
}

// outboundClient serves the metadata and cover fetches below. They run inside
// HTTP handlers, so they need a deadline: a platform that accepts the connection
// and then stalls would block the handler goroutine forever, and io.LimitReader
// bounds the size rather than the time. A dedicated client, because a Timeout on
// http.DefaultClient would change every other user of the process-wide default.
var outboundClient = &http.Client{Timeout: 30 * time.Second}

func httpDo(url, method, body string, headers map[string]string) []byte {
	var reader io.Reader
	if body != "" {
		reader = strings.NewReader(body)
	}
	request, failure := http.NewRequest(method, url, reader)
	if failure != nil {
		return nil
	}
	for key, value := range headers {
		request.Header.Set(key, value)
	}
	response, failure := outboundClient.Do(request)
	if failure != nil {
		return nil
	}
	defer response.Body.Close()
	output, _ := io.ReadAll(io.LimitReader(response.Body, 32<<20))
	return output
}
