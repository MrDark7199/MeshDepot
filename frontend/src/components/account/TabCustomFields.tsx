import { For, Show, createSignal, onMount } from 'solid-js'
import { Icon } from '../Icon'
import { api } from '../../services/api'
import { Actions, Cell, ConfirmDialog, Field, Fields, Loading, Notice, Row, SaveButton, Section, Table } from '../../settings/ui'
import type { CustomField, CustomFieldInput } from '../../types'
import { errorKey } from '../../utils/errorMessage'
import { guardClose, resetDirty } from '../../utils/unsavedChanges'

const FIELD_TYPES: CustomField['field_type'][] = ['text', 'int', 'float', 'boolean', 'select', 'multiselect']

/** The types whose values are picked from a list the user writes down. */
const CHOOSABLE = new Set(['select', 'multiselect'])

const emptyDraft = (): CustomFieldInput => ({ name: '', field_type: 'text', options: [] })

/**
 * Fields of one's own, for what the built-in columns do not cover. They belong
 * to the account: every design of this user offers them, and a design shared
 * with somebody else carries none of them.
 */
export function TabCustomFields(props: { translate: (key: any, params?: any) => string; showToast: (message: string, kind?: 'error') => void }) {
  const [fields, setFields] = createSignal<CustomField[]>([])
  const [draft, setDraft] = createSignal<CustomFieldInput>(emptyDraft())
  const [editingId, setEditingId] = createSignal<number | null>(null)
  const [editingName, setEditingName] = createSignal('')
  const [loaded, setLoaded] = createSignal(false)
  const [optionText, setOptionText] = createSignal('')
  const [errorMessage, setErrorMessage] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [pendingDelete, setPendingDelete] = createSignal<CustomField | null>(null)

  const load = async () => {
    try {
      // The service hands back the envelope here, as it does for the other tabs.
      const answer = await api.customFields() as any
      setFields(answer?.data ?? [])
    } catch (failure: unknown) {
      props.showToast(props.translate(errorKey(failure)), 'error')
    } finally { setLoaded(true) }
  }
  onMount(load)

  // This tab saves a field on its own button, so the typing in its form is not
  // an unsaved change of the page any more. Cleared once the draft is gone,
  // which is either after saving it or after dropping it.
  const closeForm = () => {
    setEditingId(null)
    setDraft(emptyDraft())
    setOptionText('')
    setErrorMessage('')
    resetDirty()
  }

  const startEdit = (field: CustomField) => {
    closeForm()
    setEditingId(field.id)
    setEditingName(field.name)
    setDraft({ name: field.name, field_type: field.field_type, options: field.options ?? [] })
    setOptionText((field.options ?? []).join('\n'))
    // The form sits below the list, which can be longer than the window.
    const form = document.getElementById('custom-field-form')
    form?.scrollIntoView({ block: 'nearest' })
    form?.querySelector('input')?.focus({ preventScroll: true })
  }

  const save = async () => {
    const current = draft()
    // One choice per line is the least fiddly way to type a handful of them.
    const options = CHOOSABLE.has(current.field_type)
      ? optionText().split('\n').map(line => line.trim()).filter(Boolean)
      : []
    setBusy(true)
    setErrorMessage('')
    try {
      const id = editingId()
      if (id === null) await api.createCustomField({ ...current, options })
      else await api.updateCustomField(id, { ...current, options })
      closeForm()
      await load()
    } catch (failure: unknown) {
      setErrorMessage(props.translate(errorKey(failure)))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (field: CustomField) => {
    try {
      await api.deleteCustomField(field.id)
      if (editingId() === field.id) closeForm()
      await load()
    } catch (failure: unknown) {
      props.showToast(props.translate(errorKey(failure)), 'error')
    }
  }

  const typeName = (field: CustomField) => {
    const name = props.translate(`custom_field_type_${field.field_type}`)
    return CHOOSABLE.has(field.field_type) && field.options?.length ? `${name}: ${field.options.join(', ')}` : name
  }
  const used = (field: CustomField) => (field.usage_count ?? 0) > 0
    ? props.translate('set_field_in_use', { count: field.usage_count }) : props.translate('set_field_unused')

  return (
    <>
      <Section wide title={props.translate('set_fields_yours')} hint={props.translate('set_fields_hint')}>
        <Show when={loaded()} fallback={<Loading />}>
          <Show when={fields().length} fallback={<p class="md-settings-none">{props.translate('custom_fields_none')}</p>}>
            <Table columns="minmax(0, 1.2fr) minmax(0, 1.6fr) minmax(0, 1fr) 88px" head={[props.translate('field_name'), props.translate('custom_field_type'), props.translate('set_col_in_use'), '']}>
              <For each={fields()}>{field => (
                <Row>
                  <Cell><b class="md-clip" title={field.name}>{field.name}</b></Cell>
                  <Cell label={props.translate('custom_field_type')}><span class="md-clip" title={typeName(field)}>{typeName(field)}</span></Cell>
                  <Cell label={props.translate('set_col_in_use')}>{used(field)}</Cell>
                  <Cell actions>
                    <button class="md-btn small quiet icon" aria-label={`${props.translate('btn_edit')}: ${field.name}`} title={props.translate('btn_edit')}
                      onClick={() => guardClose(props.translate('confirm_discard_changes'), () => startEdit(field))}><Icon name="edit" /></button>
                    <button class="md-btn small quiet icon" aria-label={`${props.translate('btn_delete')}: ${field.name}`} title={props.translate('custom_field_delete_hint')}
                      onClick={() => setPendingDelete(field)}><Icon name="trash" /></button>
                  </Cell>
                </Row>
              )}</For>
            </Table>
          </Show>
        </Show>
      </Section>
      <Section id="custom-field-form" title={editingId() === null ? props.translate('custom_field_add') : props.translate('set_edit_named', { name: editingName() })}>
        <Notice>{errorMessage()}</Notice>
        <Fields>
          <Field label={props.translate('field_name')} value={draft().name} placeholder={props.translate('custom_field_name_hint')}
            onInput={event => { const name = event.currentTarget.value; setDraft(current => ({ ...current, name })) }}
            onKeyDown={event => { if (event.key === 'Enter' && !busy() && draft().name.trim()) save() }} />
          <Field label={props.translate('custom_field_type')} control={id =>
            <select id={id} class="md-input" value={draft().field_type}
              onChange={event => { const type = event.currentTarget.value as CustomField['field_type']; setDraft(current => ({ ...current, field_type: type })) }}>
              <For each={FIELD_TYPES}>{type => <option value={type}>{props.translate(`custom_field_type_${type}`)}</option>}</For>
            </select>
          } />
        </Fields>
        <Show when={CHOOSABLE.has(draft().field_type)}>
          <Field label={props.translate('custom_field_options')} hint={props.translate('custom_field_options_hint')} control={id =>
            <textarea id={id} class="md-input" rows={4} value={optionText()} onInput={event => setOptionText(event.currentTarget.value)} />
          } />
        </Show>
        <Actions>
          <SaveButton onClick={save} saving={busy()} disabled={!draft().name.trim()} label={props.translate(editingId() === null ? 'set_field_add' : 'btn_save')} />
          <Show when={editingId() !== null || draft().name || optionText()}>
            <button class="md-btn" onClick={closeForm}>{props.translate('btn_cancel')}</button>
          </Show>
        </Actions>
      </Section>

      <Show when={pendingDelete()}>
        {field => (
          <ConfirmDialog danger title={props.translate('custom_field_delete_title')}
            body={(field().usage_count ?? 0) > 0
              ? props.translate('custom_field_delete_body_used')
                  .replace('{name}', field().name)
                  .replace('{count}', String(field().usage_count))
              : props.translate('custom_field_delete_body').replace('{name}', field().name)}
            confirmLabel={props.translate('set_field_delete')}
            onCancel={() => setPendingDelete(null)}
            onConfirm={() => { const doomed = field(); setPendingDelete(null); remove(doomed) }} />
        )}
      </Show>
    </>
  )
}
