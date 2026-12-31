import { For, Show, createEffect, createSignal, lazy, on, onCleanup } from 'solid-js'
import type { JSX } from 'solid-js'
import { Icon } from '../components/Icon'
import { SlicerButtons } from '../components/SlicerButtons'
import { SLICER_FORMATS, lowerExt } from '../constants/fileFormats'
import { platformLabel } from '../constants/platforms'
import { useI18n } from '../i18n/index'
import { useAuth } from '../services/AuthContext'
import { api } from '../services/api'
import type { Design, DesignFile, DesignFileEntry } from '../types'
import { formatDate } from '../utils/datetime'
import { displayAuthor, displayName } from '../utils/designText'
import { formatBytes } from '../utils/format'
import { leadingPrintMeta } from '../utils/printMeta'
import { BulkButtons } from './BulkBar'
import type { BulkProps } from './BulkBar'
import { Badges, Cover, SyncBar } from './DesignParts'
import { plural } from './filters'
import { printTime } from './format'

// Loaded when it is first opened: the 3D engine is far larger than the library.
const Viewer = lazy(() => import('../components/StlViewer').then(module => ({ default: module.StlViewerModal })))
const VIEWABLE = ['stl', 'obj', '3mf']
/** The arrow keys can run through a row faster than the server should be asked. */
const SETTLE_MS = 140

interface Details { design: Design; file?: DesignFile }

/** The panel beside the workspace grid: what is selected, and what to do with it. */
export function Inspector(props: BulkProps & { onDelete: () => void }) {
  const { translate } = useI18n()
  const selected = () => props.selection.selected()
  return (
    <aside class="md-lib-inspector" classList={{ filled: !!selected().length }} aria-label={translate('lib_inspector')}>
      <button class="md-btn icon small md-lib-inspector-close" aria-label={translate('lib_close')} onClick={props.selection.clear}><Icon name="close" size={16} /></button>
      <Show when={selected().length} fallback={
        <div class="md-lib-pick">
          <Icon name="cube" size={28} />
          <h2 class="md-h3">{translate('lib_pick_title')}</h2>
          <p>{translate('lib_pick_body')}</p>
          <p>{translate('lib_pick_keys')}</p>
        </div>
      }>
        <Show when={selected().length === 1} fallback={<Several {...props} />}>
          <One {...props} design={selected()[0]} />
        </Show>
      </Show>
    </aside>
  )
}

function Several(props: BulkProps & { onDelete: () => void }) {
  const { translate } = useI18n()
  const selected = () => props.selection.selected()
  const sum = (pick: (design: Design) => number | undefined) => selected().reduce((total, design) => total + (pick(design) ?? 0), 0)
  const facts = () => [
    plural(translate, 'lib_files', sum(design => design.file_count)),
    formatBytes(sum(design => design.size_bytes)),
    ...(sum(design => design.print_time_minutes) ? [translate('lib_to_print', { time: printTime(sum(design => design.print_time_minutes)) })] : []),
  ].join(', ')
  return (
    <>
      <div class="md-lib-four"><For each={selected().slice(0, 4)}>{design => <div><Cover path={design.cover_path} /></div>}</For></div>
      <h2 class="md-h2">{translate('lib_selected_title', { count: selected().length })}</h2>
      <p class="md-muted">{facts()}</p>
      <div class="md-lib-inspector-acts"><BulkButtons {...props} /></div>
      <button class="md-btn quiet md-lib-delete md-lib-last" disabled={!selected().some(design => !design.is_shared)} onClick={props.onDelete}>
        <Icon name="trash" size={16} />{plural(translate, 'lib_delete_n', selected().length)}
      </button>
    </>
  )
}

