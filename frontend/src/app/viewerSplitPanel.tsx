import { For, Show, createEffect } from 'solid-js'
import type { Setter } from 'solid-js'
import type { StlViewerModalProps } from '../components/StlViewer'
import { Icon } from '../components/Icon'

export interface SplitPanelDeps {
  props: StlViewerModalProps
  translate: (key: any, params?: any) => string
  /** builtPlates is reassigned when a model loads, so it is read through a function. */
  builtPlates: () => unknown[]
  platesUI: () => { name: string; thumbnail?: string; colorIdx: number[] }[]
  splitPhase: () => 'idle' | 'intro' | 'busy' | 'done'
  splitProgress: () => number
  splitNames: () => string[]
  splitChosen: () => boolean[]
  splitAdded: () => boolean[]
  splitFlash: () => number | null
  splitHidden: () => boolean[]
  toggleSplitVisible: (index: number) => void
  splitPlate: () => number | 'all'
  /** Which separated parts are inside out, and the repair for them. */
  splitInverted: () => boolean[]
  repairSplitParts: () => void
  /** Offered only when the file says what belongs together - a 3MF with several
   *  objects. Off, the parts are found by connectivity as before. */
  canSplitByObjects: () => boolean
  splitByObjects: () => boolean
  setSplitByObjects: (on: boolean) => void
  setSplitPlate: Setter<number | 'all'>
  splitSaving: () => boolean
  splitError: () => boolean
  splitAddError: () => string
  splitPos: () => { x: number; y: number } | null
  chosenIndices: () => number[]
  pendingIndices: () => number[]
  toggleSplitChoice: (index: number) => void
  setAllSplitChoices: (on: boolean) => void
  flashSplitPart: (index: number) => void
  runSplit: () => void
  closeSplit: () => void
  downloadSplit: () => void
  addSplitToDesign: () => void
  startSplitDrag: (event: PointerEvent) => void
}

/**
 * The split tool's panel, across all of its steps. A plain function rather than
 * a component, so it keeps running in the viewer's own reactive owner.
 */
