import { For, Show, createSignal, onMount } from 'solid-js'
import { Icon } from '../Icon'
import { UserAvatar } from '../UserAvatar'
import { useI18n } from '../../i18n/index'
import { api } from '../../services/api'
import { useAuth } from '../../services/AuthContext'
import { formatBytes } from '../../settings/format'
import { Actions, Cell, ConfirmDialog, Facts, Field, Fields, Loading, Notice, Row, RowMenu, SaveButton, Section, Status, Table, ToggleRow } from '../../settings/ui'
import { formatDate } from '../../utils/datetime'
import { errorKey } from '../../utils/errorMessage'
import { guardClose, resetDirty } from '../../utils/unsavedChanges'

type Toast = (message: string, variant?: string) => void

/** Brings a form below the list into view and puts the cursor in it. */
const showForm = () => {
  const form = document.getElementById('user-form')
  form?.scrollIntoView({ block: 'nearest' })
  form?.querySelector('input')?.focus({ preventScroll: true })
}

function CreateUser(props: { onDone: () => void; showToast: Toast }) {
  const { translate } = useI18n()
  const [form, setForm] = createSignal({ name: '', email: '', password: '', admin: false, must_change_password: false })
  const [visible, setVisible] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal('')
  const update = (change: Partial<ReturnType<typeof form>>) => setForm(current => ({ ...current, ...change }))
  onMount(showForm)

  const save = async () => {
    if (!form().name.trim()) { setError(translate('validation_username_required')); return }
    if (!form().password.trim()) { setError(translate('validation_password_required')); return }
    setError(''); setSaving(true)
    try {
      await api.adminCreateUser({ name: form().name, email: form().email, password: form().password, admin: form().admin ? 1 : 0, must_change_password: form().must_change_password ? 1 : 0 })
      props.showToast(translate('toast_user_created')); resetDirty(); props.onDone()
    } catch (failure: unknown) { setError(translate(errorKey(failure))) }
    finally { setSaving(false) }
  }

  return (
    <Section id="user-form" title={translate('set_user_new')}>
      <Notice>{error()}</Notice>
      <Fields>
        <Field label={translate('field_username')} autocomplete="off" value={form().name} onInput={event => update({ name: event.currentTarget.value })} />
        <Field label={translate('set_email_optional')} type="email" autocomplete="off" value={form().email} onInput={event => update({ email: event.currentTarget.value })} />
        <Field label={translate('section_password')} autocomplete="new-password" secret={[visible, setVisible]} hint={translate('set_password_rule')}
          value={form().password} onInput={event => update({ password: event.currentTarget.value })} />
      </Fields>
      <ToggleRow label={translate('set_user_admin')} hint={translate('set_user_admin_hint')} checked={form().admin} onChange={admin => update({ admin })} />
      <ToggleRow label={translate('admin_must_change_pwd')} checked={form().must_change_password} onChange={must_change_password => update({ must_change_password })} />
      <Actions>
        <SaveButton onClick={save} saving={saving()} label={translate('set_user_create')} />
        <button class="md-btn" onClick={() => guardClose(translate('confirm_discard_changes'), props.onDone)}>{translate('btn_cancel')}</button>
      </Actions>
    </Section>
  )
}

// shortID renders a 32-character public id readably: the ends identify an
// account, the middle carries no information a human uses.
function shortID(value: string): string {
  return value && value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
}

