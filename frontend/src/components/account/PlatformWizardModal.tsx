import { For, Show, createSignal } from 'solid-js'
import { PLATFORM_INFO } from './platformInfo'
import { PLATFORM_LABELS } from '../../constants/platforms'
import { api } from '../../services/api'
import { Dialog, Field, Notice, SwitchRow } from '../../settings/ui'
import { errorKey } from '../../utils/errorMessage'

/**
 * Multi-step setup wizard for a platform account (generic, config-driven).
 * Step 1: credentials → validated against the platform (real login attempt).
 * Step 2: sync settings (master auto-sync + collections), then save.
 * On save the backend auto-starts a sync when a sync flag was newly enabled.
 */
export function PlatformWizardModal(props: {
  platform: string
  account: () => any | null
  userId: string
  syncHour: () => number
  /** Server-wide library-sync switch; false replaces the schedule hint. */
  syncEnabled: () => boolean
  onClose: () => void
  onSaved: () => void
  showToast: (m: string, v?: string) => void
  translate: (k: string, vars?: Record<string, string | number>) => string
}) {
  const t = props.translate
  const info = {
    supportsAutoLogin: PLATFORM_INFO[props.platform]?.supportsAutoLogin ?? false,
    requiresTotpSeed:  PLATFORM_INFO[props.platform]?.requiresTotpSeed  ?? false,
    requiresUsername:  PLATFORM_INFO[props.platform]?.requiresUsername  ?? false,
    hasToken:          PLATFORM_INFO[props.platform]?.hasToken          ?? true,
    hint:             t(`platform_hint_${props.platform}`),
    tokenLabel:       t(`platform_token_label_${props.platform}`),
    tokenPlaceholder: t(`platform_token_ph_${props.platform}`),
  }
  const acc = props.account()
  const title = PLATFORM_LABELS[props.platform] ?? props.platform

  const [step, setStep] = createSignal(1)
  // Token + username come back decrypted from the API, so pre-fill them when
  // editing a saved account. This lets the eye toggle reveal the stored token
  // (an empty field had nothing to show). Password/TOTP stay secret (booleans).
  const [token, setToken] = createSignal(acc?.token || '')
  const [username, setUsername] = createSignal(acc?.username || '')
  const [password, setPassword] = createSignal('')
  const [totpSeed, setTotpSeed] = createSignal('')
  const [showPw, setShowPw] = createSignal(false)
  const [showToken, setShowToken] = createSignal(false)
  const [validating, setValidating] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [err, setErr] = createSignal('')
  const [syncCollections, setSyncCollections] = createSignal<boolean>(acc?.sync_collections ?? true)
  const [autoSync, setAutoSync] = createSignal<boolean>(acc?.auto_library_sync ?? true)

  // Masked password ('***') tells the backend to keep the stored one.
  const pwToSend = () => {
    const pw = password()
    if (pw && pw !== '***') return pw
    return acc?.has_password ? '***' : ''
  }

  const validate = async () => {
    setErr('')
    const userOk = !!username().trim() || !!acc?.username
    const pwOk   = !!(password() && password() !== '***') || !!acc?.has_password
    const tokOk  = !!token().trim() || !!acc?.token
    if (info.supportsAutoLogin && (!userOk || !pwOk)) { setErr(t('platform_err_credentials')); return }
    if (!info.supportsAutoLogin && info.hasToken && !tokOk) { setErr(t('platform_err_token_required')); return }
    if (info.requiresUsername && !userOk) { setErr(t('platform_err_username_required')); return }
    setValidating(true)
    try {
      const res: any = await api.validatePlatformAccount(props.userId, {
        platform:    props.platform,
        username:    username().trim() || acc?.username || '',
        password:    pwToSend(),
        token:       token().trim() || '',
        totp_secret: totpSeed().trim() || '',
      })
      if (res.data?.ok) setStep(2)
      else {
        // The backend names which half was wrong (token vs. username).
        const reason: Record<string, string> = {
          'error.platform_credentials_unreadable':  t('error.platform_credentials_unreadable'),
          'error.platform_invalid_token':           t('platform_err_token_invalid'),
          'error.platform_invalid_username':        t('platform_err_username_invalid'),
          'error.myminifactory_invalid_api_key':    t('platform_err_api_key_invalid'),
          'error.printables_invalid_credentials':   t('error.printables_invalid_credentials'),
          'error.printables_totp_required':         t('error.printables_totp_required'),
          'error.printables_invalid_totp':          t('error.printables_invalid_totp'),
          'error.printables_login_unavailable':     t('error.printables_login_unavailable'),
          'error.makerworld_invalid_credentials':   t('platform_err_makerworld_credentials'),
          'error.makerworld_invalid_totp':          t('platform_err_makerworld_totp'),
          'error.makerworld_totp_required':         t('platform_err_makerworld_totp_required'),
          'error.makerworld_2fa_unsupported':       t('platform_err_makerworld_2fa_unsupported'),
          'error.makerworld_login_unavailable':     t('platform_err_makerworld_unavailable'),
          'error.makerworld_login_blocked':         t('platform_err_makerworld_blocked'),
          'error.makerworld_rate_limited':          t('platform_err_makerworld_rate_limited'),
        }
        setErr(reason[res.data?.error] || t('platform_wizard_invalid'))
      }
    } catch (failure: unknown) { setErr(t(errorKey(failure, 'platform_wizard_invalid'))) }
    finally { setValidating(false) }
  }

  const save = async () => {
    setSaving(true); setErr('')
    try {
      const res: any = await api.savePlatformAccount(props.userId, {
        platform:          props.platform,
        token:             info.hasToken ? (token().trim() || null) : null,
        username:          username().trim() || null,
        password:          pwToSend() || '***',
        totp_secret:       totpSeed().trim() || null,
        sync_collections:  syncCollections(),
        auto_library_sync: autoSync(),
      })
      props.showToast(res.data?.auto_synced ? t('platform_wizard_saved_synced') : t('toast_platform_saved'))
      props.onSaved()
      props.onClose()
    } catch (failure: unknown) { setErr(t(errorKey(failure))) }
    finally { setSaving(false) }
  }

  const savedOr = (stored: unknown, otherwise: string) => stored ? t('platform_token_saved_placeholder') : otherwise

  return (
    <Dialog title={t(acc ? 'platform_wizard_title_edit' : 'platform_wizard_title_new', { name: title })} onClose={props.onClose}>
      <ol class="md-steps">
        <For each={['platform_wizard_step_creds', 'platform_wizard_step_sync']}>{(label, index) =>
          <li classList={{ on: step() === index() + 1, done: step() > index() + 1 }} aria-current={step() === index() + 1 ? 'step' : undefined}><i>{index() + 1}</i>{t(label)}</li>
        }</For>
      </ol>
      <Notice>{err()}</Notice>

      {/* - Step 1: credentials - */}
      <Show when={step() === 1}>
        <form onSubmit={event => { event.preventDefault(); if (!validating()) validate() }}>
          <Show when={info.supportsAutoLogin}>
            <Field label={t('set_email')} type="email" autocomplete="off" value={username()} onInput={event => setUsername(event.currentTarget.value)}
              placeholder={acc?.username || 'name@example.com'} />
            <Field label={t('section_password')} autocomplete="new-password" secret={[showPw, setShowPw]} value={password()} onInput={event => setPassword(event.currentTarget.value)}
              placeholder={savedOr(acc?.has_password, '••••••••')} />
          </Show>
          <Show when={info.requiresTotpSeed}>
            <Field code label={t(`platform_totp_seed_label_${props.platform}`)} type="password" autocomplete="off" value={totpSeed()} onInput={event => setTotpSeed(event.currentTarget.value)}
              placeholder={savedOr(acc?.has_totp_secret, 'XXXX XXXX XXXX …')} />
          </Show>
          <Show when={info.hasToken}>
            <Field code label={info.tokenLabel} autocomplete="off" secret={[showToken, setShowToken]} value={token()} onInput={event => setToken(event.currentTarget.value)}
              placeholder={savedOr(acc?.token, info.tokenPlaceholder)} />
          </Show>
          <Show when={info.requiresUsername}>
            <Field label={t(`platform_username_label_${props.platform}`)} autocomplete="off" value={username()} onInput={event => setUsername(event.currentTarget.value)}
              placeholder={acc?.username || t(`platform_username_ph_${props.platform}`)} />
          </Show>
          <p class="md-hint">{info.hint} {t('platform_password_encrypted_hint')}</p>
          <div class="md-dialog-actions">
            <button type="button" class="md-btn" onClick={props.onClose}>{t('btn_cancel')}</button>
            <button type="submit" class="md-btn primary" disabled={validating()}>{t(validating() ? 'platform_wizard_validating' : 'platform_wizard_next')}</button>
          </div>
        </form>
      </Show>

      {/* - Step 2: sync settings - */}
      <Show when={step() === 2}>
        <SwitchRow label={t('platform_auto_sync_label')} hint={t('platform_auto_sync_hint')} checked={autoSync()} onChange={setAutoSync} />
        <SwitchRow label={t('platform_sync_collections_label')} checked={syncCollections()} onChange={setSyncCollections} />
        <p class="md-hint">
          {props.syncEnabled()
            ? t('platform_sync_hint', { hour: String(props.syncHour()).padStart(2, '0') })
            : t('platform_sync_server_disabled')}
        </p>
        <div class="md-dialog-actions">
          <button class="md-btn" onClick={() => setStep(1)}>{t('platform_wizard_back')}</button>
          <button class="md-btn primary" disabled={saving()} onClick={save}>{t(saving() ? 'btn_saving' : 'platform_wizard_finish')}</button>
        </div>
      </Show>
    </Dialog>
  )
}
