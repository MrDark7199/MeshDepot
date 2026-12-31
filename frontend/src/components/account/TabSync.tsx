import { Show, createSignal, onCleanup } from 'solid-js'
import { Icon } from '../Icon'
import { api } from '../../services/api'
import { DESIGN_UPDATE_MIN_DAYS } from '../../settings/format'
import { Actions, ConfirmDialog, Field, Loading, Notice, SaveButton, Section, ToggleRow } from '../../settings/ui'
import type { SyncState, User } from '../../types'
import { MANUAL_SYNC_COOLDOWN_SECONDS, createCooldown } from '../../utils/cooldown'
import { NOTIFICATION_PREFERENCES } from './TabNotifications'
import { errorKey } from '../../utils/errorMessage'
import { resetDirty } from '../../utils/unsavedChanges'

/** How often this account's designs are checked, and the two runs by hand. */

export function TabSync(props: { user: User; translate: any; showToast: (message: string, variant?: string) => void }) {
  const [prefs, setPrefs] = createSignal<Record<string, number | null>>({})
  const [enabled, setEnabled] = createSignal(true)
  const [days, setDays] = createSignal('7')
  const [loaded, setLoaded] = createSignal(false)
  // Saving writes the notification choices along; without knowing them it would
  // put the defaults in their place.
  const [loadError, setLoadError] = createSignal('')
  const [saving, setSaving] = createSignal(false)
  const [syncingAll, setSyncingAll] = createSignal(false)
  // Server-wide library-sync switch; while it is off the manual trigger below
  // would only be rejected, so it is replaced by the reason.
  const [librarySyncEnabled, setLibrarySyncEnabled] = createSignal(true)
  // Server-wide design-update switch and interval floor. The floor outranks the
  // value below it: the server rejects anything shorter.
  const [updatesEnabled, setUpdatesEnabled] = createSignal(true)
  const [minDays, setMinDays] = createSignal(DESIGN_UPDATE_MIN_DAYS)
  const cooldown = createCooldown()
  const updateAllCooldown = createCooldown()
  const [updatingAll, setUpdatingAll] = createSignal(false)
  // Both runs hit every connected platform at once and block the next one for
  // ten minutes, so they ask first.
  const [confirmSyncAll, setConfirmSyncAll] = createSignal(false)
  const [confirmUpdateAll, setConfirmUpdateAll] = createSignal(false)
  /** Server state of the two buttons: accounts, cooldowns and queue depth. */
  const [syncState, setSyncState] = createSignal<SyncState | null>(null)

  /**
   * Re-reads the server state. Polled while the tab is open because the queue is
   * filled by a background worker: right after the trigger it is still empty,
   * and a button that only watched its own countdown would reopen in the middle
   * of the run it just started.
   */
  const loadSyncState = () => api.getSyncState(props.user.id)
    .then(response => {
      const state = response.data
      setSyncState(state)
      cooldown.start(state.library_cooldown_seconds)
      updateAllCooldown.start(state.update_all_cooldown_seconds)
    })
    .catch(() => {})

  const SYNC_STATE_POLL_MS = 5000
  const statePoll = setInterval(loadSyncState, SYNC_STATE_POLL_MS)
  onCleanup(() => clearInterval(statePoll))

  /** No platform account means nothing to sync - the server has nowhere to go. */
  const hasAccounts = () => syncState()?.has_accounts ?? false
  /** Work still in the queues; a second run would only pile onto it. */
  const queueBusy = () => syncState()?.queue_busy ?? false
  const syncAllBlocked = () => syncingAll() || !hasAccounts() || queueBusy() || cooldown.remaining() > 0
  // The re-download needs the same credentials as the first one, so without a
  // platform account every queued design would fail its way through the queue.
  const updateAllBlocked = () => updatingAll() || !hasAccounts() || queueBusy() || updateAllCooldown.remaining() > 0

  const runSyncAll = async () => {
    setConfirmSyncAll(false)
    setSyncingAll(true)
    try {
      await api.syncAllPlatformLibraries(props.user.id)
      cooldown.startPersisted(props.user.id, MANUAL_SYNC_COOLDOWN_SECONDS)
      props.showToast(props.translate('sync_all_started_toast'))
      loadSyncState()
    } catch (failure: unknown) {
      props.showToast(props.translate(errorKey(failure)), 'error')
    } finally { setSyncingAll(false) }
  }

  /** Queues every design that has a source url for a re-download. */
  const runUpdateAll = async () => {
    setConfirmUpdateAll(false)
    setUpdatingAll(true)
    try {
      const response = await api.syncAll() as { data?: { queued?: number } }
      updateAllCooldown.startPersisted(props.user.id + ':update-all', MANUAL_SYNC_COOLDOWN_SECONDS)
      props.showToast(props.translate('update_all_started_toast', { count: String(response.data?.queued ?? 0) }))
      loadSyncState()
    } catch (failure: unknown) {
      props.showToast(props.translate(errorKey(failure)), 'error')
    } finally { setUpdatingAll(false) }
  }

  api.getPublicSettings()
    .then((response: any) => {
      setLibrarySyncEnabled((response.data?.library_sync_enabled ?? 1) === 1)
      setUpdatesEnabled((response.data?.design_update_enabled ?? 1) === 1)
      setMinDays(response.data?.design_update_min_days ?? DESIGN_UPDATE_MIN_DAYS)
    })
    .catch(() => {})

  // Pick running cooldowns up again: reopening the dialog used to reset them,
  // and with no platform account there was nothing to restore them from either.
  cooldown.resume(props.user.id)
  updateAllCooldown.resume(props.user.id + ':update-all')
  loadSyncState()

  api.getNotifPrefs(props.user.id)
    .then((response: any) => {
      const data = response.data || {}
      setPrefs(data)
      const syncDays = data.sync_min_age_days
      setEnabled(syncDays === undefined ? true : syncDays !== null)
      setDays(String(syncDays ?? minDays()))
      setLoaded(true)
    })
    .catch((failure: unknown) => { setLoadError(props.translate(errorKey(failure))); setLoaded(true) })

  const save = async () => {
    const n = parseInt(days(), 10)
    // Lifted rather than rejected: a shorter interval is refused by the server,
    // and the floor is the value the member wanted anyway ("as often as allowed").
    const clamped = isNaN(n) || n < minDays() ? minDays() : n
    setDays(String(clamped))
    const syncDays = enabled() ? clamped : null
    setSaving(true)
    try {
      await api.saveNotifPrefs(props.user.id, {
        // The row is written as a whole: whatever is left out falls back to its
        // default, the e-mail choices among them.
        ...Object.fromEntries(NOTIFICATION_PREFERENCES.flatMap(({ key }) => [
          [key, prefs()[key] ?? 1], [`${key}_email`, prefs()[`${key}_email`] ?? 0],
        ])),
        sync_min_age_days: syncDays,
      })
      setPrefs(p => ({ ...p, sync_min_age_days: syncDays }))
      props.showToast(props.translate('toast_sync_saved'))
      resetDirty()
    } catch (e: unknown) {
      props.showToast(props.translate(errorKey(e, 'toast_sync_error')), 'error')
    }
    finally { setSaving(false) }
  }

  /** Why a run cannot be started - one reason, in the order the user can act on it. */
  const blockedReason = (blocked: boolean, minutes: number) => {
    if (!blocked) return ''
    if (!hasAccounts()) return props.translate('sync_needs_account_hint')
    if (queueBusy()) return props.translate('sync_queue_busy_hint')
    return props.translate('sync_cooldown_hint', { min: String(minutes) })
  }

  return (
    <Show when={loaded()} fallback={<Loading />}>
      <Section title={props.translate('sync_enabled_label')} hint={props.translate('set_sync_updates_hint')}>
        {/* The server switch outranks this form, so it says so instead of
            pretending the setting below has an effect. In the danger colours:
            a grey box next to the setting it overrules read like a footnote. */}
        <Show when={!updatesEnabled()}><Notice>{props.translate('sync_server_disabled')}</Notice></Show>
        <Show when={!loadError()} fallback={<Notice>{loadError()}</Notice>}>
          <ToggleRow label={props.translate('set_sync_updates_label')} checked={enabled()} onChange={setEnabled} />
          <Show when={enabled()}>
            <Field short type="number" min={minDays()} label={props.translate('sync_interval_label')} unit={props.translate('sync_interval_unit')}
              hint={props.translate('sync_interval_desc', { min: String(minDays()) })} invalid={parseInt(days(), 10) < minDays()}
              value={days()} onInput={event => setDays(event.currentTarget.value)} />
          </Show>
          <Actions><SaveButton onClick={save} saving={saving()} label={props.translate('btn_save')} /></Actions>
        </Show>
      </Section>

      <Section title={props.translate('set_sync_library')} hint={props.translate('set_sync_library_hint')}>
        <Show when={librarySyncEnabled()} fallback={<Notice>{props.translate('platform_sync_server_disabled')}</Notice>}>
          <button class="md-btn" disabled={syncAllBlocked()} onClick={() => setConfirmSyncAll(true)}>
            <Icon name="refresh" size={16} />{props.translate('sync_all_platforms_btn')}
          </button>
          <Show when={syncState() && !syncingAll()}><p class="md-hint after">{blockedReason(syncAllBlocked(), cooldown.minutes())}</p></Show>
        </Show>
      </Section>

      <Section title={props.translate('update_all_heading')} hint={props.translate('set_update_all_hint')}>
        <Show when={updatesEnabled()} fallback={<Notice>{props.translate('update_all_server_disabled')}</Notice>}>
          <button class="md-btn" disabled={updateAllBlocked()} onClick={() => setConfirmUpdateAll(true)}>
            <Icon name="refresh" size={16} />{props.translate('update_all_btn')}
          </button>
          <Show when={syncState() && !updatingAll()}><p class="md-hint after">{blockedReason(updateAllBlocked(), updateAllCooldown.minutes())}</p></Show>
        </Show>
      </Section>

      <Show when={confirmSyncAll()}>
        <ConfirmDialog title={props.translate('platform_sync_confirm_title')} body={props.translate('platform_sync_confirm_body')}
          confirmLabel={props.translate('platform_sync_confirm_start')} onCancel={() => setConfirmSyncAll(false)} onConfirm={runSyncAll} />
      </Show>
      <Show when={confirmUpdateAll()}>
        <ConfirmDialog title={props.translate('update_all_confirm_title')} body={props.translate('update_all_confirm_body')}
          confirmLabel={props.translate('platform_sync_confirm_start')} onCancel={() => setConfirmUpdateAll(false)} onConfirm={runUpdateAll} />
      </Show>
    </Show>
  )
}
