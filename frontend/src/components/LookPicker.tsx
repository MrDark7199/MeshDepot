import { For } from 'solid-js'
import { COLOR_CHOICES, LAYOUTS, useTheme } from '../ThemeContext'
import type { ColorMode } from '../ThemeContext'
import { useI18n } from '../i18n/index'
import './lookPicker.css'

/** Background, accent and a neutral block: the colour cards show themselves. */
const TOKYO = 'linear-gradient(120deg, #1b4a68, #1a1b26 45%, #443579)'
const SUNNY = 'linear-gradient(120deg, #5a1e37, #22141a 45%, #75330f)'
const COLOR_PREVIEW = {
  light: ['#ffffff', '#15803d', '#dfe2e0'],
  dark: ['#141414', '#5ccb87', '#3a3a3a'],
  tokyo: [TOKYO, '#7aa2f7', '#565f89'],
  sunny: [SUNNY, '#ff9d4d', '#8a5a45'],
}
/** Ink has a light and a dark of its own. */
export const INK_PREVIEW = { light: ['#f4eee1', '#c81e13', '#d3c8b0'], dark: ['#0b0b0d', '#ff4438', '#3a3a42'], tokyo: [TOKYO, '#f7768e', '#565f89'], sunny: [SUNNY, '#ff7a45', '#8a5a45'] }
/** How many blocks the miniature of a layout has after its first. */
const BLOCKS = { refined: 6, workspace: 4, gallery: 3, ink: 4 }

/** The four themes as miniatures. A click applies the theme at once. */
export function LayoutPicker() {
  const { layout, setLayout } = useTheme()
  const { translate } = useI18n()
  return (
    <div class="md-looks">
      <For each={LAYOUTS}>{name =>
        <button class="md-look" aria-pressed={layout() === name} onClick={() => setLayout(name)}>
          <span class={`md-look-pic ${name}`}><i class="w" /><For each={Array(BLOCKS[name]).fill(0)}>{() => <i />}</For>{name === 'workspace' && <i class="w" style={{ 'grid-area': '1 / 4 / 3 / 5' }} />}</span>
          <b>{translate(`look_${name}`)}</b>
          <span>{translate(`look_${name}_hint`)}</span>
        </button>
      }</For>
    </div>
  )
}

/** The colour sets, "like the device" included. A click applies them at once. */
export function ColorPicker() {
  const { theme, setTheme, layout } = useTheme()
  const { translate } = useI18n()
  const colorName = (choice: string) => translate(choice === 'tokyo' || choice === 'sunny' ? `look_${choice}` : `theme_${choice}`)
  const blocks = (choice: ColorMode) => (layout() === 'ink' ? INK_PREVIEW : COLOR_PREVIEW)[choice]
  const preview = (choice: typeof COLOR_CHOICES[number]) => choice === 'system'
    ? <span class="md-look-pic color system"><i style={{ background: blocks('light')[0] }} /><i style={{ background: blocks('dark')[0] }} /></span>
    : <span class="md-look-pic color" style={{ background: blocks(choice)[0] }}><For each={[1, 2, 2]}>{at => <i style={{ background: blocks(choice)[at] }} />}</For></span>

  return (
    <div class="md-looks colors">
      <For each={COLOR_CHOICES}>{choice =>
        <button class="md-look plain" aria-pressed={theme() === choice} onClick={() => setTheme(choice)}>{preview(choice)}<b>{colorName(choice)}</b></button>
      }</For>
    </div>
  )
}
