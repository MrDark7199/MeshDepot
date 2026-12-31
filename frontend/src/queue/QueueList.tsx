import { For, Show, createEffect, createMemo, createResource, createSignal } from 'solid-js'
import type { JSX } from 'solid-js'
import { Icon } from '../components/Icon'
import type { IconName } from '../components/Icon'
import { SHARED_FILE, SHARED_LINK, platformLabel } from '../constants/platforms'
import type { DownloadQueueStore } from '../hooks/useDownloadQueue'
import { isNarrow } from '../hooks/useNarrow'
import { useI18n } from '../i18n/index'
import { api } from '../services/api'
import { useTheme } from '../ThemeContext'
import type { DesignID, QueueItem } from '../types'
import { isAuthErrorMessage, makeTranslateError } from '../utils/authError'
import { formatDateTime, parseServerDate } from '../utils/datetime'
import { queueLabel } from '../utils/queueStatus'
import { shortUrl } from './AddDesigns'

/** The times the queue sends along with each row. */
type QueueEntry = QueueItem & { created_at?: string | null; started_at?: string | null; done_at?: string | null }

/** How many of a kind are listed at first. A library sync queues hundreds. */
const SHOWN_AT_FIRST = 10

// A design's cover, asked for once and kept while the app is open.
const coverCache = new Map<DesignID, Promise<string>>()
const coverOf = (id: DesignID) => {
  let cover = coverCache.get(id)
  if (!cover) {
    cover = api.getDesign(id).then(response => response.data?.cover_path ? api.coverUrl(response.data.cover_path) : '')
      .catch(() => { coverCache.delete(id); return '' })
    coverCache.set(id, cover)
  }
  return cover
}

const hostOf = (url?: string) => { try { return new URL(url ?? '').host } catch { return '' } }

export interface QueueListProps {
  downloads: DownloadQueueStore
  onOpenSettings: (tab?: string) => void
  onOpenDesign: (id: DesignID) => void
}

/**
 * Everything the queue holds: what is running, what waits, what failed and what
 * finished within the last minute - the server lists it no longer than that.
 */
