import { batch, createSignal, onCleanup, onMount } from 'solid-js'
import type { GridMainDeps, SortField } from '../app/gridMain'
import { useI18n } from '../i18n/index'
import { FilterFields } from '../library/FilterFields'
import { loadCustomFields, noFilters } from '../library/filters'
import type { SortDir } from '../library/filters'
import type { Filters, Tag } from '../types'
import { Icon } from './Icon'

/**
 * Every filter on one sheet: from the side, and over the whole width on a phone.
 * Nothing is applied before "Apply", so closing it any other way changes nothing.
 */
export function FilterModal(props: {
  filters: Filters
  setFilters: (filters: Filters) => void
  allTags: Tag[]
  onClose: () => void
  /** The library's; without it order, page size and collections are left out. */
  deps?: GridMainDeps
}) {
  const { translate } = useI18n()
  const deps = props.deps
  const [local, setLocal] = createSignal<Filters>({ ...props.filters })
  const [perPage, setPerPage] = createSignal(deps?.perPage() ?? 50)
  const [sort, setSort] = createSignal<{ field: SortField; dir: SortDir }>({ field: deps?.sortField() ?? 'updated_at', dir: deps?.sortDir() ?? 'desc' })
  let sheet!: HTMLDivElement

  onMount(() => {
    loadCustomFields()
    const before = document.activeElement as HTMLElement | null
    sheet.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') props.onClose()
      if (event.key !== 'Tab') return
      // Keeps the focus on the sheet while it covers the page.
      const all = [...sheet.querySelectorAll<HTMLElement>('button, input, select')]
      const edge = event.shiftKey ? all[0] : all[all.length - 1]
      if (document.activeElement !== edge && !(event.shiftKey && document.activeElement === sheet)) return
      event.preventDefault()
      ;(event.shiftKey ? all[all.length - 1] : all[0]).focus()
    }
    document.addEventListener('keydown', onKey)
    onCleanup(() => { document.removeEventListener('keydown', onKey); before?.focus?.() })
  })

  const apply = (filters: Filters, size: number) => {
    const moved = deps && (sort().field !== deps.sortField() || sort().dir !== deps.sortDir() || size !== deps.perPage())
    // Together, or the list would first be asked for with half of the changes.
    batch(() => {
      props.setFilters(filters)
      if (moved) deps!.applyView({ sort: sort(), perPage: size })
    })
    props.onClose()
  }

  return (
    <div class="md-overlay md-lib-sheet-back" onClick={event => { if (event.target === event.currentTarget) props.onClose() }}>
      <div class="md-lib-sheet" ref={sheet} tabindex="-1" role="dialog" aria-modal="true" aria-label={translate('lib_filters')}>
        <header>
          <h2 class="md-h2">{translate('lib_filters')}</h2>
          <button class="md-btn quiet icon" aria-label={translate('btn_close')} onClick={props.onClose}><Icon name="close" /></button>
        </header>
        <div class="md-lib-sheet-body">
          <FilterFields filters={local()} change={change => setLocal(change)} allTags={props.allTags}
            library={deps && {
              collections: deps.allCollections(), openCollections: id => { props.onClose(); deps.openCollections(id) },
              perPage: perPage(), onPerPage: setPerPage, sort: sort(), onSort: (field, dir) => setSort({ field, dir }),
            }} />
        </div>
        <footer>
          <button class="md-btn" onClick={() => apply(noFilters(), 50)}>{translate('lib_clear_all')}</button>
          <button class="md-btn primary" onClick={() => apply(local(), perPage())}>{translate('filter_apply')}</button>
        </footer>
      </div>
    </div>
  )
}
