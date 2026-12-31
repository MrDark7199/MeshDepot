import { Show } from 'solid-js'
import type { Setter } from 'solid-js'
import { Icon } from '../components/Icon'
import { Menu } from '../design/Menu'
import type { MenuGroup } from '../design/Menu'
import { browserHandlesClick, gridHref } from '../utils/navlink'
import { makeTranslateError } from '../utils/authError'
import { isNarrow } from '../hooks/useNarrow'
import { useTheme } from '../ThemeContext'
import type { Design } from '../types'
import type { DesignPageProps } from '../components/DesignPage'

export interface DesignBreadcrumbDeps {
  props: DesignPageProps
  translate: (key: any, params?: any) => string
  design: () => Design | null
  enterEditMode: () => void
  openUploadVersion: () => void
  openShare: () => void
  openPrints: () => void
  /** The slicers, for the phone, where the page's main button is the download. */
  slicers: () => MenuGroup[]
  guardClose: (action: () => void) => void
  setConfirmDelete: Setter<boolean>
  startSyncStream: () => void
}

/** The way back from a design to wherever it was opened from. */
export function designBack(deps: DesignBreadcrumbDeps) {
  const { props, translate, guardClose } = deps
  return (
    // An anchor for the same reason as the logo: middle click opens the grid in a
    // new tab instead of doing nothing. A left click still runs props.onBack,
    // which walks history back to wherever this design was opened from - a
    // collection, say, which has no URL of its own.
    <a class="md-design-back" href={gridHref()} aria-label={translate('btn_back')}
      onClick={event => {
        if (browserHandlesClick(event)) return
        event.preventDefault()
        guardClose(props.onBack)
      }}>
      <Icon name="chevronLeft" size={16} /><span>{translate('btn_back')}</span>
    </a>
  )
}

/**
 * What can be done to a design. The layouts differ in how much of it stands in
 * the open; the rest is in the menu, so every one of them offers all of it.
 */
export function designActions(deps: DesignBreadcrumbDeps) {
  const { props, translate, design, enterEditMode, openUploadVersion, openShare, openPrints, slicers, setConfirmDelete, startSyncStream } = deps
  const { layout } = useTheme()
  const translateSyncBlock = makeTranslateError(translate)

  const syncing = () => props.syncStatus === 'queued' || props.syncStatus === 'syncing'
  const blocked = () => design()?.sync_blocked_reason || ''
  const canSync = () => !props.isReadOnly && !!design()?.source_url
  const syncOpen = () => layout() === 'refined' && !isNarrow()
  const editOpen = () => !isNarrow()

  const groups = (): MenuGroup[] => [
    { items: [
      ...(!props.isReadOnly && !editOpen() ? [{ label: translate('btn_edit'), icon: 'edit' as const, onSelect: enterEditMode }] : []),
      { label: translate('dsgn_prints'), icon: 'sliders' as const, onSelect: openPrints },
      ...(canSync() && !syncOpen() ? [{ label: syncing() ? translate('btn_syncing') : translate('dsgn_check_updates'), icon: 'refresh' as const,
        disabled: syncing() || !!blocked(), hint: blocked() ? translateSyncBlock(blocked()) : undefined, onSelect: startSyncStream }] : []),
      ...(!props.isReadOnly ? [{ label: translate('dsgn_upload_version'), icon: 'upload' as const, onSelect: openUploadVersion }] : []),
    ] },
    ...(isNarrow() ? slicers() : []),
    { items: props.isReadOnly ? [] : [{ label: translate('dsgn_delete_now'), icon: 'trash' as const, danger: true, onSelect: () => { setConfirmDelete(true) } }] },
  ]

  return (
    <div class="md-design-actions">
      <Show when={design()?.is_shared}><span class="md-tag" title={translate('share_readonly_hint')}>{translate('shared_with_you')}</span></Show>
      {/* Every action here operates on the design; with none loaded there is
          nothing to offer. */}
      <Show when={design()}>
        <Show when={canSync() && syncOpen()}>
          <button class="md-btn small" onClick={startSyncStream} disabled={syncing() || !!blocked()} title={blocked() ? translateSyncBlock(blocked()) : undefined}>
            <Show when={syncing()} fallback={<Icon name="refresh" size={16} />}><span class="md-spinner" /></Show>
            {syncing() ? translate('btn_syncing') : translate('dsgn_check_updates')}
          </button>
        </Show>
        <Show when={!props.isReadOnly}>
          <Show when={editOpen()}><button class="md-btn small" onClick={enterEditMode}><Show when={layout() !== 'ink'}><Icon name="edit" size={16} /></Show>{translate('btn_edit')}</button></Show>
          <Show when={layout() !== 'ink' || isNarrow()}>
            <button class="md-btn small share" onClick={openShare} aria-label={translate('tab_share')}><Icon name="share" size={16} /><span>{translate('tab_share')}</span></button>
          </Show>
        </Show>
        <Menu class="md-btn icon small more" label={translate('dsgn_more')} groups={groups}><Icon name="more" size={16} /></Menu>
      </Show>
    </div>
  )
}
