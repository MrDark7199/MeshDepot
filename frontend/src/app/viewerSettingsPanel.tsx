import { For, Show } from 'solid-js'
import { Icon } from '../components/Icon'
import { Switch } from '../design/controls'

export interface SettingsPanelDeps {
  translate: (key: any, params?: any) => string
  settingsOpen: () => boolean
  closeSettings: () => void
  platesUI: () => { name: string; thumbnail?: string; colorIdx: number[] }[]
  activePlate: () => number
  selectPlate: (index: number) => void
  colorGroups: () => { label: string; hex: string }[]
  setGroupColor: (index: number, hex: string) => void
  resetColors: () => void
  /** Two models in the scene, tinted to be told apart: their colours are taken. */
  isComparing: () => boolean
  isGcode: () => boolean
  /** The layer slider: how many there are and which one is on top. A count of
   *  0 or 1 hides the whole control. */
  gcodeLayerCount: () => number
  gcodeTopLayer: () => number
  setGcodeTopLayer: (layer: number) => void
  gcodeTopHeight: () => number
  bgColor: () => string
  applyBgColor: (hex: string) => void
  gridOn: () => boolean
  setGrid: (on: boolean) => void
  bedOn: () => boolean
  setBed: (on: boolean) => void
  bedW: () => number
  bedL: () => number
  applyBedSize: (which: 'w' | 'l', raw: number) => void
  bedColor: () => string
  applyBedColor: (raw: string) => void
  gcodeMode: () => 'lines' | 'solid'
  applyGcodeMode: (mode: 'lines' | 'solid') => void
  gcodeLineColor: () => 'heat' | 'custom'
  applyGcodeLineColor: (mode: 'heat' | 'custom') => void
  gcodeColor: () => string
  applyGcodeColor: (raw: string) => void
}

/**
 * The panel beside the model: plates, colours, build plate, background and the
 * layers of a g-code. A plain function, like splitPanel.
 */
