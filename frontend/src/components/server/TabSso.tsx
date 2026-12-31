import { Show, createSignal } from 'solid-js'
import { Icon } from '../Icon'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { Actions, Field, Fields, Loading, Notice, SaveButton, Section, ToggleRow } from '../../settings/ui'
import type { SsoSettings } from '../../types'
import { errorKey } from '../../utils/errorMessage'
import { markDirty, resetDirty } from '../../utils/unsavedChanges'

/** Stands for the stored secret, which never leaves the server. */
const KEEP_SECRET = '***'

/** Single sign-on: the provider, what a sign-in does to accounts, and whether passwords stay. */
export function TabSso(props: { showToast: (message: string, variant?: string) => void }) {
  const { translate } = useI18n()
  const [form, setForm] = createSignal<SsoSettings | null>(null)
  const [loadError, setLoadError] = createSignal('')
  // As with the mail password: the field stays empty, and its placeholder says
  // that something is stored.
  const [secret, setSecret] = createSignal('')
  const [secretStored, setSecretStored] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal('')
  const [testing, setTesting] = createSignal(false)
  const [testResult, setTestResult] = createSignal<{ ok: boolean; text: string } | null>(null)
  const [copied, setCopied] = createSignal(false)

  const show = (settings: SsoSettings) => {
    setForm(settings)
    setSecret('')
    setSecretStored(!!settings.client_secret)
  }
  const update = (change: Partial<SsoSettings>) => setForm(current => current && { ...current, ...change })

  api.adminGetSso().then(response => show(response.data)).catch((failure: unknown) => setLoadError(translate(errorKey(failure))))

  const payload = () => ({ ...form()!, client_secret: secret() || (secretStored() ? KEEP_SECRET : '') })

  const save = async () => {
    setSaving(true); setError('')
    try {
      show((await api.adminSaveSso(payload())).data)
      resetDirty()
      props.showToast(translate('toast_settings_saved'))
    } catch (failure: unknown) { setError(translate(errorKey(failure))) }
    finally { setSaving(false) }
  }

  /** Asks the provider on screen, saved or not. */
  const test = async () => {
    setTesting(true); setTestResult(null)
    try {
      const { ok, error: key, detail } = (await api.adminTestSso(payload())).data
      setTestResult({ ok, text: ok ? translate('set_sso_test_ok') : translate(key ?? 'error.server') + (detail ? ` (${detail})` : '') })
    } catch (failure: unknown) { setTestResult({ ok: false, text: translate(errorKey(failure)) }) }
    finally { setTesting(false) }
  }

  const copy = async () => {
    const address = form()!.redirect_url
    try {
      await navigator.clipboard.writeText(address)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { window.prompt(translate('share_link_copy'), address) }
  }

  const text = (key: 'name' | 'issuer' | 'client_id' | 'admin_group' | 'group_claim') => (event: { currentTarget: { value: string } }) =>
    update({ [key]: event.currentTarget.value })

  return (
    <Show when={!loadError()} fallback={<Notice>{loadError()}</Notice>}>
      <Show when={form()} fallback={<Loading />}>{settings => (
        <>
          <Section title={translate('set_sso_provider')} hint={translate('set_sso_provider_hint')}>
            <Show when={settings().from_environment}>
              <div class="md-sso-note"><Notice kind="info">{translate('set_sso_from_environment')}</Notice></div>
            </Show>
            <fieldset class="md-settings-group" disabled={settings().from_environment}>
              <ToggleRow label={translate('set_sso_enable')} checked={settings().enabled} disabled={settings().from_environment} onChange={enabled => update({ enabled })} />
              <Field label={translate('set_sso_issuer')} type="url" inputmode="url" autocomplete="off" placeholder="https://id.example.org" hint={translate('set_sso_issuer_hint')}
                value={settings().issuer} onInput={text('issuer')} />
              <Fields>
                <Field label={translate('set_sso_client_id')} autocomplete="off" value={settings().client_id} onInput={text('client_id')} />
                <Field label={translate('set_sso_client_secret')} type="password" autocomplete="new-password" placeholder={secretStored() ? translate('set_mail_password_kept') : ''}
                  value={secret()} onInput={event => setSecret(event.currentTarget.value)} />
              </Fields>
              <Show when={secretStored() && !settings().from_environment}>
                <button class="md-btn small quiet md-sso-forget" onClick={() => { setSecretStored(false); markDirty() }}>{translate('set_sso_secret_remove')}</button>
              </Show>
              <Field label={translate('set_sso_name')} autocomplete="off" hint={translate('set_sso_name_hint', { name: settings().name || 'SSO' })}
                value={settings().name} onInput={text('name')} />
            </fieldset>
            <Fields columns="minmax(0, 1fr) auto">
              <Field label={translate('set_sso_redirect')} code readOnly value={settings().redirect_url} onFocus={event => event.currentTarget.select()} />
              <button class="md-btn md-sso-copy" onClick={copy}><Icon name={copied() ? 'check' : 'link'} size={16} />{translate(copied() ? 'share_link_copied' : 'share_link_copy')}</button>
            </Fields>
            <p class="md-hint md-sso-note">{translate('set_sso_redirect_hint')}</p>
            <Actions><button class="md-btn" disabled={testing() || !settings().issuer.trim()} onClick={test}>{translate(testing() ? 'set_sso_testing' : 'set_sso_test')}</button></Actions>
            <div class="md-settings-result"><Notice kind={testResult()?.ok ? 'ok' : 'bad'}>{testResult()?.text}</Notice></div>
          </Section>
          <Section title={translate('set_sso_accounts')} hint={translate('set_sso_accounts_hint')}>
            <ToggleRow label={translate('set_sso_auto_create')} hint={translate('set_sso_auto_create_hint')} checked={settings().auto_create} onChange={auto_create => update({ auto_create })} />
            <ToggleRow label={translate('set_sso_link_by_email')} hint={translate('set_sso_link_by_email_hint')} checked={settings().link_by_email} onChange={link_by_email => update({ link_by_email })} />
            <Fields>
              <Field label={translate('set_sso_admin_group')} autocomplete="off" hint={translate('set_sso_admin_group_hint')} value={settings().admin_group} onInput={text('admin_group')} />
              <Field label={translate('set_sso_group_claim')} autocomplete="off" hint={translate('set_sso_group_claim_hint')} disabled={!settings().admin_group.trim()}
                value={settings().group_claim} onInput={text('group_claim')} />
            </Fields>
          </Section>
          <Section title={translate('set_sso_passwords')}>
            <ToggleRow label={translate('set_sso_password_login')} hint={translate('set_sso_password_login_hint')} checked={settings().password_login} onChange={password_login => update({ password_login })} />
          </Section>
          <div class="md-settings-save">
            <Notice>{error()}</Notice>
            <SaveButton onClick={save} saving={saving()} label={translate('btn_save')} />
          </div>
        </>
      )}</Show>
    </Show>
  )
}
