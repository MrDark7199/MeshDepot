// Command app is the single-binary backend of MeshDepot: HTTP API, embedded SPA,
// workers, scheduler, Tor and browser in one process.
package main

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"meshdepot/internal/dbutil"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"meshdepot/internal/activity"
	"meshdepot/internal/api"
	"meshdepot/internal/auth"
	"meshdepot/internal/browser"
	"meshdepot/internal/config"
	"meshdepot/internal/crypto"
	"meshdepot/internal/db"
	"meshdepot/internal/health"
	"meshdepot/internal/httpx"
	"meshdepot/internal/jobqueue"
	"meshdepot/internal/maildigest"
	"meshdepot/internal/notify"
	"meshdepot/internal/platforms"
	"meshdepot/internal/platforms/tor"
	"meshdepot/internal/quota"
	"meshdepot/internal/safego"
	"meshdepot/internal/scheduler"
	"meshdepot/internal/storage"
	"meshdepot/internal/translate"
	"meshdepot/internal/version"
	"meshdepot/internal/worker"

	"meshdepot/internal/logx"
)

// Docker's default grace period before SIGKILL is 10 s, so a longer wait would
// only be waited out by the kernel.
const workerShutdownWait = 8 * time.Second

// Node has to load Playwright first, which takes seconds on a cold container.
// 60 s leaves room for a slow host without making a failure look like a hang.
const resolverStartupWait = 60 * time.Second