function One(props: BulkProps & { design: Design; onDelete: () => void }) {
  const { translate, lang, translateDesigns } = useI18n()
  const { user } = useAuth()
  const [details, setDetails] = createSignal<Details | null>(null)
  const [failed, setFailed] = createSignal(false)
  const [photo, setPhoto] = createSignal<string | null>(null)
  const [slice, setSlice] = createSignal<number | null>(null)
  const [viewing, setViewing] = createSignal<DesignFileEntry | null>(null)
  const id = () => props.design.id
  let latest = 0
  let timer: ReturnType<typeof setTimeout>

  const load = async () => {
    const run = ++latest
    const wanted = id()
    setFailed(false)
    try {
      const [design, files] = await Promise.all([api.getDesign(wanted), api.getFiles(wanted)])
      if (run === latest) setDetails({ design: design.data, file: files.data?.find(file => file.is_current) ?? files.data?.[0] })
    } catch { if (run === latest) setFailed(true) }
  }
  createEffect(on(id, () => {
    clearTimeout(timer); latest++
    setDetails(null); setFailed(false); setPhoto(null); setSlice(null); setViewing(null)
    timer = setTimeout(load, SETTLE_MS)
  }))
  // A finished check or an edit may have brought other files or photos.
  createEffect(on(() => [props.deps.sync.tick(), props.design], () => { if (details()?.design.id === id()) load() }, { defer: true }))
  onCleanup(() => { clearTimeout(timer); latest++ })

  const name = () => displayName(props.design, lang(), translateDesigns())
  const entries = () => details()?.file?.entries ?? []
  const images = () => details()?.design.images ?? []
  const shown = () => photo() ?? props.design.cover_path
  const sliceable = () => entries().filter(entry => SLICER_FORMATS.includes(lowerExt(entry.filename)))
  const viewable = () => entries().find(entry => VIEWABLE.includes(lowerExt(entry.filename)))
  const meta = () => leadingPrintMeta(entries())
  const own = () => props.design.source_platform === 'manual' && !props.design.is_shared
  const author = () => own() ? translate('lib_your_upload') : displayAuthor(props.design, user()?.name)
  const platform = () => !own() && props.design.source_platform ? platformLabel(props.design.source_platform, translate) : ''
  const facts = (): [string, JSX.Element][] => {
    const design = details()?.design ?? props.design
    const file = details()?.file
    const filament = [meta()?.filament_used_g ? `${Math.round(meta()!.filament_used_g!)} g` : '', meta()?.filament_type ?? ''].filter(Boolean).join(' ')
    const list: [string, JSX.Element | undefined | null][] = [
      [translate('lib_col_time'), printTime(design.print_time_minutes)],
      [translate('lib_filament'), filament],
      [translate('lib_layer_height'), meta()?.layer_height ? `${meta()!.layer_height} mm` : ''],
      [translate('lib_version'), file ? translate('lib_version_added', { version: file.version, date: formatDate(file.created_at, lang()) }) : props.design.current_version],
      [translate('lib_license'), design.license],
      [translate('field_rating'), design.rating ? translate('lib_rating_of', { count: design.rating }) : ''],
      [translate('lib_tags'), design.tags?.map(tag => tag.name).join(', ')],
      ...(details()?.design.custom_fields ?? []).filter(field => field.present && field.value).map((field): [string, string] => [field.name, fieldValue(field.field_type, field.value!)]),
    ]
    return list.filter((fact): fact is [string, JSX.Element] => !!fact[1])
  }
  const fieldValue = (type: string, value: string) => {
    if (type === 'boolean') return translate(value === '1' ? 'label_yes' : 'label_no')
    if (type !== 'multiselect') return value
    try { return (JSON.parse(value) as string[]).join(', ') } catch { return value }
  }

  return (
    <>
      <div class="md-lib-preview">
        <Cover path={shown()} />
        <div class="md-lib-badges"><Badges design={props.design} /></div>
        <SyncBar sync={{ status: props.deps.sync.statusMap()[id()], progress: props.deps.sync.progressMap()[id()], step: props.deps.sync.stepMap()[id()] }} />
      </div>
      <Show when={images().length > 1}>
        <div class="md-lib-thumbs">
          <For each={images()}>{(image, index) =>
            <button classList={{ on: shown() === image.path }} aria-label={translate('lib_photo', { count: index() + 1 })} aria-pressed={shown() === image.path}
              onClick={() => setPhoto(image.path)}><Cover path={image.path} /></button>
          }</For>
        </div>
      </Show>
      <h2 class="md-h2">{name()}</h2>
      <p class="md-muted md-lib-origin">
        {author() && platform() ? translate('lib_on_platform', { author: author() }) : author()}{' '}
        <Show when={platform()}>
          <Show when={props.design.source_url} fallback={platform()}>
            <a href={props.design.source_url} target="_blank" rel="noopener noreferrer">{platform()}</a>
          </Show>
        </Show>
      </p>
      <Show when={sliceable().length && details()?.file}>
        <SlicerButtons target={{
          designId: id(), fileVersionId: details()!.file!.id, entries: sliceable(),
          selectedId: slice() ?? sliceable()[0].id, onSelect: setSlice,
        }} />
      </Show>
      <div class="md-lib-pair">
        <Show when={viewable()}>
          {entry => <button class="md-btn" onClick={() => setViewing(entry())}><Icon name="cube" size={16} />{translate('lib_view_3d')}</button>}
        </Show>
        <button class="md-btn" onClick={() => props.deps.openDesign(props.design)}><Icon name="external" size={16} />{translate('lib_open_design')}</button>
      </div>
      <dl class="md-lib-facts"><For each={facts()}>{([label, value]) => <><dt>{label}</dt><dd>{value}</dd></>}</For></dl>

      <div class="md-lib-files-head">
        <h3 class="md-h3">{translate('stats_label_files')}</h3>
        <Show when={entries().length}>
          <span class="md-muted">{plural(translate, 'lib_files', entries().length)}, {formatBytes(details()?.file?.size_bytes ?? 0)}</span>
        </Show>
      </div>
      <Show when={!failed()} fallback={
        <div class="md-lib-details-failed" role="alert"><p>{translate('lib_details_failed')}</p><button class="md-btn small" onClick={load}>{translate('lib_retry')}</button></div>
      }>
        <Show when={details()} fallback={<div class="md-lib-files wait" aria-hidden="true"><i /><i /><i /></div>}>
          <ul class="md-lib-files">
            <For each={entries()} fallback={<li class="md-muted">{translate('lib_no_files')}</li>}>{entry =>
              <li>
                <Icon name={VIEWABLE.includes(lowerExt(entry.filename)) ? 'cube' : 'file'} size={16} />
                <span class="md-ellipsis" title={entry.relative_path ?? entry.filename}>{entry.filename}</span>
                <small>{formatBytes(entry.size_bytes)}</small>
                <a href={api.entryUrl(id(), details()!.file!.id, entry.id)} download={entry.filename}
                  title={translate('lib_download_file', { name: entry.filename })} aria-label={translate('lib_download_file', { name: entry.filename })}><Icon name="download" size={16} /></a>
              </li>
            }</For>
          </ul>
          <Show when={entries().length > 1}>
            <a class="md-btn small" href={api.downloadUrl(id(), details()!.file!.id)} download=""><Icon name="download" size={16} />{translate('lib_download_all')}</a>
          </Show>
        </Show>
      </Show>
      <div class="md-lib-inspector-acts"><BulkButtons {...props} /></div>
      <Show when={!props.design.is_shared}>
        <button class="md-btn quiet md-lib-delete md-lib-last" onClick={props.onDelete}><Icon name="trash" size={16} />{plural(translate, 'lib_delete_n', 1)}</button>
      </Show>
      <Show when={viewing()}>
        {entry => <Viewer url={api.entryUrl(id(), details()!.file!.id, entry().id)} filename={entry().filename} designName={entry().filename} onClose={() => setViewing(null)} />}
      </Show>
    </>
  )
}