function EditUser(props: { userId: string; onlyAdmin: () => boolean; onToggle: () => Promise<void>; onDelete: () => void; onChanged: () => void; onClose: () => void; showToast: Toast }) {
  const { translate, lang } = useI18n()
  const { user: me } = useAuth()
  const [user, setUser] = createSignal<any>(null)
  const [form, setForm] = createSignal<any>({})
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal('')
  const [resetPwd, setResetPwd] = createSignal('')
  const [visible, setVisible] = createSignal(false)
  const [resetting, setResetting] = createSignal(false)
  const [resetError, setResetError] = createSignal('')
  const [resetDone, setResetDone] = createSignal('')
  const [toggling, setToggling] = createSignal(false)
  const update = (change: Record<string, unknown>) => setForm((current: any) => ({ ...current, ...change }))

  const load = async (fillForm: boolean) => {
    try {
      const response: any = await api.adminUserDetail(props.userId)
      const data = response.data?.user ?? response.data ?? {}
      setUser(data)
      if (!fillForm) return
      setForm({
        name: data.name ?? '',
        email: data.email ?? '',
        admin: !!data.admin,
        must_change_password: !!data.must_change_password,
        // Shown in MB, stored in bytes. Empty means no limit, which is also what
        // the column holds - so an untouched field cannot invent one.
        storage_quota_mb: data.storage_quota_bytes ? String(Math.round(data.storage_quota_bytes / 1048576)) : '',
      })
      showForm()
    } catch (failure: unknown) { setError(translate(errorKey(failure))) }
  }
  load(true)

  const save = async () => {
    setError(''); setSaving(true)
    try {
      const { storage_quota_mb, ...rest } = form()
      const megabytes = parseFloat(String(storage_quota_mb ?? '').replace(',', '.'))
      await api.adminUpdateUser(props.userId, {
        ...rest,
        admin: rest.admin ? 1 : 0,
        must_change_password: rest.must_change_password ? 1 : 0,
        // null rather than 0: the column uses NULL for "no limit", so a cleared
        // field must not arrive as a limit of zero bytes.
        storage_quota_bytes: Number.isFinite(megabytes) && megabytes > 0 ? Math.round(megabytes * 1048576) : null,
      })
      props.showToast(translate('toast_user_updated')); resetDirty(); props.onChanged(); props.onClose()
    }
    catch (failure: unknown) { setError(translate(errorKey(failure))) }
    finally { setSaving(false) }
  }

  const reset = async () => {
    setResetError(''); setResetDone('')
    if (!resetPwd()) { setResetError(translate('validation_password_required')); return }
    setResetting(true)
    try {
      const response = await api.adminResetPassword(props.userId, { new_password: resetPwd() }) as { data: any }
      const password = response.data?.new_password
      setResetDone(password ? translate('admin_pwd_reset_with_new').replace('{password}', password) : translate('admin_pwd_reset_success'))
      setResetPwd('')
      // Only the flag the reset sets: what is typed above stays.
      await load(false)
      update({ must_change_password: !!user()?.must_change_password })
      props.onChanged()
    } catch (failure: unknown) { setResetError(translate(errorKey(failure))) }
    finally { setResetting(false) }
  }

  const [askingFactor, setAskingFactor] = createSignal(false)
  const [removingFactor, setRemovingFactor] = createSignal(false)
  const removeFactor = async () => {
    setRemovingFactor(true)
    try {
      await api.adminResetSecondFactor(props.userId)
      props.showToast(translate('factor_reset_done'))
      await load(false)
    } catch (failure: unknown) { props.showToast(translate(errorKey(failure)), 'error') }
    finally { setRemovingFactor(false); setAskingFactor(false) }
  }

  const toggle = async () => {
    setToggling(true)
    await props.onToggle()
    await load(false)
    setToggling(false)
  }

  return (
    <Show when={user()} fallback={<Show when={error()} fallback={<Loading />}><Notice>{error()}</Notice></Show>}>
      <Section id="user-form" title={translate('set_edit_named', { name: user().name })}>
        <Notice>{error()}</Notice>
        <Fields>
          <Field label={translate('field_username')} autocomplete="off" value={form().name} onInput={event => update({ name: event.currentTarget.value })} />
          <Field label={translate('set_email')} type="email" autocomplete="off" value={form().email} onInput={event => update({ email: event.currentTarget.value })} />
        </Fields>
        <Field short label={translate('set_quota')} unit="MB" type="number" min="0" step="1" placeholder={translate('admin_user_quota_unlimited')}
          value={form().storage_quota_mb} onInput={event => update({ storage_quota_mb: event.currentTarget.value })}
          hint={<>{translate('set_quota_hint')}<Show when={user().used_bytes != null}> {translate('set_quota_used', { used: formatBytes(user().used_bytes) })}</Show></>} />
        <ToggleRow label={translate('set_user_admin')} hint={translate('set_user_admin_hint')} checked={form().admin} onChange={admin => update({ admin })} />
        <ToggleRow label={translate('admin_must_change_pwd')} checked={form().must_change_password} onChange={must_change_password => update({ must_change_password })} />
        <Actions>
          <SaveButton onClick={save} saving={saving()} label={translate('btn_save')} />
          <button class="md-btn" onClick={() => guardClose(translate('confirm_discard_changes'), props.onClose)}>{translate('btn_cancel')}</button>
          {/* The last active admin can be neither switched off nor deleted. */}
          <Show when={!props.onlyAdmin()}>
            <button class="md-btn quiet" disabled={toggling()} onClick={toggle}>{translate(user().state === 'active' ? 'admin_deactivate' : 'admin_activate')}</button>
            <button class="md-btn quiet danger" onClick={props.onDelete}>{translate('btn_delete')}</button>
          </Show>
        </Actions>
      </Section>
      <Section title={translate('set_reset_password')} hint={translate('set_reset_password_hint')}>
        <Notice>{resetError()}</Notice>
        <Notice kind="ok">{resetDone()}</Notice>
        <Fields columns="minmax(0, 1fr) auto">
          <Field label={translate('set_password_new')} autocomplete="new-password" secret={[visible, setVisible]} value={resetPwd()} onInput={event => setResetPwd(event.currentTarget.value)} />
          <button class="md-btn" disabled={resetting()} onClick={reset}>{translate('set_reset_password')}</button>
        </Fields>
      </Section>
      {/* The own one is changed under Sign-in, where it asks for the password. */}
      <Show when={props.userId !== me()?.id}>
        <Section title={translate('factor_second')} hint={translate('factor_reset_hint')}>
          <Status kind={user().second_factor ? 'ok' : ''}>{translate(user().second_factor ? 'factor_on' : 'factor_off')}</Status>
          <Show when={user().second_factor}>
            <Actions><button class="md-btn" onClick={() => setAskingFactor(true)}>{translate('factor_reset')}</button></Actions>
          </Show>
        </Section>
      </Show>
      <Show when={askingFactor()}>
        <ConfirmDialog danger busy={removingFactor()} title={translate('factor_reset_title', { name: user().name })} body={translate('factor_reset_body')}
          confirmLabel={translate('factor_reset')} onCancel={() => setAskingFactor(false)} onConfirm={removeFactor} />
      </Show>
      <Section title={translate('set_user_details')}>
        <Facts items={[
          [translate('admin_field_id'), <span class="md-settings-code" title={user().id}>{shortID(user().id)}</span>],
          [translate('admin_field_state'), translate(`user_state_${user().state}`)],
          [translate('admin_field_created'), formatDate(user().created_at, lang())],
          [translate('admin_field_updated'), formatDate(user().updated_at, lang())],
        ]} />
      </Section>
    </Show>
  )
}