func main() {
	configuration := config.Load()
	// Before anything logs: LOG_LEVEL decides what the rest of this run writes.
	// Fatal messages stay outside it - a container that dies has to say why.
	logx.Configure(configuration.LogLevel)

	if failure := validateConfig(configuration); failure != nil {
		log.Fatalf("[fatal] %v", failure)
	}

	// A missing resolver does not announce itself; it just makes MyMiniFactory
	// downloads come back empty one file at a time.
	if failure := platforms.WaitForResolver(configuration.PlaywrightURL, resolverStartupWait); failure != nil {
		log.Fatalf("[fatal] Firefox resolver not reachable at %q: %v. "+
			"It ships inside this image, its address comes from PLAYWRIGHT_URL (set in backend/Dockerfile) and docker-entrypoint.sh starts it - "+
			"check the container logs for '[playwright]' or '[entrypoint]' lines. "+
			"Override PLAYWRIGHT_URL only to move the resolver to another port or to point at one you run yourself; never set it empty.",
			configuration.PlaywrightURL, failure)
	}
	logx.Infof("[init] Firefox resolver ready: %s", configuration.PlaywrightURL)

	database, failure := db.Open(configuration.DBPath)
	if failure != nil {
		log.Fatalf("db open: %v", failure)
	}
	defer database.Close()
	if failure := db.InitSchema(database); failure != nil {
		log.Fatalf("db init: %v", failure)
	}
	logx.Infof("[init] SQLite ready: %s", configuration.DBPath)

	storage.New(configuration.BasePathData).ClearTemp()

	// Only these networks may say who the client is (login rate limiting depends on it).
	if invalid := httpx.SetTrustedProxies(configuration.TrustedProxies); len(invalid) > 0 {
		logx.Warnf("[init] TRUSTED_PROXIES: ignoring unparsable entries %v", invalid)
	}
	if len(configuration.TrustedProxies) > 0 {
		logx.Infof("[init] trusting the forwarding headers of %v", configuration.TrustedProxies)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stop := make(chan struct{})

	// nil when Tor is switched off: the platforms then go out directly.
	var torSupervisor *tor.Supervisor
	if tor.Enabled() {
		torSupervisor = tor.New(configuration.TorBin)
		safego.Go("tor-supervisor", func() {
			if failure := torSupervisor.Start(ctx); failure != nil {
				logx.Warnf("[tor] not started: %v (the platforms are asked directly)", failure)
			} else {
				logx.Infof("[tor] ready")
			}
		})
	} else {
		logx.Infof("[tor] switched off (TOR_SOCKS_ADDR is not set)")
	}

	browserLauncher := browser.New(configuration.ChromiumBin)
	// Counts every outbound request, including the ones a browser page pulls in on
	// its own. Nothing is blocked; the numbers are what the cooldown was missing.
	platforms.StartRequestAccounting(database, stop)
	browserLauncher.OnRequest = platforms.RecordBrowserRequest
	safego.Go("duplicate-images", func() {
		platforms.RemoveDuplicateImages(database, storage.New(configuration.BasePathData))
	})
	safego.Go("print-details", func() {
		platforms.FillPrintDetails(ctx, database, storage.New(configuration.BasePathData))
	})
	cryptoHelper := crypto.New(configuration.AppKey)
	platformDeps := platforms.Deps{DB: database, Crypto: cryptoHelper, Tor: torSupervisor, Browser: browserLauncher, Cfg: configuration}
	registry := platforms.New(platformDeps)

	// The same registry goes to the workers, the scheduler and the API, so
	// /admin/health can tell a loop that is idle from one that is gone.
	heartbeats := health.New()

	// One worker for imports and update checks: both fetch from the same platforms,
	// and a platform's cooldown and anti-bot pause only hold when every request to it
	// goes through the same runner.
	queueWorker := worker.NewQueueWorker(database, jobProcess(database, configuration, registry), cooldownFor(database))
	queueWorker.Heartbeat = heartbeats
	queueWorker.Start(stop)

	// Scheduler: forced library sync (flag) + auto-sync enqueue.
	backgroundScheduler := scheduler.New(database, func() { platforms.RunLibrarySync(platformDeps) })
	// Notification e-mails go out in batches: forty queued downloads would otherwise
	// be forty messages. The SMTP password is stored encrypted.
	backgroundScheduler.SendMailDigest = func() { maildigest.Send(database, cryptoHelper) }
	backgroundScheduler.MailDigestInterval = maildigest.Interval
	backgroundScheduler.CheckServerStorage = func() {
		free, total := storage.DiskSpace(configuration.BasePathData)
		notify.ServerStorageNearlyFull(database, free, total)
	}
	backgroundScheduler.Heartbeat = heartbeats
	backgroundScheduler.Start(stop)
	logx.Infof("[worker] download/sync workers + scheduler started")

	authService := auth.New(database, cryptoHelper, configuration.AppHTTPS)
	server := api.New(database, authService, cryptoHelper, configuration, registry, platformDeps)
	server.Health = heartbeats
	server.CancelJob = queueWorker.Cancel
	releases := version.NewChecker()
	releases.Start(stop)
	server.Releases = releases
	// Without timeouts a slow client can hold connections open indefinitely, and
	// every DB access funnels through a single connection.
	//
	// ReadHeaderTimeout is what stops Slowloris. ReadTimeout and WriteTimeout stay 0
	// deliberately: they cover the body and the response, and this server accepts
	// multi-hundred-MB uploads and streams long-lived downloads and SSE. Body size
	// is bounded by MaxBytesReader in the upload handlers instead.
	httpServer := &http.Server{
		Addr:              configuration.HTTPAddr,
		Handler:           server.Router(),
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		logx.Infof("[http] listening on %s", configuration.HTTPAddr)
		if failure := httpServer.ListenAndServe(); failure != nil && failure != http.ErrServerClosed {
			log.Fatalf("[http] server error: %v", failure)
		}
	}()

	signalChannel := make(chan os.Signal, 1)
	signal.Notify(signalChannel, syscall.SIGINT, syscall.SIGTERM)
	<-signalChannel
	logx.Infof("[app] shutdown…")
	close(stop)
	shutdownContext, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutdownCancel()
	_ = httpServer.Shutdown(shutdownContext)

	// A job cut between "files written" and "DB rows inserted" leaves a half-imported
	// design that no cleanup finds. Bounded, because a large model may need minutes
	// and the container supervisor will not wait - cancel() then tears the rest down.
	if !queueWorker.Wait(workerShutdownWait) {
		logx.Warnf("[worker] queue job still running, shutting down anyway")
	}
	cancel()
}

// validateConfig checks the settings the app cannot guess. It returns an error
// rather than exiting, so the rules stay testable.
func validateConfig(configuration config.Config) error {
	// The built-in default APP_KEY is public in the source tree, so every stored
	// credential would be encrypted with a key anyone can read.
	if configuration.AppKey == config.DefaultAppKey {
		return errors.New("APP_KEY is unset or still the built-in default - refusing to start. " +
			"All stored platform credentials would be encrypted with a publicly known key. " +
			"Set a unique, secret APP_KEY (>= 32 random characters) via the environment and restart.")
	}

	// No default listen address on purpose: the deployment decides the port, and the
	// Compose mapping and healthcheck derive from the same value. A silent fallback
	// would look like a broken container rather than a missing setting.
	if configuration.HTTPAddr == "" {
		return errors.New("HTTP_ADDR is unset - refusing to start. " +
			"It is the listen address of the HTTP server and comes from the deployment " +
			"(see the environment block of docker-compose.yml, where it follows APP_PORT). " +
			"Set it to an address of the form \":9000\" and restart.")
	}
	return nil
}

// jobProcess is the worker's Process: an import becomes a new design, an update
// a new version of the design it names. Everything around the two - claiming,
// cooldown, retries, the anti-bot pause - is the worker's and the same for both.
func jobProcess(database *sql.DB, configuration config.Config, registry platforms.Registry) func(context.Context, worker.Job) (int, error) {
	importDesign := importProcess(database, configuration, registry)
	updateDesign := updateProcess(database, configuration, registry)
	return func(ctx context.Context, job worker.Job) (int, error) {
		if job.Kind == jobqueue.KindUpdate {
			return job.DesignID, updateDesign(ctx, job)
		}
		return importDesign(ctx, job)
	}
}

// stepWriter mirrors the current phase of a job into its queue row, so the
// frontend shows the running category rather than a static "working…". Every
// downloader serves the same progress callback.
func stepWriter(database *sql.DB, jobID int) func(step string, current, total int) {
	return func(step string, current, total int) {
		dbutil.ExecLogged(database,
			"UPDATE job_queue SET current_step=?, step_current=?, step_total=?, progress=? WHERE id=?",
			step, current, total, stepPercent(step, current, total), jobID,
		)
	}
}

// storageLeft is asked before a download, not after: a job that cannot be kept
// should not fetch gigabytes first. The message is permanent, so the queue
// reports it once rather than retrying against a limit that will not move on its
// own.
func storageLeft(database *sql.DB, userID int) error {
	usage := quota.Of(database, userID)
	// Unknown is deliberately not permanent: the figures could not be read, which
	// is a reason to try again later, not to burn the job against a limit nobody
	// has seen.
	if usage.Unknown {
		return errors.New("error.storage_check_failed:Your storage use could not be checked just now. " +
			"The download stays in the queue and is tried again.")
	}
	if usage.Exceeded() {
		return errors.New("error.storage_quota_exceeded:Your storage limit is reached. " +
			"Delete designs or versions you no longer need, or ask an administrator for more space.")
	}
	return nil
}

// importProcess resolves the downloader, downloads, and saves into the library.
func importProcess(database *sql.DB, configuration config.Config, registry platforms.Registry) func(context.Context, worker.Job) (int, error) {
	return func(ctx context.Context, job worker.Job) (int, error) {
		if job.Platform == platforms.SharedLinkPlatform {
			return importShared(ctx, database, configuration, job)
		}
		downloader := registry.Get(job.Platform)
		if downloader == nil {
			return 0, errors.New("error.unsupported_url")
		}
		if failure := storageLeft(database, job.UserID); failure != nil {
			return 0, failure
		}
		owner := platforms.Owner{ID: job.UserID, Layout: storage.New(configuration.BasePathData).User(job.UserPublicID)}
		writeStep := stepWriter(database, job.ID)
		result, failure := downloader.Download(ctx, job.SourceURL, owner, func(step, _ string, current, total int) {
			activity.Touch(ctx)
			writeStep(step, current, total)
		})
		if failure != nil {
			return 0, failure
		}
		documents := loadDocuments(ctx, database, owner, 0, &result, writeStep)
		if failure := activity.Commit(ctx); failure != nil {
			return 0, failure
		}
		designID, failure := platforms.SaveDownload(database, owner, job.Platform, job.SourceURL, result)
		if failure != nil {
			return 0, failure
		}
		storeDocuments(database, owner, designID, documents)
		platforms.NoteMissing(database, designID, result.Missing)
		platforms.ResolvePendingCollections(database, job.UserID, job.Platform, result.SourceID, designID)
		afterImport(database, job.UserID, designID, result)
		return designID, interruption(result)
	}
}

// importShared fetches a design another MeshDepot shares by link.
func importShared(ctx context.Context, database *sql.DB, configuration config.Config, job worker.Job) (int, error) {
	if failure := storageLeft(database, job.UserID); failure != nil {
		return 0, failure
	}
	owner := platforms.Owner{ID: job.UserID, Layout: storage.New(configuration.BasePathData).User(job.UserPublicID)}
	writeStep := stepWriter(database, job.ID)
	designID, result, failure := platforms.ImportShared(ctx, database, owner, job.SourceURL, func(step, _ string, current, total int) {
		activity.Touch(ctx)
		writeStep(step, current, total)
	})
	if failure != nil {
		return 0, failure
	}
	afterImport(database, job.UserID, designID, result)
	return designID, nil
}

// afterImport does what follows once an imported design is stored.
func afterImport(database *sql.DB, userID, designID int, result platforms.Result) {
	// Fail-safe and a no-op when translation_enabled=0: translation must never break
	// the download.
	var description *string
	if result.Description != "" {
		description = &result.Description
	}
	translate.New(database).ApplyToDesign(designID, result.Name, description, true)
	// After the design is stored, so the figure the member is told about is the one
	// they can go and look at.
	notify.StorageNearlyFull(database, userID)
}

// loadDocuments fetches the guides beside the files; what fails counts as missing.
func loadDocuments(ctx context.Context, database *sql.DB, owner platforms.Owner, designID int, result *platforms.Result,
	writeStep func(string, int, int)) []platforms.Document {
	fetched, failed := platforms.FetchDocuments(ctx, database, owner, designID, result.Documents,
		func(step, _ string, current, total int) {
			activity.Touch(ctx)
			writeStep(step, current, total)
		})
	for _, document := range failed {
		result.Missing = append(result.Missing, document.Name)
	}
	return fetched
}

// storeDocuments never fails a job: the design itself is stored by now, and the
// next update check loads the documents again.
func storeDocuments(database *sql.DB, owner platforms.Owner, designID int, documents []platforms.Document) {
	if failure := platforms.SaveDocuments(database, owner, designID, documents); failure != nil {
		logx.Errorf("[documents] design %d: %v", designID, failure)
	}
}

// interruption tells the worker about a platform that stopped answering half way.
func interruption(result platforms.Result) error {
	if result.Interrupted == "" {
		return nil
	}
	return &platforms.InterruptedError{Reason: result.Interrupted}
}

// updateProcess reloads a design from its source_url and stores it as a new
// version. "Unchanged" counts as done.
func updateProcess(database *sql.DB, configuration config.Config, registry platforms.Registry) func(context.Context, worker.Job) error {
	return func(ctx context.Context, job worker.Job) error {
		var sourceURL, name string
		failure := database.QueryRow(
			"SELECT COALESCE(source_url,''), COALESCE(name,'') FROM designs WHERE id=? AND user_id=? LIMIT 1",
			job.DesignID, job.UserID,
		).Scan(&sourceURL, &name)
		if failure != nil || sourceURL == "" {
			return errors.New("error.unsupported_url")
		}
		// Before the mark, so the design is due again as soon as there is room.
		if failure := storageLeft(database, job.UserID); failure != nil {
			return failure
		}
		// Marked right away, or the auto-sync re-pulls this design every 10 min whether
		// or not the attempt succeeds.
		if _, failure := database.Exec("UPDATE designs SET last_synced_at=CURRENT_TIMESTAMP WHERE id=?", job.DesignID); failure != nil {
			logx.Errorf("[sync] design %d: the sync stamp could not be written, so the auto-sync will pull it again: %v",
				job.DesignID, failure)
		}
		platform := platforms.DetectPlatform(sourceURL)
		downloader := registry.Get(platform)
		if downloader == nil {
			return errors.New("error.unsupported_url")
		}
		writeStep := stepWriter(database, job.ID)
		owner := platforms.Owner{ID: job.UserID, Layout: storage.New(configuration.BasePathData).User(job.UserPublicID)}
		result, failure := downloader.Download(ctx, sourceURL, owner, func(step, _ string, current, total int) {
			activity.Touch(ctx)
			writeStep(step, current, total)
		})
		if failure != nil {
			if platforms.SourceGone(failure.Error()) {
				dbutil.ExecLogged(database, "UPDATE designs SET source_deleted=1 WHERE id=?", job.DesignID)
			}
			return failure
		}
		documents := loadDocuments(ctx, database, owner, job.DesignID, &result, writeStep)
		if failure := activity.Commit(ctx); failure != nil {
			return failure
		}
		dbutil.ExecLogged(database, "UPDATE designs SET source_deleted=0 WHERE id=? AND source_deleted<>0", job.DesignID)

		refreshMetadata(database, job.DesignID, result)
		platforms.AddTags(database, job.UserID, job.DesignID, result.Tags)
		platforms.AddImages(database, owner, job.DesignID, result.AllImages)

		changed, newVersion, fileCount, failure := platforms.SaveSyncVersion(database, owner, job.DesignID, result, func(_, _ string, current, total int) {
			// SaveSyncVersion reports per file; summarised for the category display.
			writeStep("creating_version", current, total)
		})
		if failure != nil {
			return failure
		}
		storeDocuments(database, owner, job.DesignID, documents)
		if !result.MissingArchive {
			platforms.NoteMissing(database, job.DesignID, result.Missing)
		}
		// Noted during the library sync, and resolved whether or not the version changed.
		platforms.ResolvePendingCollections(database, job.UserID, platform, result.SourceID, job.DesignID)
		if changed {
			designID := job.DesignID
			body := "Version " + newVersion + " with " + strconv.Itoa(fileCount) + " file(s) saved."
			if missing := platforms.MissingFiles(database, designID); len(missing) > 0 {
				body += "\n" + platforms.DescribeMissing(missing)
			}
			notify.User(database, job.UserID, "sync_update", "Update downloaded: "+name, body, &designID)
			notify.StorageNearlyFull(database, job.UserID)
		}
		return interruption(result)
	}
}

// stepPercent maps the phase to a coarse 0-99 %, refined within the file and
// image phases by the counter. 100 % is set by the worker on completion.
func stepPercent(step string, current, total int) int {
	switch step {
	case "authenticating":
		return 5
	case "fetching_metadata":
		return 15
	case "downloading_files":
		if total > 0 {
			return 25 + current*45/total // 25 … 70
		}
		return 25
	case "extracting_files":
		return 72
	case "downloading_images":
		if total > 0 {
			return 75 + current*15/total // 75 … 90
		}
		return 75
	case "creating_version":
		if total > 0 {
			return 90 + current*9/total // 90 … 99
		}
		return 92
	}
	return 0
}

// nullIfEmpty stores an empty field as NULL rather than "".
func nullIfEmpty(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func cooldownFor(database *sql.DB) func(string) int {
	return func(platform string) int {
		for _, key := range []string{"download_cooldown_" + platform, "download_cooldown_default"} {
			var value string
			if database.QueryRow("SELECT value FROM app_settings WHERE key=?", key).Scan(&value) == nil {
				if number, _ := strconv.Atoi(value); number > 0 {
					return number
				}
			}
		}
		return 0
	}
}
