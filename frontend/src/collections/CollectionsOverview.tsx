import { For, Show, createEffect, createSignal, on, onCleanup, onMount } from 'solid-js'
import { Dialog } from '../components/ConfirmModals'
import { Icon } from '../components/Icon'
import { platformLabel } from '../constants/platforms'
import { useI18n } from '../i18n/index'
import { Cover } from '../library/DesignParts'
import { api } from '../services/api'
import type { Collection } from '../types'

/** Photos on one tile. */
const COVERS = 4
/** The covers of a collection, until its number of designs changes. */
const coverCache = new Map<string, string[]>()

export function CollectionsOverview(props: {
  collections: Collection[]
  loaded: boolean
  failed: boolean
  onRetry: () => void
  onOpen: (id: number) => void
  onCreate: (name: string) => Promise<boolean>
  startCreating: boolean
  onCreatingStarted: () => void
}) {
  const { translate } = useI18n()
  const [naming, setNaming] = createSignal(false)
  createEffect(() => { if (props.startCreating) { setNaming(true); props.onCreatingStarted() } })
  const newButton = () => (
    <button type="button" class="md-btn strong" onClick={() => setNaming(true)}><Icon name="plus" />{translate('cl_new_title')}</button>
  )
  return (
    <>
      <Show when={props.collections.length} fallback={
        <Show when={props.loaded} fallback={<div class="md-cl-wait"><div class="md-spinner" role="status" aria-label={translate('label_loading')} /></div>}>
          <Show when={!props.failed} fallback={
            <div class="md-empty">
              <Icon name="alert" size={32} />
              <h1 class="md-h2">{translate('cl_error_title')}</h1>
              <p>{translate('cl_error_hint')}</p>
              <button type="button" class="md-btn" onClick={props.onRetry}>{translate('cl_try_again')}</button>
            </div>
          }>
            <div class="md-empty">
              <Icon name="folder" size={32} />
              <h1 class="md-h2">{translate('cl_empty_title')}</h1>
              <p>{translate('cl_empty_hint')}</p>
              {newButton()}
            </div>
          </Show>
        </Show>
      }>
        <header class="md-cl-head">
          <h1 class="md-h1">{translate('collection_title')}</h1>
          <span class="md-muted">{props.collections.length === 1 ? translate('cl_count_one') : translate('cl_count', { count: props.collections.length })}</span>
          <span class="md-spacer" />
          {newButton()}
        </header>
        <ul class="md-cl-tiles">
          <For each={props.collections}>{collection => <Tile collection={collection} onOpen={() => props.onOpen(collection.id)} />}</For>
        </ul>
      </Show>
      <Show when={naming()}><NewCollection onClose={() => setNaming(false)} onCreate={props.onCreate} /></Show>
    </>
  )
}

function Tile(props: { collection: Collection; onOpen: () => void }) {
  const { translate } = useI18n()
  const [covers, setCovers] = createSignal<string[]>([])
  const [seen, setSeen] = createSignal(false)
  let tile!: HTMLLIElement

  // The list of collections names no photos, so each tile asks for its own
  // designs - but only once it is about to be seen.
  onMount(() => {
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setSeen(true); observer.disconnect() }
    }, { rootMargin: '300px' })
    observer.observe(tile)
    onCleanup(() => observer.disconnect())
  })
  createEffect(on(() => [seen(), props.collection.id, props.collection.design_count] as const, ([visible, id, count]) => {
    if (!visible || !count) { setCovers([]); return }
    const key = `${id}:${count}`
    const known = coverCache.get(key)
    if (known) { setCovers(known); return }
    api.getCollectionDesigns(id).then(response => {
      const found = (response.data || []).map(design => design.cover_path).filter((path): path is string => !!path).slice(0, COVERS)
      coverCache.set(key, found)
      setCovers(found)
    }).catch(() => {})
  }))

  const count = () => props.collection.design_count ?? 0
  return (
    <li ref={tile} class="md-cl-tile" classList={{ hidden: !!props.collection.is_hidden }}>
      <div class="md-cl-mosaic" data-count={covers().length}>
        <For each={covers()} fallback={<span><Icon name="folder" size={32} /></span>}>{path => <span><Cover path={path} /></span>}</For>
      </div>
      <div class="md-cl-text">
        <button type="button" class="md-cl-name" title={props.collection.name} onClick={() => props.onOpen()}>{props.collection.name}</button>
        <p>
          <Show when={props.collection.is_hidden}><span class="md-cl-hidden"><Icon name="eyeOff" size={14} />{translate('col_hidden')}. </span></Show>
          {count() === 1 ? translate('cl_designs_one') : translate('cl_designs', { count: count() })}
          <Show when={props.collection.source_platform}>. {translate('cl_mirrors', { platform: platformLabel(props.collection.source_platform!, translate) })}</Show>
        </p>
      </div>
      <Icon name="chevronRight" class="md-cl-go" />
    </li>
  )
}

function NewCollection(props: { onClose: () => void; onCreate: (name: string) => Promise<boolean> }) {
  const { translate } = useI18n()
  const [name, setName] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const save = async () => {
    if (!name().trim() || busy()) return
    setBusy(true)
    if (await props.onCreate(name().trim())) props.onClose()
    else setBusy(false)
  }
  return (
    <Dialog title={translate('cl_new_title')} onClose={props.onClose}>
      <form onSubmit={event => { event.preventDefault(); save() }}>
        <label class="md-label" for="md-cl-new">{translate('cl_name')}</label>
        <input id="md-cl-new" class="md-input" data-first value={name()} onInput={event => setName(event.currentTarget.value)} />
        <div class="md-dialog-actions">
          <button type="button" class="md-btn" onClick={() => props.onClose()}>{translate('btn_cancel')}</button>
          <button type="submit" class="md-btn primary" disabled={!name().trim() || busy()}>{translate('cl_create')}</button>
        </div>
      </form>
    </Dialog>
  )
}
