import { For, Show, createSignal } from 'solid-js'
import { Icon } from '../Icon'
import { UserAvatar } from '../UserAvatar'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { Field, Fields, Notice, SaveButton, Section, ToggleRow } from '../../settings/ui'
import type { User } from '../../types'
import { SELECTABLE_DATE_FORMATS, dateFormat, formatDateExample, languageDatePattern, setDateFormat } from '../../utils/datetime'
import { errorKey } from '../../utils/errorMessage'
import { isFormDirty, resetDirty } from '../../utils/unsavedChanges'

/** Each language in its own words, so it is found by whoever needs it. */
const LANGUAGE_NAMES: Record<string, string> = { en: 'English', de: 'Deutsch' }

/**
 * Account settings tab - displays the user's avatar (with upload/delete),
 * username, email, language and date notation.
 */
export function TabAccount(props: { user: User; translate: any; showToast: (message: string, variant?: string) => void; onUserUpdate: (u: User) => void }) {
  const { lang, setLang, availableLangs, translateDesigns, setTranslateDesigns } = useI18n()
  const [form, setForm] = createSignal({
    name: props.user.name || '', email: props.user.email || '', language: lang(),
    translateDesigns: translateDesigns(),
    // From the module rather than props.user: it is the value actually in force,
    // and a cached user record from an older session may not carry the field yet.
    // An account that has never chosen one starts on whatever its language
    // renders today, so the dropdown opens on the notation actually in use.
    dateFormat: dateFormat() || languageDatePattern(lang()),
  })
  const [saving, setSaving] = createSignal(false)
  const [err, setErr] = createSignal('')
  const [avatarUploading, setAvatarUploading] = createSignal(false)
  // The avatar saves on its own, so it must not tie into the save button.
  // Selecting a file fires input/change events that bubble to the form's
  // markDirty handler; we snapshot the real dirty state before the picker opens
  // and restore it afterwards so the avatar action stays dirty-neutral.
  let dirtyBeforeAvatar = false

  const handleAvatarUpload = async (file: File) => {
    setAvatarUploading(true)
    try {
      const response = await api.uploadAvatar(props.user.id, file) as any
      const avatarUrl = response?.data?.avatar_url ?? response?.avatar_url
      if (avatarUrl) props.onUserUpdate({ ...props.user, avatar_url: avatarUrl + '?t=' + Date.now() })
    } catch (failure: any) {
      // A rejected upload (e.g. 422 "invalid image type") used to end as a silent
      // no-op: the spinner stopped and the old avatar stayed, with no explanation.
      props.showToast(props.translate(failure?.message || 'error.server'), 'error')
    }
    finally {
      setAvatarUploading(false)
      if (!dirtyBeforeAvatar) resetDirty()
    }
  }

  const handleAvatarDelete = async () => {
    try {
      await api.deleteAvatar(props.user.id)
      props.onUserUpdate({ ...props.user, avatar_url: null })
    } catch (failure: unknown) {
      props.showToast(props.translate(errorKey(failure)), 'error')
    }
  }

  const save = async () => {
    setSaving(true); setErr('')
    try {
      const email = form().email.trim()
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setErr(props.translate('error.invalid_email')); setSaving(false); return
      }
      // The language goes to the server too, so the account keeps it on the next
      // device instead of only in this browser's localStorage.
      await api.updateProfile(props.user.id, { name: form().name, email, language: form().language, date_format: form().dateFormat })
      setLang(form().language)
      setTranslateDesigns(form().translateDesigns)
      // Applied immediately, not on the next load: the examples in this very
      // dropdown would otherwise disagree with the dates on the page behind it.
      setDateFormat(form().dateFormat)
      props.onUserUpdate({ ...props.user, name: form().name, email: email || null, language: form().language, date_format: form().dateFormat })
      props.showToast(props.translate('toast_account_saved'))
      resetDirty()
    } catch (e: unknown) { setErr(props.translate(errorKey(e))) }
    finally { setSaving(false) }
  }

  const field = (key: 'name' | 'email' | 'language' | 'dateFormat') => (event: { currentTarget: { value: string } }) => {
    const value = event.currentTarget.value
    setForm(current => ({ ...current, [key]: value }))
  }

  return (
    <>
      <Section title={props.translate('set_profile')}>
        <div class="md-settings-avatar">
          <UserAvatar name={props.user.name || '?'} avatarUrl={props.user.avatar_url} size={64} fontSize={24} />
          <label class="md-btn small" classList={{ busy: avatarUploading() }} onClick={() => { dirtyBeforeAvatar = isFormDirty() }}>
            <Icon name="upload" size={16} />{props.translate(avatarUploading() ? 'btn_uploading' : 'set_avatar_upload')}
            <input type="file" class="md-sr" accept="image/jpeg,image/png,image/webp" disabled={avatarUploading()}
              onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) handleAvatarUpload(file) }} />
          </label>
          <Show when={props.user.avatar_url}>
            <button class="md-btn small quiet" title={props.translate('avatar_remove')} onClick={handleAvatarDelete}>{props.translate('btn_remove')}</button>
          </Show>
        </div>
        <Fields>
          <Field label={props.translate('field_username')} autocomplete="username" value={form().name} onInput={field('name')} />
          <Field label={props.translate('set_email')} type="email" autocomplete="email" value={form().email} onInput={field('email')} />
        </Fields>
      </Section>
      <Section title={props.translate('set_language_dates')} hint={props.translate('field_date_format_hint')}>
        <Fields>
          <Field label={props.translate('field_language')} control={id =>
            <select id={id} class="md-input" value={form().language} onChange={field('language')}>
              <For each={availableLangs}>{code => <option value={code}>{LANGUAGE_NAMES[code] ?? code.toUpperCase()}</option>}</For>
            </select>
          } />
          <Field label={props.translate('field_date_format')} control={id =>
            <select id={id} class="md-input" value={form().dateFormat} onChange={field('dateFormat')}>
              <For each={SELECTABLE_DATE_FORMATS}>{pattern =>
                // Every entry shows the same day written its own way, so the choice
                // is made by looking at a date rather than by decoding "MM/DD/YYYY".
                <option value={pattern}>{formatDateExample(pattern, form().language)}</option>
              }</For>
            </select>
          } />
        </Fields>
        <ToggleRow label={props.translate('field_translate_designs')} hint={props.translate('field_translate_designs_hint')}
          checked={form().translateDesigns} onChange={value => setForm(current => ({ ...current, translateDesigns: value }))} />
      </Section>
      <div class="md-settings-save">
        <Notice>{err()}</Notice>
        <SaveButton onClick={save} saving={saving()} label={props.translate('set_save_account')} />
      </div>
    </>
  )
}
