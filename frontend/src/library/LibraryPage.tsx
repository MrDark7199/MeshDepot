import { For, Match, Show, Switch, createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js'
import type { GridMainDeps, SortField } from '../app/gridMain'
import { DesignCard } from '../components/DesignCard'
import { DesignRow } from '../components/DesignRow'
import { DownloadPlaceholder } from '../components/DownloadPlaceholder'
import { Icon } from '../components/Icon'
import { isNarrow } from '../hooks/useNarrow'
import { useI18n } from '../i18n/index'
import { useTheme } from '../ThemeContext'
import type { Design, DownloadJob } from '../types'
import { BulkBar, BulkFailures, DeleteDialog } from './BulkBar'
import { createBulk } from './bulk'
import { activeFilters, loadCustomFields } from './filters'
import { InkHero } from './InkHero'
import { Inspector } from './Inspector'
import { justify, ratioOf, rememberRatio } from './justified'
import { EmptyLibrary, LoadError, NoHits, Skeleton } from './LibraryStates'
import { Pagination } from './Pagination'
import { createSelection } from './selection'
import { Toolbar } from './Toolbar'
import './library.css'

/** Row height aimed for in the gallery, and the gap between its photos. */
const PHOTO_ROW = 310
const PHOTO_GAP = 20

export function LibraryPage(props: { deps: GridMainDeps }) {
  const deps = props.deps
  const { translate } = useI18n()
  const { layout } = useTheme()
  const selection = createSelection(deps.sortedDesigns)
  const bulk = createBulk(deps, selection)
  const [panelOpen, setPanelOpen] = createSignal(false)
  const [deleting, setDeleting] = createSignal<Design[] | null>(null)
  onMount(loadCustomFields)

  const filtered = createMemo(() => activeFilters(deps.filters(), deps.allTags(), translate).length > 0)
  const plain = () => !filtered() && !deps.search()
  // Known whenever the library was last loaded without anything narrowing it.
  const [libraryTotal, setLibraryTotal] = createSignal<number | null>(null)
  createEffect(on([deps.loading, deps.totalDesigns], ([loading, total]) => { if (!loading && plain()) setLibraryTotal(total) }))
  // Whether the list on screen is the unfiltered one. Asking plain() instead would
  // call a library empty between clearing a search and the answer to it.
  const [loadedPlain, setLoadedPlain] = createSignal<boolean | null>(deps.loading() ? null : plain())
  createEffect(on(deps.loading, loading => { if (!loading) setLoadedPlain(plain()) }, { defer: true }))

  // A later refresh in the background may work where the load did not, and then
  // the warning is out of date. That refresh always hands over a new list.
  const [failed, setFailed] = createSignal(deps.loadFailed())
  createEffect(on(deps.loading, loading => { if (!loading) setFailed(deps.loadFailed()) }, { defer: true }))
  createEffect(on(deps.designs, () => setFailed(false), { defer: true }))

  const jobs = createMemo(() => deps.page() === 1 ? deps.visibleDownloadJobs() : [])
  // A running download stands where its design will be. A failed one has no design
  // to hold a place for, only a reason to read, so those get a line each on top.
  const coming = createMemo(() => jobs().filter(job => job.status !== 'failed'))
  const failedJobs = createMemo(() => jobs().filter(job => job.status === 'failed'))
  const nothing = () => !deps.designs().length && !coming().length
  // The last page empties when its designs are deleted; the one before has some.
  createEffect(() => {
    if (deps.loading() || deps.designs().length || deps.page() === 1 || !deps.totalDesigns()) return
    const last = Math.ceil(deps.totalDesigns() / deps.perPage())
    if (deps.page() > last) { deps.setPage(last); deps.loadDesigns(deps.search(), deps.filters(), last) }
  })

  /** In workspace a click selects - but a phone has neither room nor a double click. */
  const picks = () => layout() === 'workspace' && !isNarrow()
  // Rows are what workspace shows on a phone, whichever view the desk uses.
  const asList = () => deps.viewMode() === 'list' || (layout() === 'workspace' && isNarrow())
  // Without ticks to see, nothing should stay selected.
  createEffect(on([() => layout(), asList, isNarrow], () => { if (!picks() && (!asList() || isNarrow())) selection.clear() }, { defer: true }))
  const barShown = () => asList() && !picks() ? selection.size() > 0 : selection.size() > 1
  const syncOf = (design: Design) => ({
    status: deps.sync.statusMap()[design.id], progress: deps.sync.progressMap()[design.id], step: deps.sync.stepMap()[design.id],
  })
  const hero = () => layout() === 'ink' && !asList() && plain() && !panelOpen() && deps.page() === 1
    && deps.sortField() === 'updated_at' && deps.sortDir() === 'desc' && deps.designs().length > 0

  // - Workspace: the keyboard -
  let area!: HTMLDivElement
  const element = (id: string) => area.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)
  const onKeyDown = (event: KeyboardEvent) => {
    if (!picks() || (event.target as HTMLElement).closest('button, a, input, select')) return
    const list = deps.sortedDesigns()
    const at = list.findIndex(design => design.id === selection.cursor())
    const move = (to: number) => {
      event.preventDefault()
      const target = list[Math.min(list.length - 1, Math.max(0, to))]
      if (!target) return
      if (event.shiftKey) selection.extendTo(target.id); else selection.only(target.id)
      element(target.id)?.focus()
    }
    // As many as stand in the first row, read off the page: the width decides.
    const perRow = () => {
      if (asList()) return 1
      const cards = [...area.querySelectorAll<HTMLElement>('[data-id]')]
      return Math.max(1, cards.filter(card => card.offsetTop === cards[0].offsetTop).length)
    }
    switch (event.key) {
      case 'ArrowRight': if (!asList()) move(at + 1); break
      case 'ArrowLeft': if (!asList()) move(at - 1); break
      case 'ArrowDown': if (at + perRow() < list.length || asList()) move(at + perRow()); else event.preventDefault(); break
      case 'ArrowUp': if (at - perRow() >= 0 || asList()) move(at - perRow()); else event.preventDefault(); break
      case 'Home': move(0); break
      case 'End': move(list.length - 1); break
      case 'Enter': if (list[at]) { event.preventDefault(); deps.openDesign(list[at]) } break
      case ' ': if (list[at]) { event.preventDefault(); selection.toggle(list[at].id) } break
      case 'Escape': selection.clear(); break
      case 'a': case 'A': if (event.ctrlKey || event.metaKey) { event.preventDefault(); selection.all() } break
    }
  }

  // - Gallery: the photo rows -
  const [width, setWidth] = createSignal(0)
  const watch = (container: HTMLElement) => {
    const observer = new ResizeObserver(entries => setWidth(entries[0].contentRect.width))
    observer.observe(container)
    onCleanup(() => observer.disconnect())
  }
  const boxes = createMemo(() => {
    if (layout() !== 'gallery' || !width()) return []
    const shapes = [...coming().map(() => ratioOf()), ...deps.sortedDesigns().map(design => ratioOf(design.cover_path))]
    // One photo per row on a phone, in its own shape.
    if (isNarrow()) return shapes.map(ratio => ({ width: width(), height: Math.round(width() / Math.max(.8, ratio)) }))
    return justify(shapes, width(), PHOTO_ROW, PHOTO_GAP)
  })
  const boxStyle = (index: number) => {
    const box = boxes()[index]
    return box ? { width: `${box.width}px`, '--photo-h': `${box.height}px` } : undefined
  }

  const placeholder = (job: DownloadJob, index: () => number, row: boolean) => (
    <DownloadPlaceholder job={job} row={row} style={row ? undefined : boxStyle(index())}
      onCancel={() => deps.downloads.cancel(job.id)} onRetry={() => deps.downloads.retry(job.id)}
      onDismiss={() => deps.downloads.dismiss(job.id)} onOpenSettings={() => deps.openSettings('platforms')} />
  )
  const failedList = () => (
    <Show when={failedJobs().length}>
      <div class="md-lib-jobs"><For each={failedJobs()}>{(job, index) => placeholder(job, index, true)}</For></div>
    </Show>
  )
  const cards = () => (
    <>
      {/* A listbox holds nothing but its options. */}
      <Show when={coming().length && picks()}>
        <div class="md-lib-grid jobs"><For each={coming()}>{(job, index) => placeholder(job, index, false)}</For></div>
      </Show>
      <div class="md-lib-grid" ref={watch} classList={{ photos: layout() === 'gallery' }} role={picks() ? 'listbox' : undefined}
        aria-multiselectable={picks() ? true : undefined} aria-label={picks() ? translate('nav_library') : undefined}
        // Lets Tab reach the grid before anything in it has been selected.
        tabindex={picks() && !selection.cursor() ? 0 : undefined}>
        <Show when={!picks()}><For each={coming()}>{(job, index) => placeholder(job, index, false)}</For></Show>
        <For each={deps.sortedDesigns()}>{(design, index) =>
          <DesignCard design={design} onOpen={deps.openDesign} onSync={deps.syncOne} sync={syncOf(design)}
            selection={picks() ? selection : undefined} style={boxStyle(coming().length + index())}
            onCoverLoad={image => rememberRatio(design.cover_path, image)} />
        }</For>
      </div>
    </>
  )
  const heading = (field: SortField, label: string, name: string) => (
    <div class={name} role="columnheader" aria-sort={deps.sortField() === field ? (deps.sortDir() === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button classList={{ on: deps.sortField() === field }} onClick={() => deps.toggleSort(field)}>
        {label}<Show when={deps.sortField() === field}><Icon name={deps.sortDir() === 'asc' ? 'chevronUp' : 'chevronDown'} size={14} /></Show>
      </button>
    </div>
  )
  const list = () => (
    <div class="md-lib-list" role={picks() ? 'grid' : 'table'} aria-multiselectable={picks() ? true : undefined} aria-label={translate('nav_library')}
      tabindex={picks() && !selection.cursor() ? 0 : undefined}>
      <div class="md-lib-row head" role="row">
        <label class="tick" role="columnheader">
          <input type="checkbox" checked={selection.size() > 0 && selection.size() === deps.sortedDesigns().length} aria-label={translate('lib_select_all')}
            onChange={event => { if (event.currentTarget.checked) selection.all(); else selection.clear() }} />
        </label>
        <div class="thumb" role="columnheader" />
        {heading('name', translate('sort_name'), 'name')}
        <div class="author" role="columnheader">{translate('lib_col_author')}</div>
        {heading('platform', translate('sort_platform'), 'platform')}
        <div class="time" role="columnheader">{translate('lib_col_time')}</div>
        <div class="files" role="columnheader">{translate('stats_label_files')}</div>
        {heading('updated_at', translate('lib_col_updated'), 'date')}
        <div class="act" role="columnheader" />
      </div>
      <For each={coming()}>{(job, index) => placeholder(job, index, true)}</For>
      <For each={deps.sortedDesigns()}>{design =>
        <DesignRow design={design} onOpen={deps.openDesign} onSync={deps.syncOne} sync={syncOf(design)} selection={selection} picks={picks()} />
      }</For>
    </div>
  )

  return (
    <main class="md-lib" classList={{ inspecting: picks() }}>
      <Switch>
        <Match when={nothing() && deps.loading() && (failed() && plain() || loadedPlain() === null)}><Skeleton row={asList()} /></Match>
        <Match when={!deps.designs().length && failed() && plain()}><LoadError deps={deps} /></Match>
        <Match when={nothing() && plain() && loadedPlain()}>{failedList()}<EmptyLibrary deps={deps} /></Match>
        <Match when={true}>
          <Show when={hero()}><InkHero designs={deps.designs()} onOpen={deps.openDesign} /></Show>
          <Show when={barShown() && picks()} fallback={
            <Toolbar deps={deps} libraryTotal={libraryTotal()} panelOpen={panelOpen()} setPanelOpen={setPanelOpen} />
          }>
            <BulkBar deps={deps} selection={selection} bulk={bulk} onDelete={() => setDeleting(selection.selected())} />
          </Show>
          <Show when={barShown() && !picks()}>
            <BulkBar deps={deps} selection={selection} bulk={bulk} onDelete={() => setDeleting(selection.selected())} />
          </Show>
          <BulkFailures bulk={bulk} />
          <Show when={failed() && deps.designs().length}>
            <div class="md-lib-stale" role="alert"><Icon name="alert" /><span>{translate('lib_stale')}</span>
              <button class="md-btn small" onClick={deps.retryLoad}>{translate('lib_retry')}</button></div>
          </Show>
          {failedList()}
          <Show when={!nothing()} fallback={
            // The toolbar stays where it is: the search field may be in it, in use.
            <Show when={!deps.loading() && (failed() || !plain())} fallback={<Skeleton row={asList()} />}>
              <Show when={failed()} fallback={<NoHits deps={deps} filtered={filtered()} />}><LoadError deps={deps} /></Show>
            </Show>
          }>
            <Show when={layout() === 'ink' && !asList()}><h2 class="md-h2">{translate(plain() ? 'lib_all_designs' : 'lib_results')}</h2></Show>
            <div class="md-lib-area" ref={area} aria-busy={deps.loading()} onKeyDown={onKeyDown}>
              <Show when={asList()} fallback={cards()}>{list()}</Show>
            </div>
            <Pagination deps={deps} />
          </Show>
        </Match>
      </Switch>
      <Show when={picks() && !(nothing() && (plain() || failed()))}>
        <Inspector deps={deps} selection={selection} bulk={bulk} onDelete={() => setDeleting(selection.selected())} />
      </Show>
      <Show when={deleting()}>{designs => <DeleteDialog designs={designs()} bulk={bulk} onClose={() => setDeleting(null)} />}</Show>
    </main>
  )
}
