import { Show } from 'solid-js'
import type { StlViewerModalProps } from '../components/StlViewer'
import { Icon } from '../components/Icon'
import { ViewerFiles } from './ViewerFiles'

export interface ViewerHeaderDeps {
  props: StlViewerModalProps
  translate: (key: any, params?: any) => string
  formatLabel: () => string
}

/** The viewer's title bar. A plain function, so it stays in the viewer's own owner. */
export function viewerHeader(deps: ViewerHeaderDeps) {
  const { props, translate, formatLabel } = deps
  return (
    <header class="md-viewer-top">
      <button class="md-viewer-back" onClick={props.onClose} title={translate('btn_back')}>
        <Icon name="chevronLeft" size={16} /><span class="md-ellipsis">{props.title || props.designName}</span>
      </button>
      {/* The other files of the version, so the next one is a click away instead
          of a way back to the list and in again. */}
      <Show when={props.files?.length} fallback={
        <span class="md-viewer-file md-ellipsis">
          {props.title && props.title !== props.designName ? props.designName : ''}
          <Show when={formatLabel()}><span class="md-tag">{formatLabel()}</span></Show>
        </span>
      }>
        <ViewerFiles files={props.files!} translate={translate} />
      </Show>
      {props.headerAction?.()}
      <button class="md-btn icon small quiet" onClick={props.onClose} aria-label={translate('btn_close')}><Icon name="close" /></button>
    </header>
  )
}