export function splitPanel(deps: SplitPanelDeps) {
  const { props, translate, builtPlates, platesUI, splitPhase, splitProgress, splitNames, splitChosen,
    splitAdded, splitFlash, splitHidden, toggleSplitVisible, splitPlate, setSplitPlate,
    canSplitByObjects, splitByObjects, setSplitByObjects, splitInverted, repairSplitParts, splitSaving, splitError, splitAddError, splitPos,
    chosenIndices, pendingIndices, toggleSplitChoice, setAllSplitChoices, flashSplitPart, runSplit,
    closeSplit, downloadSplit, addSplitToDesign, startSplitDrag } = deps

  // The model can point at a row, so that row has to be in view when it does.
  const rowElements: HTMLLIElement[] = []
  createEffect(() => {
    const index = splitFlash()
    if (index !== null) rowElements[index]?.scrollIntoView({ block: 'nearest' })
  })

  return (
    // One panel across all steps: explanation, progress, result. Placed centrally
    // until the result arrives, then parked at the right edge and draggable by its
    // header so it need not cover the model.
    <Show when={splitPhase() !== 'idle'}>
      <div class="md-pop md-viewer-split" classList={{ placed: !!splitPos() }} role="dialog" aria-label={translate('viewer_split_title')}
        style={splitPos() ? { left: `${splitPos()!.x}px`, top: `${splitPos()!.y}px` } : undefined}>
        <div class="md-viewer-split-head" classList={{ drag: splitPhase() === 'done' }}
          onPointerDown={event => { if (splitPhase() === 'done' && !(event.target as Element).closest('button')) startSplitDrag(event) }}>
          <h2 class="md-h2">{translate('viewer_split_title')}</h2>
          <button class="md-btn icon small quiet" onClick={closeSplit} aria-label={translate('viewer_split_close')}><Icon name="close" /></button>
        </div>

        {/* - Step 1: what this does, and what to run it on ------- */}
        <Show when={splitPhase() === 'intro'}>
          <p>{translate('viewer_split_explain')}</p>
          <Show when={builtPlates().length > 1}>
            <label><span class="md-label">{translate('viewer_split_plate_label')}</span>
              <select class="md-input" value={String(splitPlate())} onChange={event => setSplitPlate(event.currentTarget.value === 'all' ? 'all' : Number(event.currentTarget.value))}>
                <option value="all">{translate('viewer_split_plate_all')}</option>
                <For each={platesUI()}>{(plate, index) => (
                  <option value={String(index())}>{plate.name || translate('viewer_split_plate_n', { n: String(index() + 1) })}</option>
                )}</For>
              </select>
            </label>
          </Show>
          <Show when={canSplitByObjects()}>
            <label class="md-check"><input type="checkbox" checked={splitByObjects()} onChange={event => setSplitByObjects(event.currentTarget.checked)} />
              <span class="md-hint">{translate('viewer_split_by_objects')}</span></label>
          </Show>
          <div class="md-viewer-actions">
            <span class="md-spacer" />
            <button class="md-btn" onClick={closeSplit}>{translate('viewer_split_cancel')}</button>
            <button class="md-btn primary" onClick={runSplit}>{translate('viewer_split_start')}</button>
          </div>
        </Show>

        {/* - Step 2: separating --------------------- */}
        <Show when={splitPhase() === 'busy'}>
          <p>{translate('viewer_split_working')}</p>
          <div class="md-viewer-line"><div class="md-bar"><i style={{ width: `${Math.round(splitProgress() * 100)}%` }} /></div><span>{Math.round(splitProgress() * 100)} %</span></div>
        </Show>

        {/* - Step 3: the parts --------------------- */}
        <Show when={splitPhase() === 'done'}>
          <Show when={!splitError() && splitNames().length > 1} fallback={<p>{translate(splitError() ? 'viewer_split_failed' : 'viewer_split_single')}</p>}>
            <div class="md-viewer-line">
              <span>{translate('viewer_split_found', { count: String(splitNames().length) })}</span>
              <span class="md-row">
                <button class="md-viewer-link" onClick={() => setAllSplitChoices(true)}>{translate('viewer_split_select_all')}</button>
                <button class="md-viewer-link" onClick={() => setAllSplitChoices(false)}>{translate('viewer_split_select_none')}</button>
              </span>
            </div>

            {/* Inside-out parts, before the download rather than after:
                what is written out is exactly what is listed here. */}
            <Show when={splitInverted().some(Boolean)}>
              <div class="md-viewer-warn inline">
                <b><Icon name="alert" size={16} />{translate('viewer_split_inverted_title').replace('{count}', String(splitInverted().filter(Boolean).length))}</b>
                <p>{translate('viewer_split_inverted_hint')}</p>
                <button class="md-btn small" onClick={repairSplitParts}>{translate('viewer_split_inverted_repair')}</button>
              </div>
            </Show>

            {/* The magnifier points the part out in the model, the name is a plain
                selection toggle. Two separate targets, so neither click has to
                guess which of the two the user meant. */}
            <ul class="md-viewer-parts">
              <For each={splitNames()}>{(name, index) => (
                <li ref={element => (rowElements[index()] = element)} classList={{ flash: splitFlash() === index(), off: splitHidden()[index()] }}>
                  <label class="md-check" title={translate('viewer_split_box_hint')}>
                    <input type="checkbox" checked={splitChosen()[index()]} onChange={() => toggleSplitChoice(index())} /><span class="md-ellipsis">{name}</span>
                  </label>
                  <Show when={splitInverted()[index()]}><span class="warn" title={translate('viewer_split_inverted_row')}><Icon name="alert" size={16} /></span></Show>
                  <Show when={splitAdded()[index()]}><span class="ok" title={translate('viewer_split_added')}><Icon name="check" size={16} /></span></Show>
                  <button onClick={() => flashSplitPart(index())} title={translate('viewer_split_row_hint')} aria-label={translate('viewer_split_row_hint')}><Icon name="search" size={16} /></button>
                  <button onClick={() => toggleSplitVisible(index())} title={translate(splitHidden()[index()] ? 'viewer_split_show_part' : 'viewer_split_hide_part')}
                    aria-label={translate(splitHidden()[index()] ? 'viewer_split_show_part' : 'viewer_split_hide_part')}><Icon name={splitHidden()[index()] ? 'eyeOff' : 'eye'} size={16} /></button>
                </li>
              )}</For>
            </ul>

            <div class="md-viewer-actions">
              <Show when={props.onSaveFiles}>
                {/* Offers only what is not in the design yet, so a second click
                    cannot resend a part the version already has by that name. */}
                <button class="md-btn" onClick={addSplitToDesign} disabled={splitSaving() || pendingIndices().length === 0}>
                  {splitSaving() ? translate('viewer_split_adding')
                    : pendingIndices().length === 0 && chosenIndices().length > 0 ? translate('viewer_split_added')
                    : translate('viewer_split_add')}
                </button>
              </Show>
              <button class="md-btn primary" onClick={downloadSplit} disabled={chosenIndices().length === 0}>
                <Icon name="download" size={16} />{translate(chosenIndices().length === 1 ? 'viewer_split_download_one' : 'viewer_split_download')}
              </button>
            </div>
            <Show when={splitAddError()}><p class="bad" role="alert">{translate('viewer_split_add_failed')} ({splitAddError()})</p></Show>
          </Show>
        </Show>
      </div>
    </Show>
  )
}
