package main

import (
	"database/sql"
	"strings"

	"meshdepot/internal/logx"
	"meshdepot/internal/platforms"
	"meshdepot/internal/translate"
)

// refreshMetadata takes over what an update check read about a design. Two
// things stay as they are: a field its owner changed by hand, and one the
// platform sent nothing for - an answer with a gap is not a deleted text.
func refreshMetadata(database *sql.DB, designID int, result platforms.Result) {
	var edited string
	if failure := database.QueryRow("SELECT edited_fields FROM designs WHERE id=?", designID).Scan(&edited); failure != nil {
		logx.Errorf("[sync] design %d: the metadata was not refreshed: %v", designID, failure)
		return
	}
	mayReplace := func(field, value string) bool {
		return strings.TrimSpace(value) != "" && !strings.Contains(","+edited+",", ","+field+",")
	}
	update := func(field, value string) {
		// Compared, so a check that found nothing new writes nothing.
		if _, failure := database.Exec("UPDATE designs SET "+field+"=? WHERE id=? AND "+field+" IS NOT ?",
			value, designID, value); failure != nil {
			logx.Errorf("[sync] design %d: the refreshed %s was not stored: %v", designID, field, failure)
		}
	}

	if mayReplace("author", result.Author) {
		update("author", result.Author)
	}
	translator := translate.New(database)
	if !translator.Enabled() {
		if mayReplace("description", result.Description) {
			update("description", result.Description)
		}
		return
	}
	// The fields hold the English translation, so the platform's text is compared
	// with the original it was made from.
	var changed []translate.Field
	for _, field := range []translate.Field{{Name: "name", Text: result.Name}, {Name: "description", Text: result.Description}} {
		if mayReplace(field.Name, field.Text) && translator.OriginalOf(designID, field.Name) != field.Text {
			changed = append(changed, field)
		}
	}
	translator.ApplyFields(designID, changed, true)
}
