import { For, Show, createMemo } from 'solid-js'
import type { GridMainDeps } from '../app/gridMain'
import { Icon } from '../components/Icon'
import { PLATFORM_LABELS, platformLabel } from '../constants/platforms'
import { isNarrow } from '../hooks/useNarrow'
import { useI18n } from '../i18n/index'
import { useTheme } from '../ThemeContext'
import type { Tag } from '../types'
import { CustomFieldGroups, FilterFields, Group, Option, PageSizeGroup } from './FilterFields'
import { Dropdown } from './Dropdown'
import { MAX_TAGS, SORTS, activeFilters, noFilters, plural } from './filters'
import { TagPicker } from './TagPicker'

export interface ToolbarProps {
  deps: GridMainDeps
  /** How many designs there are without any filter, once that is known. */
  libraryTotal: number | null
  panelOpen: boolean
  setPanelOpen: (open: boolean) => void
}

/** The collections beyond this are one click further away. */
const PILLS = 7

/**
 * Everything above the designs. What is in it depends on the theme: dropdowns in
 * refined, the collections in gallery, a search field and a panel in ink, and
 * little in workspace, whose sidebar has the filters. On a phone the search
 * field comes here in all of them, and the filters are on a sheet.
 */
export function Toolbar(props: ToolbarProps) {
  const { translate } = useI18n()
  const { layout } = useTheme()
  const deps = props.deps
  const active = createMemo(() => activeFilters(deps.filters(), deps.allTags(), translate))
  const filtered = () => active().length > 0 || !!deps.search()

  const searchField = () => (
    <div class="md-search md-lib-search">
      <Show when={layout() !== 'ink'}><Icon name="search" /></Show>
      <input class="md-input" type="search" placeholder={translate('nav_search_placeholder')} aria-label={translate('nav_search_placeholder')}
        value={deps.search()} onInput={event => deps.setSearch(event.currentTarget.value)} />
      <Show when={deps.search()}>
        <button onClick={() => deps.setSearch('')} aria-label={translate('nav_clear_search')}><Icon name="close" size={16} /></button>
      </Show>
    </div>
  )
  const filterButton = () => {
    // Ink has room for its filters on the page; everywhere else they are a sheet.
    const onPage = () => layout() === 'ink' && !isNarrow()
    return (
      <button class="md-btn strong md-lib-filterbtn" aria-expanded={onPage() ? props.panelOpen : undefined}
        onClick={() => onPage() ? props.setPanelOpen(!props.panelOpen) : deps.setShowFilters(true)}>
        <Show when={layout() !== 'ink'}><Icon name="sliders" size={16} /></Show>
        {layout() === 'ink' && active().length ? translate('lib_filters_on', { count: active().length }) : translate('lib_filters')}
        <Show when={layout() !== 'ink' && active().length}><span class="md-count">{active().length}</span></Show>
      </button>
    )
  }
  const chips = () => (
    <Show when={active().length}>
      <div class="md-lib-chips">
        <For each={active()}>{filter =>
          <button class="md-chip" aria-label={translate('lib_remove_filter', { name: filter.label })} onClick={() => deps.setFilters(filter.without)}>
            <span class="md-ellipsis">{filter.label}</span><Icon name="close" size={14} />
          </button>
        }</For>
        <button class="md-btn small quiet" onClick={() => deps.setFilters(noFilters())}>{translate('lib_clear_all')}</button>
      </div>
    </Show>
  )
  const checking = () => Object.values(deps.sync.statusMap()).filter(status => status === 'queued' || status === 'syncing').length
  const count = () => {
    const shown = deps.totalDesigns()
    const all = props.libraryTotal
    return filtered() && all && all > shown ? translate('lib_designs_of', { count: shown, total: all }) : plural(translate, 'lib_designs', shown)
  }
  const result = () => (
    <span class="md-lib-count" role="status">
      <Show when={checking()}><span class="checking"><i class="md-lib-spin" />{plural(translate, 'lib_checking', checking())}</span></Show>
      <Show when={!deps.loadFailed() || deps.designs().length}><span>{count()}</span></Show>
    </span>
  )
  const sort = () => {
    const current = () => SORTS.find(option => option.field === deps.sortField() && option.dir === deps.sortDir()) ?? SORTS[0]
    return (
      <Dropdown menu align="right" class="md-lib-sort" label={translate(current().label)} title={translate('lib_sort')}>
        {close => <For each={SORTS}>{option =>
          <button class="md-lib-item" role="menuitemradio" aria-checked={current() === option}
            onClick={() => { close(); if (current() !== option) deps.applyView({ sort: option }) }}>
            {translate(option.label)}<Show when={current() === option}><Icon name="check" size={16} /></Show>
          </button>
        }</For>}
      </Dropdown>
    )
  }
  const setView = (mode: 'grid' | 'list') => { deps.setViewMode(mode); localStorage.setItem('stlv_view_mode', mode) }
  const views = () => (
    <div class="md-seg md-lib-views" role="group" aria-label={translate('lib_view')}>
      <button classList={{ on: deps.viewMode() === 'grid' }} aria-pressed={deps.viewMode() === 'grid'} title={translate('nav_view_grid')} aria-label={translate('nav_view_grid')}
        onClick={() => setView('grid')}><Icon name="grid" size={16} /></button>
      <button classList={{ on: deps.viewMode() === 'list' }} aria-pressed={deps.viewMode() === 'list'} title={translate('nav_view_list')} aria-label={translate('nav_view_list')}
        onClick={() => setView('list')}><Icon name="list" size={16} /></button>
    </div>
  )
  // Checking fetches each design from its platform again. Without an account
  // there the run would only fail its way through the queue.
  const syncAll = () => (
    <Show when={deps.hasPlatformAccount()}>
      <button class="md-btn icon md-lib-sync" title={translate('nav_sync_all')} aria-label={translate('nav_sync_all')} onClick={deps.askSyncAll}><Icon name="refresh" size={16} /></button>
    </Show>
  )

  const toggleTag = (tag: Tag) => deps.setFilters(current => ({
    ...current,
    tag_ids: current.tag_ids.includes(tag.id) ? current.tag_ids.filter(id => id !== tag.id)
      : current.tag_ids.length < MAX_TAGS ? [...current.tag_ids, tag.id] : current.tag_ids,
  }))
  const furtherSet = () => deps.filters().shared_only || deps.filters().show_hidden || Object.values(deps.filters().custom ?? {}).some(Boolean)

  const refinedBar = () => (
    <>
      <div class="md-lib-line">
        <Dropdown label={translate('nav_tags')} set={!!deps.filters().tag_ids.length}>
          {() => <>
            <TagPicker allTags={deps.allTags()} selected={deps.filters().tag_ids} onToggle={toggleTag} limit />
            <div class="md-lib-pop-foot"><span class="md-hint">{translate('lib_all_tags_needed')}</span>
              <button class="md-btn small quiet" disabled={!deps.filters().tag_ids.length} onClick={() => deps.setFilters(current => ({ ...current, tag_ids: [] }))}>{translate('lib_clear')}</button></div>
          </>}
        </Dropdown>
        <Dropdown menu label={translate('filter_platform')} set={!!deps.filters().source_platform}>
          {close => <For each={['', ...Object.keys(PLATFORM_LABELS)]}>{key =>
            <button class="md-lib-item" role="menuitemradio" aria-checked={deps.filters().source_platform === key}
              onClick={() => { close(); deps.setFilters(current => ({ ...current, source_platform: key })) }}>
              {key ? platformLabel(key, translate) : translate('filter_all_platforms')}
              <Show when={deps.filters().source_platform === key}><Icon name="check" size={16} /></Show>
            </button>
          }</For>}
        </Dropdown>
        <Dropdown menu label={translate('lib_collection')}>
          {close => <>
            <For each={deps.allCollections()} fallback={<p class="md-hint">{translate('lib_no_collections')}</p>}>{collection =>
              <button class="md-lib-item" role="menuitem" onClick={() => { close(); deps.openCollections(collection.id) }}>
                <span class="md-ellipsis">{collection.name}</span><span class="n">{collection.design_count}</span>
              </button>
            }</For>
            <button class="md-lib-item all" role="menuitem" onClick={() => { close(); deps.openCollections() }}>{translate('lib_all_collections')}<Icon name="chevronRight" size={16} /></button>
          </>}
        </Dropdown>
        <Dropdown label={translate('lib_more_filters')} set={furtherSet()}>
          {() => <div class="md-lib-more">
            <Group label={translate('lib_show')}>
              <Option on={deps.filters().shared_only} onClick={() => deps.setFilters(current => ({ ...current, shared_only: !current.shared_only }))}>{translate('lib_shared')}</Option>
              <Option on={deps.filters().show_hidden} onClick={() => deps.setFilters(current => ({ ...current, show_hidden: !current.show_hidden }))}>{translate('lib_hidden')}</Option>
            </Group>
            <CustomFieldGroups filters={deps.filters()} change={change => deps.setFilters(change)} />
            <PageSizeGroup value={deps.perPage()} onChange={size => deps.applyView({ perPage: size })} />
          </div>}
        </Dropdown>
        <span class="md-spacer" />
        {syncAll()}{sort()}{views()}
      </div>
      <div class="md-lib-line second">{chips()}<span class="md-spacer" />{result()}</div>
    </>
  )
  const workspaceBar = () => (
    <div class="md-lib-line">
      {chips()}<span class="md-spacer" />{result()}{filterButton()}{syncAll()}{sort()}{views()}
    </div>
  )
  const pills = () => (
    <div class="md-lib-pills">
      <button class="on" aria-current="page">{translate('lib_all')}</button>
      <For each={deps.allCollections().slice(0, PILLS)}>{collection =>
        <button onClick={() => deps.openCollections(collection.id)}><span class="md-ellipsis">{collection.name}</span></button>
      }</For>
      <button class="all" onClick={() => deps.openCollections()}>{translate('lib_all_collections')}<Icon name="chevronRight" size={16} /></button>
    </div>
  )
  const galleryBar = () => (
    <>
      <div class="md-lib-line">{pills()}<span class="md-spacer" />{filterButton()}{syncAll()}{sort()}{views()}</div>
      <div class="md-lib-line second">{result()}{chips()}</div>
    </>
  )
  const inkBar = () => (
    <>
      <div class="md-lib-line">
        {searchField()}{filterButton()}{chips()}<span class="md-spacer" />{result()}{syncAll()}{sort()}{views()}
      </div>
      <Show when={props.panelOpen}>
        <div class="md-panel md-lib-panel">
          <FilterFields filters={deps.filters()} change={change => deps.setFilters(change)} allTags={deps.allTags()}
            library={{
              collections: deps.allCollections(), openCollections: deps.openCollections,
              perPage: deps.perPage(), onPerPage: size => deps.applyView({ perPage: size }),
              sort: { field: deps.sortField(), dir: deps.sortDir() }, onSort: (field, dir) => deps.applyView({ sort: { field, dir } }),
            }} />
          <div class="md-row">
            <button class="md-btn primary" onClick={() => props.setPanelOpen(false)}>{plural(translate, 'lib_show_results', deps.totalDesigns())}</button>
            <button class="md-btn quiet" onClick={() => deps.setFilters(noFilters())}>{translate('lib_clear_all')}</button>
          </div>
        </div>
      </Show>
    </>
  )
  const phoneBar = () => (
    <>
      <div class="md-lib-line">{searchField()}{filterButton()}</div>
      <Show when={layout() === 'gallery'}>{pills()}</Show>
      {chips()}
      <div class="md-lib-line second">{result()}<span class="md-spacer" />{syncAll()}{sort()}<Show when={layout() !== 'workspace'}>{views()}</Show></div>
    </>
  )

  return (
    <div class="md-lib-toolbar">
      <Show when={!isNarrow()} fallback={phoneBar()}>
        <Show when={layout() === 'refined'}>{refinedBar()}</Show>
        <Show when={layout() === 'workspace'}>{workspaceBar()}</Show>
        <Show when={layout() === 'gallery'}>{galleryBar()}</Show>
        <Show when={layout() === 'ink'}>{inkBar()}</Show>
      </Show>
    </div>
  )
}
