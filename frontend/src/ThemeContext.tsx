import { createContext, createEffect, createSignal, onCleanup, useContext } from 'solid-js'
import type { JSX } from 'solid-js'

/**
 * How the app is built: where things are and what a click does. The stylesheet
 * reads it from data-layout, and components that behave differently ask
 * {@link ThemeCtx.layout}.
 */
export type Layout = 'refined' | 'workspace' | 'gallery' | 'ink'
/** How it is coloured. Works with every layout. */
export type ColorMode = 'light' | 'dark' | 'tokyo' | 'sunny'

export const LAYOUTS: Layout[] = ['refined', 'workspace', 'gallery', 'ink']
/** 'system' follows the device and resolves to light or dark. */
export const COLOR_CHOICES = ['system', 'light', 'dark', 'tokyo', 'sunny'] as const
export type ColorChoice = typeof COLOR_CHOICES[number]

// The colour keeps the key the dark/light setting always had, so nobody's
// choice is lost by the update.
const COLOR_KEY = 'meshdepot_theme'
const LAYOUT_KEY = 'meshdepot_layout'
const ACCENT_KEY = 'meshdepot_accent'
const HEX = /^#[0-9a-f]{6}$/i

/** Translucent panels over a coloured page, which the stylesheet reads from data-glass. */
const isGlass = (color: ColorMode) => color === 'tokyo' || color === 'sunny'

const channels = (hex: string) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16))

/** Mixes a colour towards white (positive) or black (negative). */
function shade(hex: string, amount: number) {
  const target = amount > 0 ? 255 : 0
  return `rgb(${channels(hex).map(value => Math.round(value + (target - value) * Math.abs(amount))).join(',')})`
}

/** Relative luminance as WCAG defines it: decides between dark and light text. */
function luminance(hex: string) {
  const [r, g, b] = channels(hex).map(value => {
    const part = value / 255
    return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Overrides the theme's own accent, or hands it back when nothing is chosen. */
function applyAccent(accent: string, color: ColorMode) {
  const style = document.documentElement.style
  const names = ['--accent', '--accent-light', '--accent-hover', '--on-accent', '--selected']
  if (!HEX.test(accent)) { names.forEach(name => style.removeProperty(name)); return }
  // Accent-coloured text has to stay readable: darker on white, lighter on dark.
  const text = color === 'light' ? shade(accent, -0.2) : shade(accent, 0.45)
  style.setProperty('--accent', accent)
  style.setProperty('--accent-light', text)
  style.setProperty('--accent-hover', shade(accent, luminance(accent) > 0.18 ? 0.14 : -0.14))
  style.setProperty('--on-accent', luminance(accent) > 0.18 ? '#14110c' : '#fff')
  style.setProperty('--selected', `color-mix(in srgb, ${accent} 24%, transparent)`)
}

interface ThemeCtx {
  /** The colour as chosen, 'system' included. */
  theme: () => ColorChoice
  setTheme: (choice: ColorChoice) => void
  /** The colour in effect. */
  color: () => ColorMode
  layout: () => Layout
  setLayout: (layout: Layout) => void
  /** '' while the theme's own accent is in use. */
  accent: () => string
  setAccent: (hex: string) => void
  /** Light or dark, for code that only knows those two (the 3D viewer). */
  resolvedTheme: () => 'light' | 'dark'
}

const ThemeContext = createContext<ThemeCtx>({} as ThemeCtx)

const stored = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
  const value = localStorage.getItem(key) as T | null
  return value && allowed.includes(value) ? value : fallback
}

/** Whether a theme was ever picked in this browser. Until then it is the default. */
export const isLayoutChosen = () => LAYOUTS.includes(localStorage.getItem(LAYOUT_KEY) as Layout)

export function ThemeProvider(props: { children: JSX.Element }) {
  const [theme, setThemeState] = createSignal<ColorChoice>(stored(COLOR_KEY, COLOR_CHOICES, 'system'))
  const [layout, setLayoutState] = createSignal<Layout>(stored(LAYOUT_KEY, LAYOUTS, 'refined'))
  const [accent, setAccentState] = createSignal(localStorage.getItem(ACCENT_KEY) || '')

  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)')
  const [systemDark, setSystemDark] = createSignal(darkQuery.matches)
  const onSystemChange = (event: MediaQueryListEvent) => setSystemDark(event.matches)
  darkQuery.addEventListener('change', onSystemChange)
  onCleanup(() => darkQuery.removeEventListener('change', onSystemChange))

  const color = (): ColorMode => {
    const choice = theme()
    return choice === 'system' ? (systemDark() ? 'dark' : 'light') : choice
  }
  const resolvedTheme = () => (color() === 'light' ? 'light' : 'dark')

  createEffect(() => {
    const root = document.documentElement
    root.dataset.color = color()
    root.dataset.layout = layout()
    root.toggleAttribute('data-glass', isGlass(color()))
    // Kept for stylesheets written against the two original themes.
    root.dataset.theme = resolvedTheme()
    applyAccent(accent(), color())
  })

  const setTheme = (choice: ColorChoice) => { localStorage.setItem(COLOR_KEY, choice); setThemeState(choice) }
  const setLayout = (next: Layout) => { localStorage.setItem(LAYOUT_KEY, next); setLayoutState(next) }
  const setAccent = (hex: string) => {
    if (HEX.test(hex)) localStorage.setItem(ACCENT_KEY, hex)
    else localStorage.removeItem(ACCENT_KEY)
    setAccentState(HEX.test(hex) ? hex : '')
  }

  return (
    <ThemeContext.Provider value={{ theme, setTheme, color, layout, setLayout, accent, setAccent, resolvedTheme }}>
      {props.children}
    </ThemeContext.Provider>
  )
}

export const useTheme = () => useContext(ThemeContext)
