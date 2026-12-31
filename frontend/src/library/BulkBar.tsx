import { For, Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js'
import type { GridMainDeps } from '../app/gridMain'
import { Icon } from '../components/Icon'
import { useI18n } from '../i18n/index'
import type { Design } from '../types'
import { canCheck, isOwn } from './bulk'
import type { Bulk } from './bulk'
import { Dropdown } from './Dropdown'
import { plural } from './filters'
import type { Selection } from './selection'
import { TagPicker } from './TagPicker'

export interface BulkProps { deps: GridMainDeps; selection: Selection; bulk: Bulk }

/** The tags every selected design carries are ticked; ticking adds to all. */
function TagMenu(props: BulkProps) {
  const { translate } = useI18n()
  const own = () => props.selection.selected().filter(isOwn)
  const common = () => {
    const [first, ...rest] = own()
    return (first?.tags ?? []).map(tag => tag.id).filter(id => rest.every(design => design.tags?.some(tag => tag.id === id)))
  }
  return (
    <Dropdown label={translate('lib_tags')} class="small" disabled={!own().length || !!props.bulk.progress()} title={own().length ? undefined : translate('lib_not_yours')}>
      {() => <>
        <h3>{translate('lib_tags_on_all')}</h3>
        <TagPicker allTags={props.deps.allTags()} selected={common()} onToggle={props.bulk.toggleTag} />
      </>}
    </Dropdown>
  )
}

function CollectionMenu(props: BulkProps) {
  const { translate } = useI18n()
  const [query, setQuery] = createSignal('')
  const hits = () => props.deps.allCollections().filter(collection => collection.name.toLowerCase().includes(query().trim().toLowerCase()))
  const isNew = () => query().trim() && !props.deps.allCollections().some(collection => collection.name.toLowerCase() === query().trim().toLowerCase())
  return (
    <Dropdown label={translate('lib_collection')} icon="folder" class="small" disabled={!!props.bulk.progress()}>
      {close => <>
        <div class="md-search">
          <Icon name="search" size={16} />
          <input class="md-input" type="search" value={query()} placeholder={translate('collection_search_placeholder')}
            aria-label={translate('collection_search_placeholder')} onInput={event => setQuery(event.currentTarget.value)} />
        </div>
        <div class="md-lib-ticks">
          <For each={hits()}>{collection =>
            <button class="md-lib-item" onClick={() => { close(); props.bulk.toCollection(collection) }}>
              <Icon name="folder" size={16} /><span class="md-ellipsis">{collection.name}</span><span class="n">{collection.design_count}</span>
            </button>
          }</For>
          <Show when={isNew()}>
            <button class="md-lib-item" onClick={async () => { if (await props.bulk.toNewCollection(query().trim())) close() }}>
              <Icon name="plus" size={16} /><span class="md-ellipsis">{translate('collection_create', { name: query().trim() })}</span>
            </button>
          </Show>
          <Show when={!hits().length && !isNew()}><p class="md-hint">{translate('lib_no_collections')}</p></Show>
        </div>
      </>}
    </Dropdown>
  )
}

/** The buttons for whatever is selected, in the bar and in the inspector alike. */
export function BulkButtons(props: BulkProps & { onDelete: () => void; withDelete?: boolean }) {
  const { translate } = useI18n()
  const own = () => props.selection.selected().filter(isOwn)
  const busy = () => !!props.bulk.progress()
  const allHidden = () => own().length > 0 && own().every(design => design.is_hidden)
  const checkable = () => props.selection.selected().some(canCheck)
  return (
    <>
      <TagMenu {...props} />
      <CollectionMenu {...props} />
      <button class="md-btn small" disabled={busy() || !checkable()} title={checkable() ? undefined : translate('lib_no_source')} onClick={props.bulk.check}>
        <Icon name="refresh" size={16} />{translate('lib_check_update')}
      </button>
      <button class="md-btn small" disabled={busy() || !own().length} title={own().length ? undefined : translate('lib_not_yours')}
        onClick={() => props.bulk.setHidden(!allHidden())}>
        <Icon name={allHidden() ? 'eye' : 'eyeOff'} size={16} />{translate(allHidden() ? 'lib_unhide' : 'lib_hide')}
      </button>
      <Show when={props.withDelete}>
        <button class="md-btn small quiet md-lib-delete" disabled={busy() || !own().length} title={own().length ? undefined : translate('lib_not_yours')} onClick={props.onDelete}>
          <Icon name="trash" size={16} />{translate('lib_delete')}
        </button>
      </Show>
    </>
  )
}

/** The bar over the list while something is selected. */
export function BulkBar(props: BulkProps & { onDelete: () => void }) {
  const { translate } = useI18n()
  let tick!: HTMLInputElement
  const all = () => props.selection.size() === props.deps.sortedDesigns().length
  // Not an attribute, so it cannot be written in the markup.
  createEffect(() => { tick.indeterminate = !all() })
  return (
    <div class="md-lib-bulk" role="region" aria-label={translate('lib_selected', { count: props.selection.size() })}>
      <label class="md-check">
        <input ref={tick} type="checkbox" checked={all()} aria-label={translate('lib_select_all')}
          onChange={() => { if (tick.checked) props.selection.all(); else props.selection.clear() }} />
        <b aria-live="polite">{props.bulk.progress() ? translate('lib_working', props.bulk.progress()!) : translate('lib_selected', { count: props.selection.size() })}</b>
      </label>
      <BulkButtons {...props} withDelete />
      <button class="md-btn small quiet md-lib-end" onClick={props.selection.clear}>{translate('lib_clear_selection')}</button>
    </div>
  )
}

/** Which designs an action did not work for, and why. */
export function BulkFailures(props: { bulk: Bulk }) {
  const { translate } = useI18n()
  return (
    <Show when={props.bulk.failures()}>{failures =>
      <div class="md-lib-failures" role="alert">
        <Icon name="alert" />
        <div>
          <b>{translate('lib_bulk_failed', { failed: failures().list.length, total: failures().total })}</b>
          <ul><For each={failures().list}>{failure => <li>{failure.name}: {failure.reason}</li>}</For></ul>
        </div>
        <button class="md-btn small quiet" onClick={props.bulk.dismiss}>{translate('lib_dismiss')}</button>
      </div>
    }</Show>
  )
}

/** Asks before designs are deleted; what is only shared with the user stays. */
export function DeleteDialog(props: { designs: Design[]; bulk: Bulk; onClose: () => void }) {
  const { translate } = useI18n()
  // Taken once: the selection behind the dialog can change with the next refresh,
  // and what is deleted has to be what was asked about.
  const own = props.designs.filter(isOwn)
  const shared = props.designs.length - own.length
  // Preselected, because a design deleted on purpose is one the user does not
  // want back, and the library sync would fetch it again on its next run.
  const [exclude, setExclude] = createSignal(own.some(design => !!design.source_url))
  let cancel!: HTMLButtonElement
  let dialog!: HTMLDivElement
  onMount(() => {
    const before = document.activeElement as HTMLElement | null
    cancel.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') props.onClose()
      if (event.key !== 'Tab') return
      const all = [...dialog.querySelectorAll<HTMLElement>('button, input')]
      const next = all.indexOf(document.activeElement as HTMLElement) + (event.shiftKey ? -1 : 1)
      event.preventDefault()
      all[(next + all.length) % all.length].focus()
    }
    document.addEventListener('keydown', onKey)
    onCleanup(() => { document.removeEventListener('keydown', onKey); before?.focus?.() })
  })
  return (
    <div class="md-overlay" onClick={event => { if (event.target === event.currentTarget) props.onClose() }}>
      <div class="md-dialog md-lib-ask" ref={dialog} role="alertdialog" aria-modal="true" aria-labelledby="md-lib-ask">
        <h2 class="md-h2" id="md-lib-ask">{plural(translate, 'lib_delete_title', own.length, { name: own.length ? props.bulk.name(own[0]) : '' })}</h2>
        <p>{translate(own.length === 1 ? 'lib_delete_body_one' : 'lib_delete_body')}</p>
        <Show when={shared}><p class="md-hint">{plural(translate, 'lib_delete_shared', shared)}</p></Show>
        <Show when={own.some(design => !!design.source_url)}>
          <label class="md-check">
            <input type="checkbox" checked={exclude()} onChange={event => setExclude(event.currentTarget.checked)} />
            {translate('delete_exclude_from_sync')}
          </label>
        </Show>
        <div class="md-dialog-actions">
          <button class="md-btn" ref={cancel} onClick={props.onClose}>{translate('btn_cancel')}</button>
          <button class="md-btn danger" onClick={() => { props.onClose(); props.bulk.remove(own, exclude()) }}>
            <Icon name="trash" size={16} />{plural(translate, 'lib_delete_n', own.length)}
          </button>
        </div>
      </div>
    </div>
  )
}
