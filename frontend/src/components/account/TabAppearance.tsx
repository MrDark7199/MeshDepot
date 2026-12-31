import { For, Show, createSignal } from 'solid-js'
import { useTheme } from '../../ThemeContext'
import { api } from '../../services/api'
import { Actions, AppliesAtOnce, SaveButton, Section } from '../../settings/ui'
import type { User } from '../../types'
import { ColorPicker, INK_PREVIEW, LayoutPicker } from '../LookPicker'
import { applyCustomCss } from '../../utils/customCss'
import { errorKey } from '../../utils/errorMessage'
import { resetDirty } from '../../utils/unsavedChanges'
import './appearance.css'

const ACCENTS = ['#15803d', '#2563eb', '#7c3aed', '#be185d', '#b45309', '#0f766e']
/** The accent a theme brings along. Its token is overwritten while another is chosen. */
const OWN_ACCENT = { light: '#15803d', dark: '#15803d', tokyo: '#7aa2f7', sunny: '#ff9d4d' }
/**
 * Appearance: the theme (how the app is built), its colours and an accent. Those
 * apply on click and belong to this browser. The stylesheet belongs to the
 * account and is stored with it, so it has a button.
 */
export function TabAppearance(props: { user: User; translate: any; showToast: (message: string, variant?: string) => void; onUserUpdate: (u: User) => void }) {
  const { color, layout, accent, setAccent } = useTheme()
  const [customCss, setCustomCss] = createSignal(props.user.custom_css || '')
  const [saving, setSaving] = createSignal(false)

  const save = async () => {
    const css = customCss()
    setSaving(true)
    try {
      await api.updateProfile(props.user.id, { custom_css: css })
      // Applied straight away as well as stored: waiting for the next load to
      // show what was just saved is the behaviour this replaces.
      applyCustomCss(css)
      props.onUserUpdate({ ...props.user, custom_css: css })
      props.showToast(props.translate('toast_appearance_saved'))
      resetDirty()
    } catch (failure: unknown) {
      props.showToast(props.translate(errorKey(failure)), 'error')
    } finally { setSaving(false) }
  }

  const ownAccent = () => layout() === 'ink' ? INK_PREVIEW[color()][1] : OWN_ACCENT[color()]
  const accents = () => ACCENTS.filter(shown => shown !== ownAccent())

  return (
    <>
      <Section title={props.translate('look_theme')} hint={props.translate('look_theme_hint')}>
        <LayoutPicker />
      </Section>
      <Section title={props.translate('look_colors')} hint={props.translate('look_colors_hint')}>
        <ColorPicker />
        <h3 class="md-label md-accent-title">{props.translate('look_accent')}</h3>
        {/* An accent is applied at once and leaves nothing unsaved behind. */}
        <AppliesAtOnce>
          <div class="md-accents">
            <button class="md-accent" style={{ background: ownAccent() }} aria-label={props.translate('look_accent_default')} title={props.translate('look_accent_default')}
              aria-pressed={!accent()} onClick={() => setAccent('')} />
            <For each={accents()}>{shown =>
              <button class="md-accent" style={{ background: shown }} aria-label={shown} aria-pressed={accent() === shown} onClick={() => setAccent(shown)} />
            }</For>
            <span class="md-btn small md-accent-custom" classList={{ on: !!accent() && !accents().includes(accent()) }}>
              <Show when={accent() && !accents().includes(accent())}><i style={{ background: accent() }} /></Show>
              {props.translate('look_accent_custom')}
              <input type="color" aria-label={props.translate('look_accent_custom')} value={accent() || ownAccent()} onInput={event => setAccent(event.currentTarget.value)} />
            </span>
          </div>
        </AppliesAtOnce>
      </Section>
      <Section title={props.translate('field_custom_css')} hint={props.translate('custom_css_hint')}>
        <textarea class="md-input code" aria-label={props.translate('field_custom_css')} spellcheck={false} value={customCss()} onInput={event => setCustomCss(event.currentTarget.value)} rows={5} placeholder=":root { --accent: #ff0000; }" />
        <Actions><SaveButton onClick={save} saving={saving()} label={props.translate('btn_save_appearance')} /></Actions>
      </Section>
    </>
  )
}
