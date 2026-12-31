import { For, Show, createEffect, createSignal, on, onCleanup, onMount } from 'solid-js'
import type { JSX } from 'solid-js'
import { Icon } from '../components/Icon'
import { UserAvatar } from '../components/UserAvatar'
import { TabAccount } from '../components/account/TabAccount'
import { TabApiKeys } from '../components/account/TabApiKeys'
import { TabAppearance } from '../components/account/TabAppearance'
import { TabCustomFields } from '../components/account/TabCustomFields'
import { TabNotifications } from '../components/account/TabNotifications'
import { TabPassword } from '../components/account/TabPassword'
import { TabPlatforms } from '../components/account/TabPlatforms'
import { TabShareLinks } from '../components/account/TabShareLinks'
import { TabStats } from '../components/account/TabStats'
import { TabSync } from '../components/account/TabSync'
import { TabInfo } from '../components/server/TabInfo'
import { TabMail } from '../components/server/TabMail'
import { TabSignInSecurity } from '../components/server/TabSignInSecurity'
import { TabSso } from '../components/server/TabSso'
import { TabStats as TabServerStats } from '../components/server/TabStats'
import { TabSync as TabServerSync } from '../components/server/TabSync'
import { TabTranslation } from '../components/server/TabTranslation'
import { TabUsers } from '../components/server/TabUsers'
import { isNarrow } from '../hooks/useNarrow'
import { useI18n } from '../i18n/index'
import type { User } from '../types'
import { guardClose, isFormDirty, markDirty, resetDirty } from '../utils/unsavedChanges'
import './settings.css'

export interface SettingsPageProps {
  user: User
  tab: string
  onTab: (tab: string) => void
  showToast: (message: string, variant?: string) => void
  onUserUpdate: (user: User) => void
}

