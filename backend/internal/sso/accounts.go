package sso

import (
	"database/sql"
	"errors"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"meshdepot/internal/publicid"
)

// What can stand between a person and an account. The text is the error key the
// sign-in page shows.
var (
	ErrNoAccount     = errors.New("error.sso_no_account")
	ErrEmailTaken    = errors.New("error.sso_email_taken")
	ErrAlreadyLinked = errors.New("error.sso_already_linked")
	ErrDeactivated   = errors.New("error.account_deactivated")
	ErrPasswordOwed  = errors.New("error.password_change_required")
	ErrPasswordFirst = errors.New("error.passkey_password_first")
)

const maxNameLength = 64

// SignIn returns the account a person signs in to. It is found by the
// provider's own identifier; name and address only matter the first time.
//
// The database has a single connection, so everything inside the transaction
// has to go through it.
func (service *Service) SignIn(settings Settings, person Person) (int, error) {
	transaction, failure := service.db.Begin()
	if failure != nil {
		return 0, failure
	}
	defer transaction.Rollback()

	userID, failure := findLinked(transaction, person)
	knownBefore := userID != 0
	if failure == nil && userID == 0 && settings.LinkByEmail && person.EmailVerified && person.Email != "" {
		userID, failure = linkByEmail(transaction, person)
	}
	if failure == nil && userID == 0 {
		if !settings.AutoCreate {
			return 0, ErrNoAccount
		}
		userID, failure = createAccount(transaction, person)
	}
	if failure != nil {
		return 0, failure
	}

	var state string
	var passwordFirst bool
	if failure := transaction.QueryRow("SELECT state, must_change_password = 1 AND password_temporary = 1 AND hash != '' FROM users WHERE id = ?", userID).
		Scan(&state, &passwordFirst); failure != nil {
		return 0, failure
	}
	if state != "active" {
		return 0, ErrDeactivated
	}
	// The new password is set without asking for the old one, so the temporary one
	// has to be shown first: the connection may be from whoever the reset locks out.
	// Not asked of somebody the address an administrator entered connects just now.
	if knownBefore && passwordFirst {
		return 0, ErrPasswordFirst
	}
	if failure := applyAdminGroup(transaction, settings, person, userID); failure != nil {
		return 0, failure
	}
	if _, failure := transaction.Exec(
		"UPDATE sso_identities SET email = ?, last_login_at = CURRENT_TIMESTAMP WHERE issuer = ? AND subject = ?",
		person.Email, person.Issuer, person.Subject); failure != nil {
		return 0, failure
	}
	return userID, transaction.Commit()
}

// Link connects a person to an account its owner is signed in to, replacing the
// connection it had at the same provider.
func (service *Service) Link(person Person, userID int) error {
	transaction, failure := service.db.Begin()
	if failure != nil {
		return failure
	}
	defer transaction.Rollback()
	var state string
	var owesPassword int
	if failure := transaction.QueryRow("SELECT state, must_change_password FROM users WHERE id = ?", userID).Scan(&state, &owesPassword); failure != nil {
		return failure
	}
	if state != "active" {
		return ErrDeactivated
	}
	// Reset since the connection was begun: it would outlive the reset.
	if owesPassword == 1 {
		return ErrPasswordOwed
	}
	owner, failure := findLinked(transaction, person)
	if failure != nil {
		return failure
	}
	if owner == userID {
		return nil
	}
	if owner != 0 {
		return ErrAlreadyLinked
	}
	if failure := removeIdentities(transaction, userID, person.Issuer); failure != nil {
		return failure
	}
	if failure := insertIdentity(transaction, person, userID); failure != nil {
		return failure
	}
	return transaction.Commit()
}

func findLinked(transaction *sql.Tx, person Person) (int, error) {
	var userID int
	failure := transaction.QueryRow("SELECT user_id FROM sso_identities WHERE issuer = ? AND subject = ?",
		person.Issuer, person.Subject).Scan(&userID)
	if errors.Is(failure, sql.ErrNoRows) {
		return 0, nil
	}
	return userID, failure
}

// linkByEmail returns 0 when no account carries the address. One that is
// already connected to somebody else at this provider stays with them, and an
// address the member entered proves nothing: it may be somebody else's, whose
// sign-in would then bring the account their role.
func linkByEmail(transaction *sql.Tx, person Person) (int, error) {
	var userID, connected, byMember int
	failure := transaction.QueryRow(`
		SELECT u.id, u.email_by_member, EXISTS (SELECT 1 FROM sso_identities i WHERE i.user_id = u.id AND i.issuer = ?)
		FROM users u WHERE u.email = ? COLLATE NOCASE ORDER BY u.id LIMIT 1`,
		person.Issuer, person.Email).Scan(&userID, &byMember, &connected)
	if errors.Is(failure, sql.ErrNoRows) {
		return 0, nil
	}
	if failure != nil {
		return 0, failure
	}
	if connected == 1 {
		return 0, ErrAlreadyLinked
	}
	if byMember == 1 {
		return 0, ErrEmailTaken
	}
	return userID, insertIdentity(transaction, person, userID)
}

