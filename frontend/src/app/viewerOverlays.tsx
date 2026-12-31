import { Show } from 'solid-js'
import type { JSX, Setter } from 'solid-js'
import { Icon } from '../components/Icon'
import type { IconName } from '../components/Icon'
import type { StlViewerModalProps } from '../components/StlViewer'

export interface ViewerOverlaysDeps {
  props: StlViewerModalProps
  translate: (key: any, params?: any) => string
  isLoading: () => boolean
  failed: () => boolean
  settingsOpen: () => boolean
  setSettingsOpen: Setter<boolean>
  resetView: () => void
  downloadFile: () => void
  isGcode: () => boolean
  /** The comparison: which two fassungen, what is shown, where the wipe sits. */
  isComparing: () => boolean
  compareReady: () => boolean
  baseLabel: () => string
  compareLabel: () => string
  showBase: () => boolean
  setShowBase: (on: boolean) => void
  showCompare: () => boolean
  setShowCompare: (on: boolean) => void
  wipeAt: () => number | null
  setWipeAt: (at: number | null) => void
  /** The deviation colouring and how far along it is. */
  deviationState: () => 'off' | 'running' | 'on'
  deviationProgress: () => number
  deviationMax: () => number
  toggleDeviation: () => void
  /** Objects whose faces look inward, and the tool that turns them round. */
  invertedCount: () => number
  flipMeshAll: () => void
  flippedCount: () => number
  canSaveFixed: () => boolean
  addFixedToDesign: () => void
  flipSaving: () => boolean
  flipSaved: () => boolean
  measureActive: () => boolean
  setMeasure: (on: boolean) => void
  clearMeasure: () => void
  measureCount: () => number
  measureDist: () => number | null
  /** The floating distance label is a plain element reference, so it is handed over as a callback. */
  setMeasureLabelEl: (element: HTMLDivElement) => void
  openSplitIntro: () => void
  startPhoto: () => void
  takePhoto: () => void
  exitPhoto: () => void
  photoMode: () => 'off' | 'aim' | 'review'
  photoRegion: () => { x: number; y: number; w: number; h: number } | null
  setPhotoRegion: Setter<{ x: number; y: number; w: number; h: number } | null>
  photoDragDown: (event: PointerEvent) => void
  photoDragMove: (event: PointerEvent) => void
  photoDragUp: () => void
}

/**
 * Everything drawn over the canvas: the toolbar, the comparison, the measure
 * readout and the photo framing overlay.
 */
