import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js'
import type { GridMainDeps } from '../app/gridMain'
import { AddDesignsToCollectionModal } from '../components/AddDesignsToCollectionModal'
import { DesignCard } from '../components/DesignCard'
import { Icon } from '../components/Icon'
import { platformLabel } from '../constants/platforms'
import { isNarrow } from '../hooks/useNarrow'
import { useI18n } from '../i18n/index'
import { useAuth } from '../services/AuthContext'
import { Badges, Cover } from '../library/DesignParts'
import { Dropdown } from '../library/Dropdown'
import { Group, Option } from '../library/FilterFields'
import { justify, ratioOf, rememberRatio } from '../library/justified'
import { createSelection } from '../library/selection'
import { api } from '../services/api'
import { useTheme } from '../ThemeContext'
import type { Collection, Design, DesignID, Tag } from '../types'
import { displayAuthor, displayName } from '../utils/designText'

/** Row height aimed for in the gallery, and the gap between its photos. */
const PHOTO_ROW = 310
const PHOTO_GAP = 20

interface CollectionFilters { platform: string; tagIds: number[]; sharedOnly: boolean; showHidden: boolean }
const noFilters = (): CollectionFilters => ({ platform: '', tagIds: [], sharedOnly: false, showHidden: false })

/** One collection: its designs, and what can be done with it. */
export function CollectionView(props: {
  collection: Collection
  sync: GridMainDeps['sync']
  showToast: (message: string, variant?: string) => void
  onOpenDesign: (id: DesignID) => void
  onBack: () => void
  /** Designs were added or taken out. */
  onContentChanged: () => void
  onRename: (name: string) => void
  onToggleHidden: () => void
  onDelete: () => void
}) {
  const { translate, lang, translateDesigns } = useI18n()
  const { layout } = useTheme()
  const [designs, setDesigns] = createSignal<Design[]>([])
  const [loading, setLoading] = createSignal(true)
  const [failed, setFailed] = createSignal(false)
  const [adding, setAdding] = createSignal(false)
  const [renaming, setRenaming] = createSignal(false)
  const [draft, setDraft] = createSignal('')
  const [query, setQuery] = createSignal('')
  const [filters, setFilters] = createSignal(noFilters())
  const [removing, setRemoving] = createSignal(false)
  const [removeMode, setRemoveMode] = createSignal(false)

  let latest = 0
  const load = async () => {
    const run = ++latest
    setLoading(true); setFailed(false)
    try {
      const response = await api.getCollectionDesigns(props.collection.id)
      if (run === latest) setDesigns(response.data || [])
    } catch { if (run === latest) setFailed(true) }
    finally { if (run === latest) setLoading(false) }
  }
  load()
  onCleanup(() => { latest++ })

  /** The designs that match the search and the filters. */
  const shown = createMemo(() => {
    const text = query().toLowerCase().trim()
    const { platform, tagIds, sharedOnly, showHidden } = filters()
    return designs().filter(design =>
      (!text || [design.name, design.name_de, design.author].some(value => value?.toLowerCase().includes(text)))
      && (!platform || design.source_platform === platform)
      && tagIds.every(id => design.tags?.some(tag => tag.id === id))
      && (!sharedOnly || design.is_shared)
      && (showHidden || !design.is_hidden))
  })
  // Only what occurs in here is offered: anything else would empty the page.
  const platforms = createMemo(() => [...new Set(designs().map(design => design.source_platform).filter((key): key is NonNullable<typeof key> => !!key))])
  const tags = createMemo(() => [...new Map(designs().flatMap(design => design.tags ?? []).map((tag): [number, Tag] => [tag.id, tag])).values()])
  const filterCount = () => (filters().platform ? 1 : 0) + filters().tagIds.length + (filters().sharedOnly ? 1 : 0) + (filters().showHidden ? 1 : 0)
  const narrowed = () => !!query().trim() || filterCount() > 0
  const setFilter = (values: Partial<CollectionFilters>) => setFilters(current => ({ ...current, ...values }))

  // - Picking designs: always on in workspace, elsewhere to take some out -
  const selection = createSelection(shown)
  const inspects = () => layout() === 'workspace' && !isNarrow()
  // One tap picks one more; there is no Ctrl key on a phone to do it with.
  const tapping = { ...selection, click: (_: MouseEvent, id: DesignID) => selection.toggle(id) }
  const picker = () => removeMode() ? tapping : inspects() ? selection : undefined
  const leaveRemoveMode = () => { setRemoveMode(false); selection.clear() }
  createEffect(on(inspects, on => { if (!on && !removeMode()) selection.clear() }, { defer: true }))

  const removeSelected = async () => {
    const chosen = selection.selected()
    if (!chosen.length || removing()) return
    setRemoving(true)
    // The API takes them out one at a time.
    const results = await Promise.allSettled(chosen.map(design => api.removeFromCollection(props.collection.id, design.id)))
    const gone = new Set(chosen.filter((_, index) => results[index].status === 'fulfilled').map(design => design.id))
    setDesigns(list => list.filter(design => !gone.has(design.id)))
    setRemoving(false)
    if (gone.size < chosen.length) props.showToast(translate('cl_remove_failed'), 'error')
    else props.showToast(gone.size === 1 ? translate('toast_removed_from_collection') : translate('cl_removed', { count: gone.size }))
    if (gone.size === chosen.length) leaveRemoveMode()
    if (gone.size) props.onContentChanged()
  }

  // Renaming happens in place in the heading. Synced collections are renamed the
  // same way as own ones: the sync keeps the local name.
  const startRename = () => { setDraft(props.collection.name); setRenaming(true) }
  /**
   * Writes the edited name. Closing the editor first makes this safe to call
   * twice: pressing Enter saves and unmounts the input, whose blur would
   * otherwise arrive right behind it and save a second time.
   */
  const commitRename = () => {
    if (!renaming()) return
    setRenaming(false)
    const name = draft().trim()
    if (name && name !== props.collection.name) props.onRename(name)
  }

  // - The keys of a file manager, where a click selects -
  let area!: HTMLDivElement
  const onKeyDown = (event: KeyboardEvent) => {
    if (!picker() || (event.target as HTMLElement).closest('button, a, input')) return
    const list = shown()
    const at = list.findIndex(design => design.id === selection.cursor())
    const cards = [...area.querySelectorAll<HTMLElement>('[data-id]')]
    const perRow = Math.max(1, cards.filter(card => card.offsetTop === cards[0].offsetTop).length)
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: perRow, ArrowUp: -perRow }[event.key]
    if (step) {
      event.preventDefault()
      const target = list[at < 0 ? 0 : at + step]
      if (!target) return
      if (event.shiftKey) selection.extendTo(target.id)
      else if (!removeMode()) selection.only(target.id)
      cards.find(card => card.dataset.id === target.id)?.focus()
    } else if (event.key === 'Enter' && list[at] && !removeMode()) { event.preventDefault(); props.onOpenDesign(list[at].id) }
    else if ((event.key === ' ' || event.key === 'Enter') && list[at]) { event.preventDefault(); selection.toggle(list[at].id) }
    else if (event.key === 'Escape') { if (removeMode()) leaveRemoveMode(); else selection.clear() }
    else if (event.key.toLowerCase() === 'a' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); selection.all() }
  }

  // - Gallery: photos in rows that end at the same edge -
  const [width, setWidth] = createSignal(0)
  const watch = (container: HTMLElement) => {
    const observer = new ResizeObserver(entries => setWidth(entries[0].contentRect.width))
    observer.observe(container)
    onCleanup(() => observer.disconnect())
  }
  const boxes = createMemo(() => {
    if (layout() !== 'gallery' || !width()) return []
    const shapes = shown().map(design => ratioOf(design.cover_path))
    if (isNarrow()) return shapes.map(ratio => ({ width: width(), height: Math.round(width() / Math.max(.8, ratio)) }))
    return justify(shapes, width(), PHOTO_ROW, PHOTO_GAP)
  })
  const boxStyle = (index: number) => {
    const box = boxes()[index]
    return box ? { width: `${box.width}px`, '--photo-h': `${box.height}px` } : undefined
  }
  const syncOf = (design: Design) => ({
    status: props.sync.statusMap()[design.id], progress: props.sync.progressMap()[design.id], step: props.sync.stepMap()[design.id],
  })

  return (
    <div class="md-cl-one" classList={{ inspecting: inspects() }}>
      <div class="md-cl-main">
        <header class="md-cl-head">
          <button type="button" class="md-btn quiet small md-cl-back" onClick={() => props.onBack()}><Icon name="chevronLeft" size={16} />{translate('collection_title')}</button>
          <Show when={renaming()} fallback={<h1 class="md-h1" onDblClick={startRename}>{props.collection.name}</h1>}>
            <input class="md-input md-cl-rename" aria-label={translate('col_rename')} value={draft()} onInput={event => setDraft(event.currentTarget.value)}
              ref={element => queueMicrotask(() => { element.focus(); element.select() })} onBlur={commitRename}
              onKeyDown={event => {
                if (event.key === 'Enter') commitRename()
                if (event.key === 'Escape') setRenaming(false)
              }} />
          </Show>
          <Show when={!loading() && !failed()}>
            <span class="md-muted">{shown().length === 1 ? translate('cl_designs_one') : translate('cl_designs', { count: shown().length })}</span>
          </Show>
          <Show when={props.collection.is_hidden}><span class="md-tag"><Icon name="eyeOff" size={14} />{translate('col_hidden')}</span></Show>
          {/* Says where the collection came from - the name alone no longer
              does once it has been renamed here. */}
          <Show when={props.collection.source_platform}>
            {platform => <span class="md-tag" title={translate('col_synced_from', { platform: platformLabel(platform(), translate) })}>{platformLabel(platform(), translate)}</span>}
          </Show>
          <span class="md-spacer" />
          <div class="md-cl-acts">
            <button type="button" class="md-btn" onClick={startRename}><Icon name="edit" /><span>{translate('cl_rename')}</span></button>
            <button type="button" class="md-btn strong" onClick={() => setAdding(true)}><Icon name="plus" /><span>{translate('col_add_designs')}</span></button>
            <Dropdown label={<Icon name="more" />} class="icon md-cl-more" title={translate('cl_more')} align="right" menu>
              {close => <>
                <Show when={designs().length && !inspects()}>
                  <button type="button" class="md-lib-item" role="menuitem" onClick={() => { close(); setRemoveMode(true) }}><Icon name="close" size={16} />{translate('cl_remove_designs')}</button>
                </Show>
                <button type="button" class="md-lib-item" role="menuitem" onClick={() => { close(); props.onToggleHidden() }}>
                  <Icon name={props.collection.is_hidden ? 'eye' : 'eyeOff'} size={16} />{translate(props.collection.is_hidden ? 'col_unhide' : 'col_hide')}
                </button>
                <button type="button" class="md-lib-item md-cl-danger" role="menuitem" onClick={() => { close(); props.onDelete() }}><Icon name="trash" size={16} />{translate('cl_delete')}</button>
              </>}
            </Dropdown>
          </div>
        </header>

        <Show when={designs().length}>
          <Show when={!removeMode()} fallback={
            <div class="md-cl-removing" role="region" aria-label={translate('cl_remove_designs')}>
              <span aria-live="polite">{selection.size() ? translate('cl_selected', { count: selection.size() }) : translate('cl_remove_hint')}</span>
              <span class="md-spacer" />
              <button type="button" class="md-btn small" onClick={leaveRemoveMode}>{translate('btn_cancel')}</button>
              <button type="button" class="md-btn small danger" disabled={!selection.size() || removing()} onClick={removeSelected}>{translate('cl_remove_selected')}</button>
            </div>
          }>
            <div class="md-cl-tools">
              <div class="md-search">
                <Icon name="search" size={16} />
                <input class="md-input" type="search" value={query()} placeholder={translate('cl_search')} aria-label={translate('cl_search')} onInput={event => setQuery(event.currentTarget.value)} />
                <Show when={query()}><button type="button" aria-label={translate('nav_clear_search')} onClick={() => setQuery('')}><Icon name="close" size={16} /></button></Show>
              </div>
              <Dropdown icon="sliders" label={<>{translate('lib_filters')}<Show when={filterCount()}><span class="md-count">{filterCount()}</span></Show></>} set={filterCount() > 0} align="right">
                {() => (
                  <div class="md-cl-filter">
                    <Group label={translate('filter_platform')}>
                      <For each={platforms()}>{key =>
                        <Option on={filters().platform === key} onClick={() => setFilter({ platform: filters().platform === key ? '' : key })}>{platformLabel(key, translate)}</Option>
                      }</For>
                    </Group>
                    <Show when={tags().length}>
                      <Group label={translate('nav_tags')}>
                        <For each={tags()}>{tag =>
                          <Option on={filters().tagIds.includes(tag.id)} onClick={() => setFilter({
                            tagIds: filters().tagIds.includes(tag.id) ? filters().tagIds.filter(id => id !== tag.id) : [...filters().tagIds, tag.id],
                          })}>{tag.name}</Option>
                        }</For>
                      </Group>
                    </Show>
                    <Group label={translate('lib_show')}>
                      <Option on={filters().sharedOnly} onClick={() => setFilter({ sharedOnly: !filters().sharedOnly })}>{translate('lib_shared')}</Option>
                      <Option on={filters().showHidden} onClick={() => setFilter({ showHidden: !filters().showHidden })}>{translate('lib_hidden')}</Option>
                    </Group>
                    <Show when={filterCount()}><button type="button" class="md-btn quiet small" onClick={() => setFilters(noFilters())}>{translate('cl_clear')}</button></Show>
                  </div>
                )}
              </Dropdown>
            </div>
          </Show>
        </Show>

        <Show when={!loading() || designs().length} fallback={<div class="md-cl-wait"><div class="md-spinner" role="status" aria-label={translate('label_loading')} /></div>}>
          <Show when={!failed()} fallback={
            <div class="md-empty">
              <Icon name="alert" size={32} />
              <h2 class="md-h2">{translate('cl_error_title')}</h2>
              <p>{translate('cl_error_hint')}</p>
              <button type="button" class="md-btn" onClick={load}>{translate('cl_try_again')}</button>
            </div>
          }>
            <Show when={shown().length} fallback={
              <div class="md-empty">
                <Icon name={designs().length ? 'search' : 'cube'} size={32} />
                <h2 class="md-h2">{translate(designs().length ? 'cl_none_match' : 'cl_design_empty_title')}</h2>
                <Show when={!designs().length}><p>{translate('cl_design_empty_hint')}</p></Show>
                {/* Everything in here can be hidden; showing it is then the way on. */}
                <Show when={designs().length} fallback={
                  <button type="button" class="md-btn primary" onClick={() => setAdding(true)}><Icon name="plus" />{translate('col_add_designs')}</button>
                }>
                  <button type="button" class="md-btn" onClick={() => { setQuery(''); setFilters({ ...noFilters(), showHidden: !narrowed() }) }}>
                    {translate(narrowed() ? 'cl_clear' : 'lib_hidden')}
                  </button>
                </Show>
              </div>
            }>
              <div ref={area} class="md-lib-area" onKeyDown={onKeyDown}>
                <div ref={watch} class="md-lib-grid" classList={{ photos: layout() === 'gallery' }} role={picker() ? 'listbox' : undefined}
                  aria-multiselectable={picker() ? true : undefined} aria-label={picker() ? props.collection.name : undefined}
                  // Lets Tab reach the grid before anything in it has been selected.
                  tabindex={picker() && !selection.cursor() ? 0 : undefined}>
                  <For each={shown()}>{(design, index) =>
                    <DesignCard design={design} onOpen={() => { if (!removeMode()) props.onOpenDesign(design.id) }} sync={syncOf(design)} selection={picker()}
                      style={boxStyle(index())} onCoverLoad={image => rememberRatio(design.cover_path, image)} />
                  }</For>
                </div>
              </div>
            </Show>
          </Show>
        </Show>
      </div>

      <Show when={inspects()}>
        <aside class="md-cl-inspector" aria-label={translate('lib_inspector')}>
          <Show when={selection.size()} fallback={
            <div class="md-cl-pick"><Icon name="cube" size={28} /><h2 class="md-h3">{translate('lib_pick_title')}</h2><p>{translate('lib_pick_body')}</p></div>
          }>
            <Show when={selection.size() === 1 && selection.selected()[0]} fallback={<h2 class="md-h2">{translate('cl_selected', { count: selection.size() })}</h2>}>
              {design => <Preview design={design()} name={displayName(design(), lang(), translateDesigns())} onOpen={() => props.onOpenDesign(design().id)} />}
            </Show>
            <button type="button" class="md-btn" disabled={removing()} onClick={removeSelected}><Icon name="close" />{translate('cl_remove_selected')}</button>
          </Show>
        </aside>
      </Show>

      <Show when={adding()}>
        <AddDesignsToCollectionModal collectionId={props.collection.id} collectionName={props.collection.name} onClose={() => setAdding(false)}
          onAdded={() => { load(); props.onContentChanged() }} showToast={props.showToast} />
      </Show>
    </div>
  )
}

/** The selected design beside the grid. Editing it is up to its own page. */
function Preview(props: { design: Design; name: string; onOpen: () => void }) {
  const { translate } = useI18n()
  const { user } = useAuth()
  const own = () => props.design.source_platform === 'manual' && !props.design.is_shared
  const origin = () => own() ? translate('lib_your_upload')
    : [displayAuthor(props.design, user()?.name), props.design.source_platform && platformLabel(props.design.source_platform, translate)].filter(Boolean).join(', ')
  return (
    <>
      <div class="md-cl-preview"><Cover path={props.design.cover_path} /><div class="md-lib-badges"><Badges design={props.design} /></div></div>
      <h2 class="md-h2">{props.name}</h2>
      <p class="md-muted">{origin()}</p>
      <button type="button" class="md-btn primary" onClick={() => props.onOpen()}><Icon name="external" />{translate('q_open_design')}</button>
    </>
  )
}