/** User management: the list, and below it the form of the one being edited or added. */
export function TabUsers(props: { showToast: Toast }) {
  const { translate } = useI18n()
  const [users, setUsers] = createSignal<any[]>([])
  const [loaded, setLoaded] = createSignal(false)
  const [error, setError] = createSignal('')
  const [editing, setEditing] = createSignal<string | null>(null)
  const [creating, setCreating] = createSignal(false)
  const [pendingDelete, setPendingDelete] = createSignal<any>(null)
  const [deleting, setDeleting] = createSignal(false)
  const [deleteFiles, setDeleteFiles] = createSignal(false)
  // Off for every account anew: the files are gone for good.
  const askDelete = (user: any) => { setDeleteFiles(false); setPendingDelete(user) }

  const load = () => api.adminListUsers()
    .then((response: any) => { setUsers(response.data || []); setError('') })
    .catch((failure: unknown) => setError(translate(errorKey(failure))))
    .finally(() => setLoaded(true))
  load()

  const active = (user: any) => user.state === 'active'
  const adminCount = () => users().filter(user => user.admin && active(user)).length
  // The backend refuses to leave the server without an active admin, so the
  // ways to do that are not offered.
  const onlyAdmin = (user: any) => !!user?.admin && active(user) && adminCount() <= 1

  const closeForm = () => { resetDirty(); setCreating(false); setEditing(null) }
  const leaveForm = (action: () => void) => guardClose(translate('confirm_discard_changes'), action)

  const toggle = async (user: any) => {
    try {
      await api.adminUpdateUser(user.id, { state: active(user) ? 'inactive' : 'active' })
      props.showToast(translate(active(user) ? 'toast_user_deactivated' : 'toast_user_activated'))
      await load()
    } catch (failure: unknown) { props.showToast(translate(errorKey(failure)), 'error') }
  }

  const remove = async (user: any) => {
    setDeleting(true)
    try {
      const withFiles = deleteFiles()
      const { data } = await api.adminDeleteUser(user.id, withFiles)
      if (withFiles && !data.files_deleted) props.showToast(translate('set_user_files_remain'), 'error')
      else props.showToast(translate('toast_user_deleted'))
      if (editing() === user.id) closeForm()
      await load()
    } catch (failure: unknown) { props.showToast(translate('admin_delete_failed') + ': ' + translate(errorKey(failure)), 'error') }
    finally { setDeleting(false); setPendingDelete(null) }
  }

  const byId = (id: string | null) => users().find(user => user.id === id)

  return (
    <>
      <div class="md-settings-top">
        <button class="md-btn primary" onClick={() => leaveForm(() => { setEditing(null); setCreating(true); showForm() })}><Icon name="plus" />{translate('set_user_add')}</button>
      </div>
      <Show when={loaded()} fallback={<Loading />}>
        <Show when={!error()} fallback={<Notice>{error()}</Notice>}>
          <Section wide title={translate(users().length === 1 ? 'set_user_count_one' : 'set_user_count', { count: users().length })}>
            <Show when={users().length} fallback={<p class="md-settings-none">{translate('admin_no_users')}</p>}>
              <Table columns="minmax(0, 1.8fr) 80px minmax(0, 1.2fr) minmax(0, 1fr) 128px"
                head={[translate('field_name'), translate('set_col_role'), translate('set_col_storage'), translate('set_col_status'), '']}>
                <For each={users()}>{user => (
                  <Row>
                    <Cell>
                      <div class="md-settings-user">
                        <UserAvatar name={user.name} avatarUrl={user.avatar_url} size={32} fontSize={13} />
                        <div><b class="md-clip" title={user.name}>{user.name}</b><p class="md-clip" title={user.email ?? ''}>{user.email}</p></div>
                      </div>
                    </Cell>
                    <Cell label={translate('set_col_role')}>{translate(user.admin ? 'set_role_admin' : 'set_role_user')}</Cell>
                    <Cell label={translate('set_col_storage')}><span>{formatBytes(parseInt(user.used_bytes || '0'))}, {translate('admin_user_designs', { count: user.design_count ?? 0 })}</span></Cell>
                    <Cell label={translate('set_col_status')}>
                      <Status kind={!active(user) ? '' : user.must_change_password ? 'warn' : 'ok'} title={active(user) && user.must_change_password ? translate('admin_must_change_pwd') : ''}>
                        {translate(!active(user) ? 'user_state_inactive' : user.must_change_password ? 'set_state_new_password' : 'user_state_active')}
                      </Status>
                    </Cell>
                    <Cell actions>
                      <button class="md-btn small" aria-label={`${translate('btn_edit')}: ${user.name}`} aria-expanded={editing() === user.id}
                        onClick={() => leaveForm(() => { closeForm(); setEditing(user.id) })}>{translate('btn_edit')}</button>
                      <Show when={!onlyAdmin(user)}>
                        <RowMenu label={translate('set_more_for', { name: user.name })} items={[
                          { label: translate(active(user) ? 'admin_deactivate' : 'admin_activate'), run: () => toggle(user) },
                          { label: translate('btn_delete'), danger: true, run: () => askDelete(user) },
                        ]} />
                      </Show>
                    </Cell>
                  </Row>
                )}</For>
              </Table>
            </Show>
          </Section>
          <Show when={creating()}><CreateUser onDone={() => { closeForm(); load() }} showToast={props.showToast} /></Show>
          <Show when={editing()} keyed>{id =>
            <EditUser userId={id} onlyAdmin={() => onlyAdmin(byId(id))} onToggle={() => toggle(byId(id))} onDelete={() => askDelete(byId(id))}
              onChanged={load} onClose={closeForm} showToast={props.showToast} />
          }</Show>
        </Show>
      </Show>
      <Show when={pendingDelete()}>
        {user => (
          <ConfirmDialog danger busy={deleting()} title={translate('set_user_delete_title', { name: user().name })} body={translate('set_user_delete_body')}
            confirmLabel={translate(deleteFiles() ? 'set_user_delete_with_files' : 'set_user_delete_account')} onCancel={() => setPendingDelete(null)} onConfirm={() => remove(user())}>
            <label class="md-check md-settings-dialog-check">
              <input type="checkbox" checked={deleteFiles()} disabled={deleting()} onChange={event => setDeleteFiles(event.currentTarget.checked)} />
              <span>{translate('set_user_delete_files')}<small>{deleteFiles()
                ? translate('set_user_delete_files_on', { size: formatBytes(parseInt(user().used_bytes || '0')) })
                : translate('set_user_delete_files_off', { folder: `user/${user().id}` })}</small></span>
            </label>
          </ConfirmDialog>
        )}
      </Show>
    </>
  )
}
