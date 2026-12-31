import { For, Show } from 'solid-js'
import { useI18n } from '../i18n/index'
import { platformLabel } from '../constants/platforms'
import { useAuth } from '../services/AuthContext'
import { Badges, Cover, Rating, SyncBar, designHref } from '../library/DesignParts'
import type { SyncState } from '../library/DesignParts'
import { canCheck } from '../library/bulk'
import { plural } from '../library/filters'
import { printTime } from '../library/format'
import type { Selection } from '../library/selection'
import type { Design } from '../types'
import { formatDate } from '../utils/datetime'
import { openDesignInNewWindow } from '../utils/designDisplay'
import { displayAuthor, displayName } from '../utils/designText'
import { browserHandlesClick } from '../utils/navlink'
import { Icon } from './Icon'

/**
 * One design in the list. The tick selects it in every theme; a click on the
 * rest opens it, or selects it where `picks` says that is what a click does.
 */
export function DesignRow(props: {
  design: Design
  onOpen: (design: Design) => void
  onSync?: (design: Design) => void
  sync: SyncState
  selection: Selection
  picks?: boolean
}) {
  const { translate, lang, translateDesigns } = useI18n()
  const { user } = useAuth()
  const name = () => displayName(props.design, lang(), translateDesigns())
  const on = () => props.selection.has(props.design.id)
  const platform = () => props.design.source_platform === 'manual' && !props.design.is_shared ? translate('lib_your_upload')
    : props.design.source_platform ? platformLabel(props.design.source_platform, translate) : ''
  const time = () => printTime(props.design.print_time_minutes)
  const files = () => props.design.file_count ? plural(translate, 'lib_files', props.design.file_count) : ''
  const own = () => props.design.source_platform === 'manual' && !props.design.is_shared
  // A change event does not say which keys were held.
  let shift = false
  const isControl = (event: Event) => !!(event.target as HTMLElement).closest('a, button, input, label')

  return (
    <div class="md-lib-row" classList={{ on: on(), pick: props.picks }} role="row" data-id={props.design.id} aria-selected={on()}
      tabindex={props.picks ? (props.selection.cursor() === props.design.id ? 0 : -1) : undefined}
      onClick={event => {
        if (isControl(event)) return
        if (props.picks) props.selection.click(event, props.design.id)
        else if (browserHandlesClick(event)) openDesignInNewWindow(props.design.id)
        else props.onOpen(props.design)
      }}
      onDblClick={event => { if (props.picks && !isControl(event)) props.onOpen(props.design) }}
      onMouseDown={event => { if (event.button === 1 || (props.picks && event.shiftKey)) event.preventDefault() }}
      onAuxClick={event => { if (event.button === 1 && !isControl(event)) { event.preventDefault(); openDesignInNewWindow(props.design.id) } }}>
      <label class="tick" role="cell">
        <input type="checkbox" checked={on()} aria-label={translate('lib_select', { name: name() })}
          onClick={event => { shift = event.shiftKey }}
          onChange={() => { if (shift) props.selection.extendTo(props.design.id); else props.selection.toggle(props.design.id) }} />
      </label>
      <div class="thumb" role="cell"><Cover path={props.design.cover_path} /></div>
      <div class="name" role="cell">
        <Show when={!props.picks} fallback={<b class="md-ellipsis" title={name()}>{name()}</b>}>
          <a class="md-ellipsis" href={designHref(props.design)} title={name()}
            onClick={event => { if (browserHandlesClick(event)) return; event.preventDefault(); props.onOpen(props.design) }}>{name()}</a>
        </Show>
        <span class="short md-ellipsis">{[time(), files()].filter(Boolean).join(', ') || platform()}</span>
        <span class="extra">
          <SyncBar sync={props.sync} inline />
          <Badges design={props.design} />
          <Rating value={props.design.rating} />
          <Show when={props.design.tags?.length}>
            <span class="tags md-ellipsis">
              <For each={props.design.tags!.slice(0, 3)}>{(tag, index) => <>{index() ? ', ' : ''}{tag.name}</>}</For>
              <Show when={props.design.tags!.length > 3}> +{props.design.tags!.length - 3}</Show>
            </span>
          </Show>
        </span>
      </div>
      <div class="author md-ellipsis" role="cell">{own() ? '' : displayAuthor(props.design, user()?.name)}</div>
      <div class="platform md-ellipsis" role="cell">{platform()}</div>
      <div class="time" role="cell">{time()}</div>
      <div class="files" role="cell">{files()}</div>
      <div class="date" role="cell">{formatDate(props.design.updated_at, lang())}</div>
      <div class="act" role="cell">
        <Show when={props.onSync && canCheck(props.design) && !props.sync.status}>
          <button class="md-btn quiet icon small" title={translate('lib_check_update')} aria-label={translate('lib_check_update')}
            onClick={() => props.onSync!(props.design)}><Icon name="refresh" size={16} /></button>
        </Show>
      </div>
      <Icon name="chevronRight" size={18} class="go" />
    </div>
  )
}