// createAccount makes a member without a password: the empty hash matches none.
func createAccount(transaction *sql.Tx, person Person) (int, error) {
	if taken, failure := identifierTaken(transaction, person.Email); failure != nil {
		return 0, failure
	} else if taken {
		// Not connected by itself: that is what linking by e-mail is for, and it is
		// off or the address is not verified.
		return 0, ErrEmailTaken
	}
	name, failure := freeName(transaction, person.Name)
	if failure != nil {
		return 0, failure
	}
	var email any
	if person.Email != "" {
		email = person.Email
	}
	result, failure := transaction.Exec(
		"INSERT INTO users (name, email, email_by_member, hash, admin, must_change_password, state, public_id) VALUES (?, ?, ?, '', 0, 0, 'active', ?)",
		name, email, !person.EmailVerified, publicid.New())
	if failure != nil {
		return 0, failure
	}
	id, failure := result.LastInsertId()
	if failure != nil {
		return 0, failure
	}
	return int(id), insertIdentity(transaction, person, int(id))
}

func insertIdentity(transaction *sql.Tx, person Person, userID int) error {
	_, failure := transaction.Exec("INSERT INTO sso_identities (user_id, issuer, subject, email) VALUES (?, ?, ?, ?)",
		userID, person.Issuer, person.Subject, person.Email)
	return failure
}

// freeName appends a number until nobody else answers to the name: it signs in
// as well as the address does, so two accounts must not share it.
func freeName(transaction *sql.Tx, wanted string) (string, error) {
	base := cleanName(wanted)
	name := base
	for number := 2; ; number++ {
		taken, failure := identifierTaken(transaction, name)
		if failure != nil || !taken {
			return name, failure
		}
		name = base + " " + strconv.Itoa(number)
	}
}

func cleanName(raw string) string {
	name := strings.Join(strings.Fields(strings.Map(func(character rune) rune {
		if unicode.IsControl(character) {
			return ' '
		}
		return character
	}, raw)), " ")
	if characters := []rune(name); len(characters) > maxNameLength {
		name = strings.TrimSpace(string(characters[:maxNameLength]))
	}
	if name == "" {
		return "user"
	}
	return name
}

func identifierTaken(transaction *sql.Tx, value string) (bool, error) {
	if value == "" {
		return false, nil
	}
	var taken bool
	failure := transaction.QueryRow(
		"SELECT EXISTS (SELECT 1 FROM users WHERE email = ? COLLATE NOCASE OR name = ? COLLATE NOCASE)", value, value).Scan(&taken)
	return taken, failure
}

// applyAdminGroup follows the provider's group. It only ever takes back what it
// gave: an administrator appointed here keeps the role whatever the provider
// says, and nobody is demoted when no other administrator with a password is
// left.
func applyAdminGroup(transaction *sql.Tx, settings Settings, person Person, userID int) error {
	if settings.AdminGroup == "" || !person.GroupsKnown {
		return nil
	}
	var admin, byGroup int
	if failure := transaction.QueryRow(`
		SELECT u.admin, i.admin_by_group FROM users u JOIN sso_identities i ON i.user_id = u.id
		WHERE i.issuer = ? AND i.subject = ?`, person.Issuer, person.Subject).Scan(&admin, &byGroup); failure != nil {
		return failure
	}
	member := slices.Contains(person.Groups, settings.AdminGroup)
	switch {
	case member && admin == 0:
		admin, byGroup = 1, 1
	case !member && byGroup == 1:
		if admin == 1 && OtherPasswordAdmins(transaction, userID) == 0 {
			return nil
		}
		admin, byGroup = 0, 0
	default:
		return nil
	}
	if _, failure := transaction.Exec("UPDATE users SET admin = ? WHERE id = ?", admin, userID); failure != nil {
		return failure
	}
	_, failure := transaction.Exec("UPDATE sso_identities SET admin_by_group = ? WHERE issuer = ? AND subject = ?",
		byGroup, person.Issuer, person.Subject)
	return failure
}

// Identity is an account's connection as its owner sees it.
type Identity struct {
	Linked   bool
	Email    string
	LinkedAt string
}

// IdentityOf returns the connection at the provider that is configured now.
// After a change of provider the old ones no longer sign anybody in.
func (service *Service) IdentityOf(settings Settings, userID int) (Identity, error) {
	identity := Identity{Linked: true}
	failure := service.db.QueryRow(`SELECT email, created_at FROM sso_identities
		WHERE user_id = ? AND RTRIM(issuer, '/') = RTRIM(?, '/')`, userID, settings.Issuer).
		Scan(&identity.Email, &identity.LinkedAt)
	if errors.Is(failure, sql.ErrNoRows) {
		return Identity{}, nil
	}
	return identity, failure
}

// Unlink removes every connection of an account.
func (service *Service) Unlink(userID int) error {
	transaction, failure := service.db.Begin()
	if failure != nil {
		return failure
	}
	defer transaction.Rollback()
	if failure := removeIdentities(transaction, userID, ""); failure != nil {
		return failure
	}
	return transaction.Commit()
}

// removeIdentities takes away the connections of an account at one issuer, or at
// all of them when it is empty. A role the provider's group gave goes along:
// without the connection nothing would ever take it back.
func removeIdentities(transaction *sql.Tx, userID int, issuer string) error {
	const matching = "FROM sso_identities WHERE user_id = ? AND (? = '' OR issuer = ?)"
	var byGroup bool
	if failure := transaction.QueryRow("SELECT EXISTS (SELECT 1 "+matching+" AND admin_by_group = 1)",
		userID, issuer, issuer).Scan(&byGroup); failure != nil {
		return failure
	}
	if byGroup && OtherPasswordAdmins(transaction, userID) > 0 {
		if _, failure := transaction.Exec("UPDATE users SET admin = 0 WHERE id = ?", userID); failure != nil {
			return failure
		}
	}
	_, failure := transaction.Exec("DELETE "+matching, userID, issuer, issuer)
	return failure
}