export function QueueList(props: QueueListProps) {
  const { translate, lang } = useI18n()
  const { layout } = useTheme()
  const translateError = makeTranslateError(translate)
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({})
  const [chosenId, setChosenId] = createSignal<number | null>(null)

  const entries = () => props.downloads.queue as QueueEntry[]
  const running = createMemo(() => entries().filter(entry => entry.status === 'running'))
  // The server sends the newest first; what waits longest is next.
  const waiting = createMemo(() => entries().filter(entry => entry.status === 'pending').reverse())
  const failed = createMemo(() => entries().filter(entry => entry.status === 'failed'))
  const finished = createMemo(() => entries().filter(entry => entry.status === 'done'))
  const open = () => running().length + waiting().length + failed().length

  // Workspace keeps the details of one entry beside the list. Until one is
  // picked it is the one that needs attention.
  const inspects = () => layout() === 'workspace' && !isNarrow()
  const chosen = () => entries().find(entry => entry.id === chosenId()) ?? failed()[0] ?? running()[0] ?? waiting()[0] ?? finished()[0]

  const platformOf = (entry: QueueEntry) => {
    if (entry.platform === SHARED_LINK) return hostOf(entry.source_url)
    if (entry.platform === SHARED_FILE) return translate('q_file')
    return entry.platform ? platformLabel(entry.platform, translate) : ''
  }
  const titleOf = (entry: QueueEntry) => {
    if (entry.design_name) return entry.design_name
    // Its address says nothing but a long token.
    if (entry.platform === SHARED_LINK) return translate('q_shared_design')
    const url = shortUrl(entry.source_url)
    // The platform is named right below where the list has its own line for it.
    return (layout() === 'workspace' || layout() === 'gallery' || isNarrow() ? url.replace(/^[^/]+\//, '') : url) || '-'
  }
  const timeOf = (value?: string | null) => {
    const date = parseServerDate(value)
    if (!date) return '-'
    return date.toDateString() === new Date().toDateString()
      ? date.toLocaleTimeString(lang() === 'de' ? 'de-DE' : 'en-GB', { hour: '2-digit', minute: '2-digit' })
      : formatDateTime(value, lang())
  }

  const statusText = (entry: QueueEntry) => {
    if (entry.status === 'running') {
      const step = entry.current_step
      if (!step) return translate(entry.kind === 'update' ? 'queue_status_updating' : 'download_status_downloading')
      const label = translate(`download_step_${step}`)
      return entry.step_current != null && entry.step_total ? translate('q_step_of', { step: label.replace(/…$/, ''), current: entry.step_current, total: entry.step_total }) : label
    }
    if (entry.status === 'pending') {
      if (entry.queue_blocked || entry.queue_paused) return queueLabel(entry, translate)
      const text = translate(entry.kind === 'update' ? 'q_waiting_update' : 'q_waiting')
      return entry.retry_count > 0 && entry.max_retries
        ? `${text}, ${translate('q_attempt', { attempt: entry.retry_count + 1, limit: entry.max_retries })}` : text
    }
    if (entry.status === 'done' && entry.platform === SHARED_FILE) return translate('q_finished_file', { time: timeOf(entry.done_at) })
    if (entry.status === 'done') return translate(entry.kind === 'update' ? 'q_finished_update' : 'q_finished_import', { platform: platformOf(entry), time: timeOf(entry.done_at) })
    return reasonOf(entry)
  }
  const reasonOf = (entry: QueueEntry) => translateError(entry.error_msg) || translate('q_failed_unknown')
  const needsLogin = (entry: QueueEntry) => entry.status === 'failed' && isAuthErrorMessage(entry.error_msg)

  const actions = (entry: QueueEntry) => (
    <div class="md-q-actions">
      <Show when={entry.status === 'pending' || entry.status === 'running'}>
        <button type="button" class="md-btn small md-q-cancel" onClick={() => props.downloads.cancel(entry.id)}>{translate('download_cancel')}</button>
      </Show>
      <Show when={entry.status === 'failed'}>
        <Show when={needsLogin(entry)}>
          <button type="button" class="md-btn small" onClick={() => props.onOpenSettings('platforms')}>{translate('q_update_login')}</button>
        </Show>
        <button type="button" class="md-btn small" onClick={() => props.downloads.retry(entry.id)}>{translate('download_retry')}</button>
        <button type="button" class="md-btn small quiet md-q-remove" aria-label={translate('q_remove')} title={translate('q_remove')}
          onClick={() => props.downloads.dismiss(entry.id)}><Icon name="close" /><span>{translate('q_remove')}</span></button>
      </Show>
      <Show when={entry.status === 'done' && entry.design_id}>
        {id => <button type="button" class="md-btn small" onClick={() => props.onOpenDesign(id())}>{translate('q_open')}</button>}
      </Show>
    </div>
  )

  const title = (entry: QueueEntry): JSX.Element => (
    <Show when={!inspects()} fallback={
      <button type="button" class="md-q-title md-ellipsis" aria-pressed={chosen()?.id === entry.id} onClick={() => setChosenId(entry.id)}>{titleOf(entry)}</button>
    }>
      {/* An update concerns a design already in the library, so it leads there;
          an import has only its address so far. */}
      <Show when={entry.design_id} fallback={
        <Show when={entry.source_url} fallback={<span class="md-q-title md-ellipsis">{titleOf(entry)}</span>}>
          <a class="md-q-title md-ellipsis" href={entry.source_url} target="_blank" rel="noopener noreferrer" title={entry.source_url}>{titleOf(entry)}</a>
        </Show>
      }>
        {id => <button type="button" class="md-q-title md-ellipsis" onClick={() => props.onOpenDesign(id())}>{titleOf(entry)}</button>}
      </Show>
    </Show>
  )

  const row = (entry: QueueEntry) => (
    <li class={`md-q-item ${entry.status}`} classList={{ on: inspects() && chosen()?.id === entry.id }}
      onClick={event => { if (inspects() && !(event.target as HTMLElement).closest('button, a')) setChosenId(entry.id) }}>
      <Thumb entry={entry} />
      <div class="md-q-name">{title(entry)}<p class="md-q-platform">{platformOf(entry)}</p></div>
      <span class="md-q-type">{translate(entry.kind === 'update' ? 'q_kind_update' : 'q_kind_import')}</span>
      <div class="md-q-status">
        <Show when={entry.status === 'running'}>
          <div class="md-q-progress">
            <div class="md-bar" role="progressbar" aria-label={titleOf(entry)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={entry.progress ?? 0}><i style={{ width: `${entry.progress ?? 0}%` }} /></div>
            <span>{entry.progress ?? 0} %</span>
          </div>
        </Show>
        <p class="md-q-text">
          <Show when={entry.status === 'running' || entry.status === 'pending'}><span class="md-q-inline-platform">{platformOf(entry)}. </span></Show>
          <Show when={entry.status === 'failed'}>
            <Show when={entry.retry_count > 0} fallback={<b class="md-q-failed">{translate('q_failed')}</b>}>
              <span class="md-q-inline-platform">{translate('q_failed_after', { count: entry.retry_count + 1 })} </span><b class="md-q-failed">{translate('q_failed')}</b>
            </Show>
          </Show>
          <span class="md-q-reason">{statusText(entry)}</span>
        </p>
      </div>
      {actions(entry)}
    </li>
  )

  const group = (key: string, list: () => QueueEntry[]) => (
    <>
      <For each={expanded()[key] ? list() : list().slice(0, SHOWN_AT_FIRST)}>{row}</For>
      <Show when={!expanded()[key] && list().length > SHOWN_AT_FIRST}>
        <li class="md-q-more">
          <button type="button" class="md-btn quiet small" onClick={() => setExpanded(current => ({ ...current, [key]: true }))}>
            {translate('q_show_all', { count: list().length - SHOWN_AT_FIRST })}
          </button>
        </li>
      </Show>
    </>
  )

  return (
    <>
      <section class="md-q-list">
        <header class="md-q-head">
          <h2 class="md-h2">{translate(layout() === 'ink' || layout() === 'workspace' ? 'q_in_progress' : 'q_title')}</h2>
          <Show when={open()}><span class="md-muted">{open()}</span></Show>
          <span class="md-spacer" />
          <Show when={failed().length}>
            <button type="button" class="md-btn small" onClick={() => props.downloads.retryAll(failed())}>
              <Icon name="refresh" size={16} />{translate('q_retry_failed')}
            </button>
          </Show>
        </header>
        <Show when={open()} fallback={
          <div class="md-q-none"><p>{translate('q_nothing')}</p><p class="md-muted">{translate('q_nothing_hint')}</p></div>
        }>
          <div class="md-q-columns" aria-hidden="true"><span /><span>{translate('q_design')}</span><span>{translate('q_type')}</span><span>{translate('q_status')}</span></div>
          <ul class="md-q-items">
            {group('running', running)}
            {group('waiting', waiting)}
            {group('failed', failed)}
          </ul>
        </Show>
        <Show when={finished().length}>
          <h2 class="md-h2 md-q-finished">{translate('q_finished')}</h2>
          <ul class="md-q-items">{group('finished', finished)}</ul>
        </Show>
      </section>
      <Show when={inspects() && chosen()}>
        {entry => (
          <aside class="md-q-inspector" aria-label={translate('q_details')}>
            <h2 class="md-h2">{titleOf(entry())}</h2>
            <Show when={entry().source_url}>
              <a class="md-q-source md-ellipsis" href={entry().source_url} target="_blank" rel="noopener noreferrer">{shortUrl(entry().source_url)}</a>
            </Show>
            <Show when={entry().status === 'failed'}>
              <div class="md-q-why"><b>{translate('q_failed')}</b><p>{reasonOf(entry())}</p></div>
              <Show when={needsLogin(entry())}>
                <button type="button" class="md-btn primary" onClick={() => props.onOpenSettings('platforms')}>{translate('q_update_login')}</button>
              </Show>
              <div class="md-q-pair">
                <button type="button" class="md-btn" onClick={() => props.downloads.retry(entry().id)}><Icon name="refresh" />{translate('download_retry')}</button>
                <button type="button" class="md-btn" onClick={() => props.downloads.dismiss(entry().id)}><Icon name="close" />{translate('q_remove')}</button>
              </div>
            </Show>
            <Show when={entry().status === 'running' || entry().status === 'pending'}>
              <button type="button" class="md-btn" onClick={() => props.downloads.cancel(entry().id)}><Icon name="close" />{translate('download_cancel')}</button>
            </Show>
            <Show when={entry().design_id}>
              {id => <button type="button" class="md-btn" onClick={() => props.onOpenDesign(id())}><Icon name="external" />{translate('q_open_design')}</button>}
            </Show>
            <dl>
              <dt>{translate('q_type')}</dt><dd>{translate(entry().kind === 'update' ? 'q_kind_update' : 'q_kind_import')}</dd>
              <dt>{translate('q_platform')}</dt><dd>{platformOf(entry()) || '-'}</dd>
              <Show when={entry().status !== 'failed'}><dt>{translate('q_status')}</dt><dd>{statusText(entry())}</dd></Show>
              <Show when={entry().created_at}><dt>{translate('q_added')}</dt><dd>{timeOf(entry().created_at)}</dd></Show>
              <Show when={entry().max_retries && entry().status !== 'pending'}>
                <dt>{translate('q_tries')}</dt><dd>{translate('q_tries_of', { count: Math.min(entry().retry_count + 1, entry().max_retries!), limit: entry().max_retries! })}</dd>
              </Show>
              <Show when={entry().started_at}><dt>{translate('q_last_try')}</dt><dd>{timeOf(entry().started_at)}</dd></Show>
            </dl>
          </aside>
        )}
      </Show>
    </>
  )
}

const STATUS_ICONS: Record<QueueItem['status'], IconName> = { running: 'download', pending: 'clock', failed: 'alert', done: 'check' }

/** The design's cover once there is one, until then what the entry is doing. */
function Thumb(props: { entry: QueueEntry }) {
  const [cover] = createResource(() => props.entry.status !== 'failed' && props.entry.design_id, coverOf)
  const [broken, setBroken] = createSignal(false)
  createEffect(() => { cover(); setBroken(false) })
  return (
    <span class="md-q-thumb">
      <Show when={cover() && !broken()} fallback={<Icon name={STATUS_ICONS[props.entry.status]} size={20} />}>
        <img src={cover()} alt="" onError={() => setBroken(true)} />
      </Show>
    </span>
  )
}
