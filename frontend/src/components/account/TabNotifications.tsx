import { For, Show, createSignal } from 'solid-js'
import { api } from '../../services/api'
import { AppliesAtOnce, Cell, Loading, Notice, Row, Section, Table } from '../../settings/ui'
import type { User } from '../../types'
import { errorKey } from '../../utils/errorMessage'

export const NOTIFICATION_PREFERENCES = [
  { key: 'sync_update',      labelKey: 'notif_pref_sync_update',      descKey: 'notif_pref_sync_update_desc' },
  { key: 'download_done',    labelKey: 'notif_pref_download_done',    descKey: 'notif_pref_download_done_desc' },
  { key: 'download_failed',  labelKey: 'notif_pref_download_failed',  descKey: 'notif_pref_download_failed_desc' },
  { key: 'design_shared',    labelKey: 'notif_pref_design_shared',    descKey: 'notif_pref_design_shared_desc' },
  // The member's own storage against their quota - everyone has one of these.
  { key: 'user_storage_80',  labelKey: 'notif_pref_user_storage_80',  descKey: 'notif_pref_user_storage_80_desc' },
  // The server as a whole. Only an administrator can do anything about it, and
  // only an administrator is shown it.
  { key: 'storage_80',       labelKey: 'notif_pref_storage_80',       descKey: 'notif_pref_storage_80_desc', adminOnly: true },
]

/**
 * Notification preferences tab - one row per notification type, with a box
 * per delivery channel. A click is stored at once.
 *
 * The two channels are independent: a type can go to the bell, to the inbox, to
 * both, or nowhere. E-mail is only offered when it can actually be delivered -
 * the server has to have a mail server configured and the account an address -
 * because a box that silently does nothing is worse than one that is not
 * there.
 */
export function TabNotifications(props: { user: User; translate: any; showToast: (message: string, variant?: string) => void }) {
  const [prefs, setPrefs] = createSignal<Record<string, number | null>>({})
  const [loaded, setLoaded] = createSignal(false)
  // Nothing is offered when the stored choices are unknown: every click writes
  // all of them, and would write the defaults over whatever is there.
  const [loadError, setLoadError] = createSignal('')
  /** Whether the server can send mail at all; from the public settings. */
  const [mailAvailable, setMailAvailable] = createSignal(false)

  api.getNotifPrefs(props.user.id)
    .then((response: any) => { setPrefs(response.data || {}); setLoaded(true) })
    .catch((failure: unknown) => { setLoadError(props.translate(errorKey(failure))); setLoaded(true) })
  api.getPublicSettings()
    .then((response: any) => setMailAvailable(!!response.data?.mail_enabled))
    .catch(() => {})

  const ownAddress = () => (props.user.email || '').trim()
  /** Why e-mail cannot be chosen, or "" when it can. */
  const mailBlockedReason = () => {
    if (!mailAvailable()) return props.translate('set_notif_mail_off')
    if (!ownAddress()) return props.translate('notif_email_no_address')
    return ''
  }

  const savePrefs = async (updated: Record<string, number | null>) => {
    await api.saveNotifPrefs(props.user.id, {
        sync_update:       updated.sync_update       ?? 1,
        download_done:     updated.download_done     ?? 1,
        download_failed:   updated.download_failed   ?? 1,
        design_shared:     updated.design_shared     ?? 1,
        storage_80:        updated.storage_80        ?? 1,
        user_storage_80:   updated.user_storage_80   ?? 1,
        sync_update_email:     updated.sync_update_email     ?? 0,
        download_done_email:   updated.download_done_email   ?? 0,
        download_failed_email: updated.download_failed_email ?? 0,
        design_shared_email:   updated.design_shared_email   ?? 0,
        storage_80_email:      updated.storage_80_email      ?? 0,
        user_storage_80_email: updated.user_storage_80_email ?? 0,
        sync_min_age_days: updated.sync_min_age_days === undefined ? 7 : updated.sync_min_age_days, // null: checks are off
    })
  }

  const toggle = async (key: string, newValue: boolean) => {
    const before = prefs()
    const updated = { ...before, [key]: newValue ? 1 : 0 }
    setPrefs(updated)
    try { await savePrefs(updated) }
    catch (failure: unknown) {
      setPrefs(before)
      props.showToast(props.translate(errorKey(failure)), 'error')
    }
  }

  const box = (key: string, fallback: number, label: string, blocked = '') => (
    <span class="md-box" title={blocked}>
      <input type="checkbox" aria-label={label} checked={(prefs()[key] ?? fallback) === 1} disabled={!!blocked}
        onChange={event => toggle(key, event.currentTarget.checked)} />
    </span>
  )

  return (
    <Show when={loaded()} fallback={<Loading />}>
      <Show when={!loadError()} fallback={<Notice>{loadError()}</Notice>}>
        <Section wide title={props.translate('set_notif_title')} hint={props.translate('set_notif_hint')}>
          {/* Stated once above the list rather than repeated on every greyed-out
              box: the reason is the same for all of them. */}
          <Show when={mailBlockedReason()}><Notice kind="info">{mailBlockedReason()}</Notice></Show>
          <AppliesAtOnce>
            <Table keep columns="minmax(0, 1fr) 72px 72px" head={[props.translate('set_notif_event'), props.translate('notif_channel_app'), props.translate('notif_channel_email')]}>
              <For each={NOTIFICATION_PREFERENCES.filter(preference => !preference.adminOnly || props.user.admin)}>{preference => {
                const name = props.translate(preference.labelKey)
                return (
                  <Row>
                    <Cell><b>{name}</b><p>{props.translate(preference.descKey)}</p></Cell>
                    <Cell>{box(preference.key, 1, `${name}: ${props.translate('notif_channel_app')}`)}</Cell>
                    <Cell>{box(preference.key + '_email', 0, `${name}: ${props.translate('notif_channel_email')}`, mailBlockedReason())}</Cell>
                  </Row>
                )
              }}</For>
            </Table>
          </AppliesAtOnce>
        </Section>
      </Show>
    </Show>
  )
}