/** Every setting on one page: the account's own, and the server's for an admin. */
export function SettingsPage(props: SettingsPageProps) {
  const { translate } = useI18n()
  const toast = (message: string, variant?: string) => props.showToast(message, variant)
  const update = (user: User) => props.onUserUpdate(user)

  type Tab = { key: string; label: string; page: () => JSX.Element }
  const account: Tab[] = [
    { key: 'account', label: 'section_account', page: () => <TabAccount user={props.user} translate={translate} showToast={toast} onUserUpdate={update} /> },
    { key: 'password', label: 'set_tab_signin', page: () => <TabPassword user={props.user} translate={translate} showToast={toast} /> },
    { key: 'appearance', label: 'section_appearance', page: () => <TabAppearance user={props.user} translate={translate} showToast={toast} onUserUpdate={update} /> },
    { key: 'stats', label: 'section_stats', page: () => <TabStats user={props.user} translate={translate} /> },
    { key: 'platforms', label: 'set_tab_platforms', page: () => <TabPlatforms user={props.user} translate={translate} showToast={toast} /> },
    { key: 'notifications', label: 'section_notifications', page: () => <TabNotifications user={props.user} translate={translate} showToast={toast} /> },
    { key: 'sync', label: 'section_sync', page: () => <TabSync user={props.user} translate={translate} showToast={toast} /> },
    { key: 'sharelinks', label: 'set_tab_links', page: () => <TabShareLinks user={props.user} translate={translate} showToast={toast} /> },
    { key: 'customfields', label: 'set_tab_fields', page: () => <TabCustomFields translate={translate} showToast={toast} /> },
    { key: 'apikeys', label: 'set_tab_keys', page: () => <TabApiKeys translate={translate} showToast={toast} /> },
  ]
  const server: Tab[] = [
    { key: 'server-stats', label: 'admin_tab_stats', page: () => <TabServerStats /> },
    { key: 'server-users', label: 'admin_tab_users', page: () => <TabUsers showToast={toast} /> },
    { key: 'server-settings', label: 'admin_tab_settings', page: () => <TabServerSync showToast={toast} /> },
    { key: 'server-signin', label: 'factor_tab', page: () => <TabSignInSecurity showToast={toast} onUserUpdate={update} /> },
    { key: 'server-sso', label: 'set_sso', page: () => <TabSso showToast={toast} /> },
    { key: 'server-mail', label: 'set_tab_mail', page: () => <TabMail showToast={toast} /> },
    { key: 'server-translation', label: 'admin_tab_translation', page: () => <TabTranslation showToast={toast} /> },
    // Last on purpose: nothing here is set or changed, it is only looked up.
    { key: 'server-info', label: 'admin_tab_info', page: () => <TabInfo /> },
  ]
  const tabs = () => props.user.admin ? [...account, ...server] : account
  const find = (key: string | null) => tabs().find(tab => tab.key === key)
  const current = () => find(props.tab) ?? account[0]
  const guard = (action: () => void) => guardClose(translate('confirm_discard_changes'), action)

  // On a phone the settings start as a list, and a tab opens on top of it with a
  // history entry of its own, so the browser's back returns to the list. The app
  // only knows "settings"; which tab is open sits in the entry's settingsTab.
  type Entry = { view?: string; settingsTab?: string } | null
  const entry = () => history.state as Entry
  // While the list is showing, the app's tab rests on the first one. Anything
  // else at the start was asked for by name, by the user menu or the queue.
  const askedFor = () => find(props.tab === 'account' ? null : props.tab)?.key ?? null
  const [phoneTab, setPhoneTab] = createSignal<string | null>((entry()?.view === 'settings' && find(entry()?.settingsTab ?? null)?.key) || askedFor())
  const showOnPhone = (key: string | null) => { setPhoneTab(key); props.onTab(key ?? 'account'); window.scrollTo(0, 0) }
  if (isNarrow() && phoneTab() && phoneTab() !== props.tab) props.onTab(phoneTab()!)
  createEffect(on(() => props.tab, tab => { if (isNarrow() && tab !== 'account' && tab !== phoneTab()) setPhoneTab(tab) }, { defer: true }))
  // Turning a tablet upright keeps the tab that is open.
  createEffect(on(isNarrow, narrow => { if (narrow) setPhoneTab(props.tab) }, { defer: true }))

  let known: unknown
  const push = (key: string) => { history.pushState({ view: 'settings', settingsTab: key }, '', window.location.pathname); known = history.state }
  const back = () => guard(() => { if (entry()?.settingsTab) history.back(); else showOnPhone(null) })
  const onPop = () => {
    known = history.state
    if (!isNarrow() || entry()?.view !== 'settings') return
    const target = find(entry()?.settingsTab ?? null)?.key ?? null
    const open = phoneTab()
    if (target === open) return
    // The browser has already gone back; with something unsaved it is put where
    // it was, and leaves again once the question is answered.
    if (open && isFormDirty()) { push(open); guard(() => history.back()); return }
    showOnPhone(target)
  }
  // The tab bar's own "Settings" opens a page that is already open, which the
  // app reports to nobody: it shows as a history entry this page did not make.
  const onClick = () => {
    if (!isNarrow() || history.state === known) return
    known = history.state
    if (entry()?.view === 'settings' && !entry()?.settingsTab && phoneTab()) showOnPhone(null)
  }
  onMount(() => {
    window.addEventListener('popstate', onPop)
    document.addEventListener('click', onClick)
    // The app writes its entry right after this page is put on screen.
    queueMicrotask(() => { known = history.state })
  })
  onCleanup(() => {
    window.removeEventListener('popstate', onPop)
    document.removeEventListener('click', onClick)
    resetDirty()
    if (isNarrow()) props.onTab('account')
  })

  const open = (key: string) => guard(() => {
    if (isNarrow()) { showOnPhone(key); push(key) } else { props.onTab(key); window.scrollTo(0, 0) }
  })

  const links = (list: Tab[]) => (
    <For each={list}>{tab => {
      const on = () => !isNarrow() && current().key === tab.key
      return (
        <button classList={{ on: on() }} aria-current={on() ? 'page' : undefined} onClick={() => open(tab.key)}>
          {translate(tab.label)}<Show when={isNarrow()}><Icon name="chevronRight" /></Show>
        </button>
      )
    }}</For>
  )

  return (
    <main class="md-settings">
      <Show when={!isNarrow() || !phoneTab()}>
        <Show when={isNarrow()}>
          <div class="md-settings-head"><h1 class="md-h1">{translate('nav_settings')}</h1></div>
          <div class="md-settings-me">
            <UserAvatar name={props.user.name || props.user.email || '?'} avatarUrl={props.user.avatar_url} size={48} fontSize={18} />
            <div><b class="md-ellipsis">{props.user.name}</b><p class="md-ellipsis md-muted">{props.user.email}</p></div>
          </div>
        </Show>
        <nav class="md-settings-nav" aria-label={translate('nav_settings')}>
          <h4>{translate('settings_own')}</h4>
          {links(account)}
          <Show when={props.user.admin}><h4>{translate('settings_server')}</h4>{links(server)}</Show>
        </nav>
      </Show>
      <Show when={!isNarrow() || phoneTab()}>
        <div class="md-settings-body" onInput={markDirty} onChange={markDirty}>
          <div class="md-settings-head">
            <Show when={isNarrow()}><button class="md-btn quiet icon" aria-label={translate('set_back')} onClick={back}><Icon name="chevronLeft" size={22} /></button></Show>
            <h1 class="md-h1">{translate(current().label)}</h1>
          </div>
          <For each={[current()]}>{tab => tab.page()}</For>
        </div>
      </Show>
    </main>
  )
}
