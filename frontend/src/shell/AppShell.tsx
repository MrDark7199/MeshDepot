import { For, Show, createSignal } from 'solid-js'
import type { JSX, Setter } from 'solid-js'
import type { Collection, Filters, SourcePlatform, Tag } from '../types'
import { Icon } from '../components/Icon'
import type { IconName } from '../components/Icon'
import { Logo } from '../components/Logo'
import { NotificationBell } from '../components/NotificationBell'
import { UpdateNotice } from '../components/UpdateNotice'
import { UserAvatar } from '../components/UserAvatar'
import { UserDropdown } from '../components/UserDropdown'
import { platformLabel } from '../constants/platforms'
import type { createDownloadQueueStore } from '../hooks/useDownloadQueue'
import type { createNotificationsStore } from '../hooks/useNotifications'
import { isCompact, isNarrow } from '../hooks/useNarrow'
import { useI18n } from '../i18n/index'
import { MAX_TAGS } from '../library/filters'
import { useTheme } from '../ThemeContext'
import { browserHandlesClick, gridHref } from '../utils/navlink'
import { guardClose } from '../utils/unsavedChanges'

/** Possible top-level views. */
export type AppView = 'grid' | 'design' | 'collections' | 'queue' | 'settings'

export interface ShellDeps {
  view: () => AppView
  user: () => any
  logout: () => void
  search: () => string
  setSearch: (value: string) => void
  goToGrid: () => void
  /** With create, the form for a new collection is open as well. */
  openCollections: (id?: number | null, create?: boolean) => void
  openQueue: () => void
  /** Opens the settings, on one tab if named (see SettingsPage for the keys). */
  openSettings: (tab?: string) => void
  filters: () => Filters
  setFilters: Setter<Filters>
  allTags: () => Tag[]
  allCollections: () => Collection[]
  openCollectionId: () => number | null
  totalDesigns: () => number
  showUser: () => boolean
  setShowUser: Setter<boolean>
  setUserDropdownRef: (element: HTMLDivElement) => void
  downloads: ReturnType<typeof createDownloadQueueStore>
  notifs: ReturnType<typeof createNotificationsStore>
}

const PLATFORMS: SourcePlatform[] = ['printables', 'makerworld', 'thingiverse', 'myminifactory', 'cults3d', 'thangs', 'manual']
/** Tags shown in the sidebar before "all tags" is asked for. */
const SIDEBAR_TAGS = 8

/**
 * The frame around every page. It is the part that differs most between the
 * layouts: a bar on top for refined, gallery and ink, a sidebar with the filters
 * in it for workspace. On a phone all four share one tab bar at the bottom.
 */
