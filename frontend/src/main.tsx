import '@fontsource/anton/latin.css'
import '@fontsource/anton/latin-ext.css'
import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './themes/tokens.css'
import './themes/base.css'
import './shell/shell.css'
import { render } from 'solid-js/web'
import App from './App'
import { AuthProvider } from './services/AuthContext'
import { ThemeProvider } from './ThemeContext'
import { I18nProvider } from './i18n/index'

render(
  () => (
    <ThemeProvider>
      <I18nProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </I18nProvider>
    </ThemeProvider>
  ),
  document.getElementById('root')!
)
