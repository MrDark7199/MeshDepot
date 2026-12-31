import { Show, createSignal } from 'solid-js'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { Loading, Notice, SaveButton, Section, ToggleRow } from '../../settings/ui'
import type { SignInSecurity, User } from '../../types'
import { errorKey } from '../../utils/errorMessage'
import { passkeysPossible } from '../../utils/passkeys'
import { resetDirty } from '../../utils/unsavedChanges'

/** Which second factors members may use, and whether they have to. */
export function TabSignInSecurity(props: { showToast: (message: string, variant?: string) => void; onUserUpdate: (user: User) => void }) {
  const { translate } = useI18n()
  const [form, setForm] = createSignal<SignInSecurity | null>(null)
  const [loadError, setLoadError] = createSignal('')
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal('')
  const update = (change: Partial<SignInSecurity>) => setForm(current => current && { ...current, ...change })

  api.adminGetSignInSecurity().then(response => setForm(response.data)).catch((failure: unknown) => setLoadError(translate(errorKey(failure))))

  const save = async () => {
    setSaving(true); setError('')
    try {
      setForm((await api.adminSaveSignInSecurity(form()!)).data)
      resetDirty()
      props.showToast(translate('toast_settings_saved'))
      // The demand counts for whoever makes it, from now on.
      api.me().then((response: any) => props.onUserUpdate(response.data)).catch(() => {})
    } catch (failure: unknown) { setError(translate(errorKey(failure))) }
    finally { setSaving(false) }
  }

  return (
    <Show when={!loadError()} fallback={<Notice>{loadError()}</Notice>}>
      <Show when={form()} fallback={<Loading />}>{settings => (
        <>
          <Section title={translate('factor_methods')} hint={translate('factor_methods_hint')}>
            <ToggleRow label={translate('factor_passkeys')} hint={translate(passkeysPossible() ? 'factor_passkeys_admin_hint' : 'factor_passkey_impossible')}
              checked={settings().passkeys} onChange={passkeys => update({ passkeys })} />
            <ToggleRow label={translate('factor_totp')} hint={translate('factor_totp_admin_hint')} checked={settings().totp} onChange={totp => update({ totp })} />
          </Section>
          <Section title={translate('factor_demand')}>
            <ToggleRow label={translate('factor_demand_label')} hint={translate('factor_demand_hint')} checked={settings().required}
              disabled={!settings().required && !settings().totp && !settings().passkeys} onChange={required => update({ required })} />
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