export function settingsPanel(deps: SettingsPanelDeps) {
  const { translate, settingsOpen, closeSettings, platesUI, activePlate, selectPlate, colorGroups, setGroupColor,
    resetColors, isComparing, isGcode, gcodeLayerCount, gcodeTopLayer, setGcodeTopLayer, gcodeTopHeight,
    bgColor, applyBgColor, gridOn, setGrid, bedOn, setBed, bedW, bedL, applyBedSize, bedColor, applyBedColor,
    gcodeMode, applyGcodeMode, gcodeLineColor, applyGcodeLineColor, gcodeColor, applyGcodeColor } = deps

  const plateName = (index: number) => platesUI()[index].name || `${translate('viewer_plate')} ${index + 1}`
  // -1 stands for the whole print, which is where the slider rests.
  const sliderValue = () => gcodeTopLayer() < 0 ? gcodeLayerCount() - 1 : gcodeTopLayer()
  const sizeField = (which: 'w' | 'l', value: () => number, label: string) => (
    <label class="md-viewer-size">
      <span>{label}</span>
      <span class="md-unit"><input class="md-input" type="number" min="10" max="2000" value={value()} disabled={!bedOn()}
        onChange={event => applyBedSize(which, parseFloat(event.currentTarget.value))} /><i>mm</i></span>
    </label>
  )

  return (
    <Show when={settingsOpen()}>
      <aside class="md-viewer-panel" aria-label={translate('viewer_settings_title')}>
        <button class="md-btn icon small quiet md-viewer-panel-close" onClick={closeSettings} aria-label={translate('btn_close')}><Icon name="close" size={16} /></button>

        <Show when={platesUI().length > 1}>
          <section>
            <h3 class="md-h3">{translate('viewer_plates_title')}</h3>
            <div class="md-viewer-plates" classList={{ pictures: platesUI().some(plate => plate.thumbnail) }}>
              <For each={platesUI()}>{(plate, index) => (
                <button class={activePlate() === index() ? 'on' : ''} aria-pressed={activePlate() === index()} onClick={() => selectPlate(index())} title={plateName(index())}>
                  <Show when={plate.thumbnail}><img src={plate.thumbnail} alt="" /></Show>
                  <span class="md-ellipsis">{plateName(index())}</span>
                  <Show when={plate.colorIdx.length > 0}>
                    <span class="md-viewer-dots"><For each={plate.colorIdx}>{at => <i style={{ background: colorGroups()[at]?.hex }} />}</For></span>
                  </Show>
                </button>
              )}</For>
            </div>
          </section>
        </Show>

        {/* Filament groups for a multi-colour 3MF, a single colour otherwise. */}
        <Show when={colorGroups().length > 0 && !isComparing()}>
          <section>
            <div class="md-viewer-line">
              <h3 class="md-h3">{translate('dsgn_filament_colors')}</h3>
              <button class="md-viewer-link" onClick={resetColors}>{translate('viewer_colors_reset')}</button>
            </div>
            <div class="md-viewer-colors">
              <For each={colorGroups()}>{(group, index) => (
                <input type="color" value={group.hex} title={group.label} aria-label={group.label} onInput={event => setGroupColor(index(), event.currentTarget.value)} />
              )}</For>
            </div>
          </section>
        </Show>

        {/* Only a generated path can be drawn as lines or as a solid. */}
        <Show when={isGcode()}>
          <section>
            <h3 class="md-h3">{translate('viewer_gcode_display')}</h3>
            <div class="md-seg">
              <button class={gcodeMode() === 'lines' ? 'on' : ''} aria-pressed={gcodeMode() === 'lines'} onClick={() => applyGcodeMode('lines')}>{translate('viewer_gcode_lines')}</button>
              <button class={gcodeMode() === 'solid' ? 'on' : ''} aria-pressed={gcodeMode() === 'solid'} onClick={() => applyGcodeMode('solid')}>{translate('viewer_gcode_solid')}</button>
            </div>
            {/* Lines are coloured by height or in one colour, a solid only in one. */}
            <Show when={gcodeMode() === 'lines'}>
              <div class="md-viewer-line">
                <div class="md-seg">
                  <button class={gcodeLineColor() === 'heat' ? 'on' : ''} aria-pressed={gcodeLineColor() === 'heat'} onClick={() => applyGcodeLineColor('heat')}>{translate('viewer_gcode_heat')}</button>
                  <button class={gcodeLineColor() === 'custom' ? 'on' : ''} aria-pressed={gcodeLineColor() === 'custom'} onClick={() => applyGcodeLineColor('custom')}>{translate('viewer_gcode_custom')}</button>
                </div>
                <Show when={gcodeLineColor() === 'custom'}>
                  <input type="color" value={gcodeColor()} aria-label={translate('viewer_gcode_color')} onInput={event => applyGcodeColor(event.currentTarget.value)} />
                </Show>
              </div>
            </Show>
            <Show when={gcodeMode() === 'solid'}>
              <label class="md-viewer-line"><span>{translate('viewer_gcode_color')}</span>
                <input type="color" value={gcodeColor()} onInput={event => applyGcodeColor(event.currentTarget.value)} /></label>
            </Show>
          </section>
        </Show>

        <section>
          <h3 class="md-h3">{translate('viewer_bed_toggle')}</h3>
          <div class="md-viewer-line"><span>{translate('dsgn_show_bed')}</span><Switch checked={bedOn()} onChange={setBed} label={translate('dsgn_show_bed')} /></div>
          <div class="md-viewer-line"><span>{translate('dsgn_grid')}</span><Switch checked={gridOn()} onChange={setGrid} label={translate('dsgn_grid')} /></div>
          <div class="md-viewer-sizes">
            {sizeField('w', bedW, translate('dsgn_width'))}
            {sizeField('l', bedL, translate('dsgn_length'))}
          </div>
          <label class="md-viewer-line"><span>{translate('viewer_bed_color')}</span>
            <input type="color" value={bedColor()} onInput={event => applyBedColor(event.currentTarget.value)} /></label>
          <label class="md-viewer-line"><span>{translate('viewer_bg_title')}</span>
            <input type="color" value={bgColor()} onInput={event => applyBgColor(event.currentTarget.value)} /></label>
        </section>

        {/* Only when there is more than one layer to choose between. */}
        <Show when={isGcode() && gcodeLayerCount() > 1}>
          <section>
            <h3 class="md-h3">{translate('viewer_layers_title')}</h3>
            <input type="range" min="0" max={gcodeLayerCount() - 1} step="1" value={sliderValue()} title={translate('viewer_layer_hint')} aria-label={translate('viewer_layers_title')}
              onInput={event => setGcodeTopLayer(parseInt(event.currentTarget.value, 10))} />
            <div class="md-viewer-line md-muted">
              <span>{translate('dsgn_layer_of', { layer: sliderValue() + 1, count: gcodeLayerCount() })}</span>
              <span>{gcodeTopHeight().toFixed(2)} mm</span>
            </div>
          </section>
        </Show>
      </aside>
    </Show>
  )
}
