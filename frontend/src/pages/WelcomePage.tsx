import { onMount } from 'solid-js'
import { useTheme } from '../ThemeContext'
import { useI18n } from '../i18n/index'
import { Logo } from '../components/Logo'
import { ColorPicker, LayoutPicker } from '../components/LookPicker'
import '../public/public.css'

/**
 * The step between the first sign-in and the library: how should it look? Shown
 * once per browser, because that is where the choice is kept, and preset to the
 * default, so that one click is enough. A pick applies at once and is its own
 * preview.
 */
export default function WelcomePage(props: { onDone: () => void }) {
  const { layout, setLayout } = useTheme()
  const { translate } = useI18n()
  let heading: HTMLHeadingElement | undefined
  onMount(() => heading?.focus())
  return (
    <main class="md-login md-welcome">
      <div class="md-login-card">
        <div class="md-login-brand"><Logo size={layout() === 'ink' ? 52 : 30} /></div>
        <div class="md-login-body">
          <h1 ref={heading} class="md-h1" tabindex="-1">{translate('welcome_title')}</h1>
          <p class="md-login-hint">{translate('welcome_hint')}</p>
          <section aria-label={translate('look_theme')}><LayoutPicker /></section>
          <h2 class="md-h2">{translate('look_colors')}</h2>
          <section aria-label={translate('look_colors')}><ColorPicker /></section>
          {/* Stored even when nothing was clicked: the default was the choice then. */}
          <button class="md-btn primary md-welcome-go" onClick={() => { setLayout(layout()); props.onDone() }}>{translate('welcome_go')}</button>
        </div>
      </div>
    </main>
  )
}
