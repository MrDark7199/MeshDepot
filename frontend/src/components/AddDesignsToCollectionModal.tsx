import { For, Show, createSignal, onCleanup } from 'solid-js'
import { platformLabel } from '../constants/platforms'
import { useI18n } from '../i18n/index'
import { Cover } from '../library/DesignParts'
import { useAuth } from '../services/AuthContext'
import { api } from '../services/api'
import type { Design, DesignID } from '../types'
import { displayAuthor, displayName } from '../utils/designText'
import { Dialog } from './ConfirmModals'
import { Icon } from './Icon'
import '../collections/collections.css'

/**
 * Modal for adding designs to a collection. Lists the user's addable designs
 * (owned or shared, not yet in the collection) server-side with search + paging,
 * lets the user multi-select, and adds the chosen ones on confirm.
 */
export function AddDesignsToCollectionModal(props: {
  collectionId: number
  collectionName: string
  onClose: () => void
  onAdded: () => void
  showToast: (message: string, variant?: string) => void
}) {
  const { translate, lang, translateDesigns } = useI18n()
  const { user } = useAuth()
  const PER_PAGE = 40
  const [search, setSearch] = createSignal('')
  const [items, setItems] = createSignal<Design[]>([])
  const [total, setTotal] = createSignal(0)
  const [loading, setLoading] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const [adding, setAdding] = createSignal(false)
  const [selected, setSelected] = createSignal<Set<DesignID>>(new Set())
  let pageLoaded = 0
  let latest = 0
  let searchTimer: ReturnType<typeof setTimeout>

  const load = async (page: number, query: string, append: boolean) => {
    // A slow answer to an earlier search must not replace the newer one.
    const run = ++latest
    setLoading(true); setFailed(false)
    try {
      const response: any = await api.getAddableDesigns(props.collectionId, query, page, PER_PAGE)
      if (run !== latest) return
      const incoming: Design[] = response.data?.items || []
      setItems(previous => append ? [...previous, ...incoming] : incoming)
      setTotal(response.data?.total ?? 0)
      pageLoaded = page
    } catch { if (run === latest) setFailed(true) }
    finally { if (run === latest) setLoading(false) }
  }
  load(1, '', false)
  onCleanup(() => { clearTimeout(searchTimer); latest++ })

  const onSearch = (query: string) => {
    setSearch(query)
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => load(1, query.trim(), false), 300)
  }

  const toggle = (id: DesignID) => setSelected(previous => {
    const next = new Set(previous)
    next.has(id) ? next.delete(id) : next.add(id)
    return next
  })

  const confirm = async () => {
    if (selected().size === 0) return
    setAdding(true)
    try {
      await api.addToCollection(props.collectionId, [...selected()])
      props.showToast(translate('col_add_done', { n: selected().size }))
      props.onAdded()
      props.onClose()
    } catch { props.showToast(translate('col_add_failed'), 'error') }
    finally { setAdding(false) }
  }

  const origin = (design: Design) => [
    displayAuthor(design, user()?.name),
    design.source_platform && platformLabel(design.source_platform, translate),
    design.is_shared && translate('cl_shared'),
  ].filter(Boolean).join(', ')
  const hasMore = () => items().length < total()

  return (
    <Dialog title={translate('col_add_title', { name: props.collectionName })} onClose={props.onClose} class="md-cl-add">
      <div class="md-search">
        <Icon name="search" size={16} />
        <input class="md-input" data-first type="search" value={search()} placeholder={translate('col_add_search')} aria-label={translate('col_add_search')}
          onInput={event => onSearch(event.currentTarget.value)} />
        <Show when={search()}>
          <button type="button" aria-label={translate('nav_clear_search')} onClick={() => { clearTimeout(searchTimer); setSearch(''); load(1, '', false) }}><Icon name="close" size={16} /></button>
        </Show>
      </div>
      <div class="md-cl-add-list" aria-busy={loading()}>
        <For each={items()}>{design => (
          <label classList={{ on: selected().has(design.id) }}>
            <input type="checkbox" checked={selected().has(design.id)} onChange={() => toggle(design.id)} />
            <span class="thumb"><Cover path={design.cover_path} /></span>
            <span class="text"><b class="md-ellipsis">{displayName(design, lang(), translateDesigns())}</b><small class="md-ellipsis">{origin(design)}</small></span>
          </label>
        )}</For>
        <Show when={!loading() && !failed() && items().length === 0}><p class="note">{translate('col_add_empty')}</p></Show>
        <Show when={loading()}><p class="note">{translate('label_loading')}</p></Show>
        <Show when={failed()}>
          <p class="note" role="alert">{translate('cl_error_hint')}</p>
          <button type="button" class="md-btn small" onClick={() => load(1, search().trim(), false)}>{translate('cl_try_again')}</button>
        </Show>
        <Show when={hasMore() && !loading() && !failed()}>
          <button type="button" class="md-btn small" onClick={() => load(pageLoaded + 1, search().trim(), true)}>{translate('col_add_load_more')}</button>
        </Show>
      </div>
      <div class="md-dialog-actions">
        <span class="md-muted">{translate('col_add_total', { n: total() })}</span>
        <button type="button" class="md-btn" onClick={() => props.onClose()}>{translate('btn_cancel')}</button>
        <button type="button" class="md-btn primary" disabled={selected().size === 0 || adding()} onClick={confirm}>{translate('col_add_confirm', { n: selected().size })}</button>
      </div>
    </Dialog>
  )
}