export function AppShell(props: { deps: ShellDeps; children: JSX.Element }) {
  const { layout } = useTheme()
  const { translate } = useI18n()
  const deps = props.deps
  // Leaving a page with unsaved changes asks first, whichever way out is taken.
  const leave = (action: () => void) => guardClose(translate('confirm_discard_changes'), action)
  // The settings that are open already: going there again would ask about unsaved
  // changes and then change nothing. On a phone it leads back to their list.
  const goTo = (section: { view: AppView; open: () => void }) => {
    if (section.view === 'settings' && isOn('settings') && !isNarrow()) window.scrollTo(0, 0)
    else leave(section.open)
  }
  const failed = () => deps.downloads.queue.filter(item => item.status === 'failed').length
  const waiting = () => deps.downloads.queue.filter(item => item.status === 'pending').length
  const running = () => deps.downloads.queue.find(item => item.status === 'running')

  const sections: { view: AppView; label: string; icon: IconName; open: () => void }[] = [
    { view: 'grid', label: 'nav_library', icon: 'grid', open: () => deps.goToGrid() },
    { view: 'collections', label: 'nav_collections', icon: 'folder', open: () => deps.openCollections() },
    { view: 'queue', label: 'nav_queue', icon: 'tray', open: () => deps.openQueue() },
    { view: 'settings', label: 'nav_settings', icon: 'sliders', open: () => deps.openSettings() },
  ]
  const isOn = (view: AppView) => deps.view() === view

  // An anchor for the library, so a middle click opens it in a new tab the way
  // any link would. Only the plain left click is taken over.
  const home = (content: JSX.Element, className: string) => (
    <a href={gridHref()} class={className}
      onClick={event => { if (browserHandlesClick(event)) return; event.preventDefault(); leave(deps.goToGrid) }}>{content}</a>
  )

  const queueCount = (short = false) => (
    <Show when={failed()} fallback={<Show when={waiting() + (running() ? 1 : 0)}>{count => <span class="md-count">{count()}</span>}</Show>}>
      <span class="md-count bad">{short ? failed() : translate('nav_failed_count', { count: failed() })}</span>
    </Show>
  )

  const search = () => (
    <div class="md-search">
      <Icon name="search" />
      <input class="md-input" type="search" placeholder={translate('nav_search_placeholder')} aria-label={translate('nav_search_placeholder')}
        value={deps.search()} onInput={event => deps.setSearch(event.currentTarget.value)}
        // Typing does not pull anyone off the page they are on; Enter does.
        onKeyDown={event => { if (event.key === 'Enter' && !isOn('grid')) leave(deps.goToGrid) }} />
      <Show when={deps.search()}>
        <button onClick={() => deps.setSearch('')} aria-label={translate('nav_clear_search')}><Icon name="close" size={16} /></button>
      </Show>
    </div>
  )

  const addButton = () => (
    <button class={`md-btn md-add strong ${layout() === 'ink' ? '' : 'primary'}`} aria-label={translate('nav_add_design')} onClick={() => leave(deps.openQueue)}>
      <Show when={layout() !== 'ink' || isNarrow()}><Icon name="plus" /></Show>
      <span>{translate('nav_add_design')}</span>
    </button>
  )

  const account = () => (
    <>
      <NotificationBell store={deps.notifs} translate={translate} onSettings={() => leave(() => deps.openSettings('notifications'))} />
      <div ref={deps.setUserDropdownRef} class="md-account">
        <button class="md-account-button" aria-label={translate('nav_account_menu')} aria-expanded={deps.showUser()}
          onClick={() => deps.setShowUser(open => !open)}>
          <UserAvatar name={deps.user()?.name || deps.user()?.email || 'U'} avatarUrl={deps.user()?.avatar_url} size={36} fontSize={14} />
          <span class="md-account-name md-ellipsis">{deps.user()?.name || deps.user()?.email}</span>
        </button>
        <Show when={deps.showUser()}>
          <UserDropdown user={deps.user()!}
            onLogout={() => leave(deps.logout)}
            onAccountSettings={() => { deps.setShowUser(false); leave(() => deps.openSettings('account')) }}
            onAppearance={() => { deps.setShowUser(false); leave(() => deps.openSettings('appearance')) }}
            onServerSettings={() => { deps.setShowUser(false); leave(() => deps.openSettings('server-stats')) }} />
        </Show>
      </div>
    </>
  )

  const topBar = () => (
    <header class="md-top">
      {home(<Logo size={layout() === 'gallery' ? 34 : 30} />, 'md-home')}
      <nav class="md-nav" aria-label={translate('nav_main')}>
        <For each={sections}>{section =>
          <button class={isOn(section.view) ? 'on' : ''} title={translate(section.label)} aria-current={isOn(section.view) ? 'page' : undefined} onClick={() => goTo(section)}>
            {/* Between phone and desktop there is room for one of the two. */}
            <Icon name={section.icon} size={20} /><span>{translate(section.label)}</span>
            <Show when={section.view === 'queue'}>{queueCount(isCompact())}</Show>
          </button>
        }</For>
      </nav>
      <span class="md-spacer" />
      {/* Ink keeps the search on the library page, above what it searches. */}
      <Show when={layout() !== 'ink'}>{search()}</Show>
      {addButton()}
      {account()}
    </header>
  )

  /** Ink's second line: what the download queue is doing right now. */
  const downloadStrip = () => (
    <Show when={layout() === 'ink' && !isOn('queue') && deps.downloads.queue.some(item => item.status !== 'done')}>
      <div class="md-strip">
        <Show when={running()}>
          {item => (
            <>
              <span class="md-ellipsis"><b>{translate('strip_downloading')}</b> {item().design_name || item().source_url?.replace(/^https?:\/\/(www\.)?/, '')}</span>
              <span class="md-spacer" />
              <div class="md-bar"><i style={{ width: `${item().progress ?? 0}%` }} /></div>
            </>
          )}
        </Show>
        <Show when={waiting()}><span>{translate('strip_waiting', { count: waiting() })}</span></Show>
        <Show when={failed()}><span class="bad">{translate('nav_failed_count', { count: failed() })}</span></Show>
        <Show when={!running()}><span class="md-spacer" /></Show>
        <button class="md-btn quiet small" onClick={() => leave(deps.openQueue)}>{translate('nav_queue')}</button>
      </div>
    </Show>
  )

  const [allTagsOpen, setAllTagsOpen] = createSignal(false)
  const sideTags = () => allTagsOpen() ? deps.allTags() : deps.allTags().slice(0, SIDEBAR_TAGS)
  /** Changing a filter from anywhere shows its result, which is in the library. */
  const filter = (change: (current: Filters) => Filters) => {
    const apply = () => { deps.setFilters(change); if (!isOn('grid')) deps.goToGrid() }
    if (isOn('grid')) apply(); else leave(apply)
  }
  const togglePlatform = (platform: string) =>
    filter(current => ({ ...current, source_platform: current.source_platform === platform ? '' : platform }) as Filters)
  const toggleTag = (id: number) =>
    filter(current => ({ ...current, tag_ids: current.tag_ids.includes(id) ? current.tag_ids.filter(tag => tag !== id) : current.tag_ids.length < MAX_TAGS ? [...current.tag_ids, id] : current.tag_ids }))
  // The question about unsaved changes may be answered with Cancel, so the box
  // waits for the filter instead of ticking itself.
  const asIs = (event: Event & { currentTarget: HTMLInputElement }) => { event.currentTarget.checked = !event.currentTarget.checked }

  const sidebar = () => (
    <aside class="md-side">
      {home(<Logo size={28} />, 'md-home')}
      <div class="md-side-scroll">
        <nav aria-label={translate('nav_main')}>
          <button class="md-side-item" classList={{ on: isOn('grid') && !deps.filters().shared_only }}
            onClick={() => leave(() => { if (deps.filters().shared_only) deps.setFilters(current => ({ ...current, shared_only: false })); deps.goToGrid() })}>
            <Icon name="grid" />{translate('nav_library')}
            <Show when={isOn('grid') && !deps.search() && deps.totalDesigns()}><span class="n">{deps.totalDesigns()}</span></Show>
          </button>
          <button class="md-side-item" classList={{ on: isOn('grid') && !!deps.filters().shared_only }}
            onClick={() => filter(current => ({ ...current, shared_only: true }))}>
            <Icon name="share" />{translate('nav_shared')}
          </button>
          <button class="md-side-item" classList={{ on: isOn('queue') }} onClick={() => leave(deps.openQueue)}>
            <Icon name="tray" />{translate('nav_queue')}<span class="n">{queueCount(true)}</span>
          </button>
        </nav>
        <h4>
          <button onClick={() => leave(() => deps.openCollections())}>{translate('nav_collections')}</button>
          <button aria-label={translate('nav_new_collection')} title={translate('nav_new_collection')} onClick={() => leave(() => deps.openCollections(null, true))}><Icon name="plus" size={16} /></button>
        </h4>
        <For each={deps.allCollections()}>{collection =>
          <button class="md-side-item" classList={{ on: isOn('collections') && deps.openCollectionId() === collection.id }}
            onClick={() => leave(() => deps.openCollections(collection.id))}>
            <Icon name="folder" /><span class="md-ellipsis">{collection.name}</span><span class="n">{collection.design_count}</span>
          </button>
        }</For>
        <h4>{translate('nav_platforms')}</h4>
        <For each={PLATFORMS}>{platform =>
          <label class="md-side-item md-check">
            <input type="checkbox" checked={deps.filters().source_platform === platform} onChange={event => { asIs(event); togglePlatform(platform) }} />
            {platformLabel(platform, translate)}
          </label>
        }</For>
        <Show when={deps.allTags().length}>
          <h4>{translate('nav_tags')}</h4>
          <For each={sideTags()}>{tag =>
            <label class="md-side-item md-check">
              <input type="checkbox" checked={deps.filters().tag_ids.includes(tag.id)} onChange={event => { asIs(event); toggleTag(tag.id) }} />
              <span class="md-ellipsis">{tag.name}</span>
            </label>
          }</For>
          <Show when={deps.allTags().length > SIDEBAR_TAGS}>
            <button class="md-side-item more" onClick={() => setAllTagsOpen(open => !open)}>
              {allTagsOpen() ? translate('nav_fewer_tags') : translate('nav_all_tags', { count: deps.allTags().length })}
            </button>
          </Show>
        </Show>
      </div>
      <div class="md-side-foot">
        <button class="md-side-item" classList={{ on: isOn('settings') }} onClick={() => goTo({ view: 'settings', open: () => deps.openSettings() })}>
          <Icon name="sliders" />{translate('nav_settings')}
        </button>
        <Show when={!isNarrow()}><div class="md-side-account">{account()}</div></Show>
      </div>
    </aside>
  )

  return (
    <div class="md-app" data-view={deps.view()}>
      <Show when={layout() === 'workspace'} fallback={<>{topBar()}{downloadStrip()}</>}>
        {sidebar()}
        <div class="md-work-top">
          {home(<Logo size={28} />, 'md-home')}
          {search()}
          {addButton()}
          {/* The sidebar is gone on a phone, and the account with it. */}
          <Show when={isNarrow()}>{account()}</Show>
        </div>
      </Show>
      <Show when={deps.user()?.admin}><UpdateNotice translate={translate} /></Show>
      <div class="md-page">{props.children}</div>
      <nav class="md-tabs" aria-label={translate('nav_main')}>
        <For each={sections}>{section =>
          <button class={isOn(section.view) ? 'on' : ''} aria-current={isOn(section.view) ? 'page' : undefined} onClick={() => goTo(section)}>
            <Icon name={section.icon} size={22} />{translate(section.label)}
            <Show when={section.view === 'queue'}>{queueCount(true)}</Show>
          </button>
        }</For>
      </nav>
    </div>
  )
}