export function viewerOverlays(deps: ViewerOverlaysDeps) {
  const { props, translate, isLoading, failed, settingsOpen, setSettingsOpen, resetView, downloadFile, isGcode,
    isComparing, compareReady, baseLabel, compareLabel, showBase, setShowBase, showCompare, setShowCompare,
    wipeAt, setWipeAt, deviationState, deviationProgress, deviationMax, toggleDeviation,
    invertedCount, flipMeshAll, flippedCount, canSaveFixed, addFixedToDesign, flipSaving, flipSaved,
    measureActive, setMeasure, clearMeasure, measureCount, measureDist, setMeasureLabelEl, openSplitIntro,
    startPhoto, takePhoto, exitPhoto, photoMode, photoRegion, setPhotoRegion, photoDragDown, photoDragMove,
    photoDragUp } = deps
  const sideRow = (label: string, side: 'new' | 'old', on: boolean, toggle: (on: boolean) => void) => (
    <label class="md-check"><input type="checkbox" checked={on} onChange={event => toggle(event.currentTarget.checked)} /><i class={`md-viewer-side ${side}`} />{label}</label>
  )

  // Unavailable until the model is there. Every tool works on the loaded
  // geometry - measuring needs a surface to pick, splitting needs triangles to
  // walk - so offering them mid-load can only disappoint.
  const waiting = () => isLoading() || failed()
  const tool = (label: string, icon: IconName | JSX.Element, run: () => void, options: { on?: () => boolean; always?: boolean } = {}) => (
    <button onClick={run} disabled={!options.always && waiting()} title={!options.always && isLoading() ? translate('viewer_tools_wait') : label} aria-label={label}
      class={options.on?.() ? 'on' : ''} aria-pressed={options.on ? options.on() : undefined}>
      {typeof icon === 'string' ? <Icon name={icon as IconName} size={16} /> : icon}<span>{label}</span>
    </button>
  )

  return (
    <>
      <Show when={photoMode() === 'off'}>
        <div class="md-viewer-tools" role="toolbar" aria-label={translate('viewer_tools_title')}>
          {tool(translate('viewer_btn_reset'), 'refresh', resetView)}
          {/* Measuring and splitting need a surface: a g-code path has neither
              faces to pick nor objects to take apart. */}
          <Show when={!isComparing() && !isGcode()}>
            {tool(translate('viewer_tool_measure'), measureIcon(), () => setMeasure(!measureActive()), { on: measureActive })}
          </Show>
          <Show when={!isComparing()}>{tool(translate('viewer_tool_photo'), cameraIcon(), startPhoto)}</Show>
          <Show when={!isComparing() && !isGcode() && !props.embedded}>{tool(translate('viewer_tool_split'), 'cube', openSplitIntro)}</Show>
          <Show when={!props.embedded}>{tool(translate('viewer_btn_download'), 'download', downloadFile, { always: true })}</Show>
          {tool(translate('dsgn_bed_and_colors'), 'sliders', () => setSettingsOpen(open => !open), { on: settingsOpen, always: true })}
          <Show when={props.onExpand}>{tool(translate('dsgn_fullscreen'), 'external', () => props.onExpand!(), { always: true })}</Show>
        </div>
        <Show when={!props.embedded && !measureActive()}><div class="md-viewer-hint">{translate('dsgn_controls_hint')}</div></Show>
      </Show>

      {/* Comparing two fassungen: what each colour is, which to show, and the
          wipe that runs one into the other. */}
      <Show when={isComparing() && compareReady()}>
        <div class="md-pop md-viewer-compare">
          {sideRow(baseLabel() || translate('compare_side_new'), 'new', showBase(), setShowBase)}
          {sideRow(compareLabel() || translate('compare_side_old'), 'old', showCompare(), setShowCompare)}
          <div class="md-viewer-line">
            <button class={`md-btn small ${wipeAt() !== null ? 'on' : ''}`} aria-pressed={wipeAt() !== null} onClick={() => setWipeAt(wipeAt() === null ? 0.5 : null)}>{translate('compare_wipe')}</button>
            <input type="range" min="0" max="1" step="0.005" value={wipeAt() ?? 0.5} disabled={wipeAt() === null} aria-label={translate('compare_wipe')}
              onInput={event => setWipeAt(parseFloat(event.currentTarget.value))} />
          </div>
          {/* How far the newer model has moved from the older one, as a colour
              per vertex. Measured on demand: it is the one thing here that
              costs real time. */}
          <button class={`md-btn small ${deviationState() === 'on' ? 'on' : ''}`} onClick={toggleDeviation} disabled={deviationState() === 'running'}>
            {deviationState() === 'running' ? `${translate('compare_deviation_working')} ${Math.round(deviationProgress() * 100)} %` : translate('compare_deviation')}
          </button>
          <Show when={deviationState() === 'on'}>
            {/* The same scale the model is painted in, so the colours can be
                read back as millimetres. */}
            <div class="md-viewer-line md-muted"><span>0</span><i class="md-viewer-scale" /><span>{deviationMax().toFixed(2)} mm</span></div>
          </Show>
        </div>
      </Show>

      {/* Objects whose faces look inward. Top left, where nothing else sits
          while a model is being looked at, and only while there are any. */}
      <Show when={photoMode() === 'off' && (invertedCount() > 0 || flippedCount() > 0)}>
        <div class="md-pop md-viewer-warn">
          <b><Icon name={invertedCount() > 0 ? 'alert' : 'check'} size={16} />
            {invertedCount() > 0 ? translate('viewer_inverted_title').replace('{count}', String(invertedCount())) : translate('viewer_inverted_fixed')}</b>
          <Show when={invertedCount() > 0}><p>{translate('viewer_inverted_hint')}</p></Show>
          <div class="md-row">
            <Show when={invertedCount() > 0}><button class="md-btn small" onClick={flipMeshAll}>{translate('viewer_inverted_fix_all')}</button></Show>
            <Show when={flippedCount() > 0 && canSaveFixed()}>
              <button class="md-btn small" onClick={addFixedToDesign} disabled={flipSaving() || flipSaved()}>
                {flipSaved() ? translate('viewer_inverted_saved') : flipSaving() ? translate('viewer_split_adding') : translate('viewer_inverted_save')}
              </button>
            </Show>
          </div>
        </div>
      </Show>

      {/* Measure tool: floating distance label + status */}
      <Show when={measureDist() !== null}>
        <div ref={setMeasureLabelEl} class="md-viewer-distance" style={{ display: 'none' }}>{measureDist()!.toFixed(1)} mm</div>
      </Show>
      <Show when={measureActive()}>
        <div class="md-pop md-viewer-status" role="status">
          <span>{measureDist() !== null
            ? `${translate('viewer_measure_distance')}: ${measureDist()!.toFixed(1)} mm`
            : translate(measureCount() === 1 ? 'viewer_measure_hint2' : 'viewer_measure_hint1')}</span>
          <Show when={measureCount() > 0}><button class="md-btn small" onClick={clearMeasure}>{translate('viewer_measure_reset')}</button></Show>
          <button class="md-btn icon small quiet" onClick={() => setMeasure(false)} aria-label={translate('btn_close')}><Icon name="close" size={16} /></button>
        </div>
      </Show>

      {/* Photo tool - framing overlay: drag to draw an optional crop rectangle (camera is locked). */}
      <Show when={photoMode() === 'aim'}>
        <div class="md-viewer-aim" onPointerDown={photoDragDown} onPointerMove={photoDragMove} onPointerUp={photoDragUp}>
          <Show when={photoRegion()}>
            {region => <div style={{ left: `${region().x}px`, top: `${region().y}px`, width: `${region().w}px`, height: `${region().h}px` }} />}
          </Show>
        </div>
        <div class="md-pop md-viewer-status top">
          <span>{translate(photoRegion() ? 'dsgn_photo_region' : 'dsgn_photo_aim')}</span>
          <Show when={photoRegion()}><button class="md-btn small quiet" onClick={() => setPhotoRegion(null)}>{translate('viewer_photo_region_clear')}</button></Show>
          <button class="md-btn small" onClick={exitPhoto}>{translate('viewer_photo_cancel')}</button>
          <button class="md-btn small primary" onClick={takePhoto}>{translate('viewer_photo_take')}</button>
        </div>
      </Show>
    </>
  )
}

const measureIcon = () => (
  <svg class="md-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M3.5 16.5 16.5 3.5l4 4-13 13zM7 13l2 2M10 10l2.5 2.5M13 7l2 2" />
  </svg>
)
const cameraIcon = () => (
  <svg class="md-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M4 7.5h4l1.5-2.5h5L16 7.5h4V19H4zM15.5 13a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z" />
  </svg>
)
