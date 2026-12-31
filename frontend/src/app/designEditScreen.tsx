import { For, Show, createSignal } from 'solid-js'
import type { JSX, Setter } from 'solid-js'
import { api } from '../services/api'
import { ErrorBox } from '../components/ErrorBox'
import { Icon } from '../components/Icon'
import { Stars, Switch } from '../design/controls'
import { parseChoices, serialiseChoices } from '../utils/customFieldValue'
import { TAG_COLOR_PRESETS } from '../styles/formStyles'
import type { Collection, CustomField, Tag } from '../types'
import type { DesignEditForm } from '../components/DesignPage'

export interface DesignEditScreenDeps {
  translate: (key: any, params?: any) => string
  /** The design's name as the detail view shows it. */
  shownName: () => string
  editForm: () => DesignEditForm
  setEditForm: Setter<DesignEditForm>
  errorMessage: () => string
  isSaving: () => boolean
  saveDesign: () => void
  /** Leaves the screen, asking first when something was typed. */
  cancelEdit: () => void

  // Images, cover and deletions alike: nothing reaches the server before Save.
  galleryImages: () => { id: number; path: string }[]
  effectiveCoverId: () => number | null
  stageCover: (imageId: number) => void
  isStagedDelete: (imageId: number) => boolean
  toggleDeleteImage: (imageId: number) => void
  /** Photos picked here, shown from a local preview until they are uploaded.
   *  The key stands in for the id they do not have yet, so one of them can be
   *  the chosen cover. */
  pendingImages: () => { key: number; url: string }[]
  addPendingImages: (files: FileList | File[]) => void
  removePendingImage: (index: number) => void

  // Tags: searched on the server, picked ones held as chips.
  selectedTags: () => Tag[]
  notSelected: (tag: Tag) => boolean
  addSelectedTag: (tag: Tag) => void
  removeSelectedTag: (tagId: number) => void
  tagQuery: () => string
  onTagInput: (value: string) => void
  runTagSearch: (value: string) => void
  tagResults: () => Tag[]
  tagOpen: () => boolean
  setTagOpen: Setter<boolean>
  onTagKeyDown: (event: KeyboardEvent) => void
  showCreateTag: () => boolean
  createNewTag: () => void
  newTagColor: () => string
  setNewTagColor: Setter<string>

  // Collections: filtered on the client, and persisted as they are picked.
  selectedCollections: () => Collection[]
  colResults: () => Collection[]
  addCollectionSel: (collection: Collection) => void
  removeCollectionSel: (collectionId: number) => void
  colQuery: () => string
  setColQuery: Setter<string>
  colOpen: () => boolean
  setColOpen: Setter<boolean>
  onColKeyDown: (event: KeyboardEvent) => void
  showCreateCol: () => boolean
  createNewCollection: () => void

  // The reader's own fields, and the values this design carries.
  customFields: () => CustomField[]
  customValues: () => Record<string, string>
  setCustomValues: Setter<Record<string, string>>
}

/**
 * The screen a design is edited on - it takes the place of the detail view
 * rather than sitting below it.
 *
 * Only what is actually typed is here: files, versions, print parameters,
 * shares, size and dates are not edited, so they stay on the detail view the
 * two buttons in the head lead back to. The left column holds the images and
 * the text, the right one the filing and the particulars.
 */
export function designEditScreen(deps: DesignEditScreenDeps) {
  const { translate, shownName, editForm, setEditForm, errorMessage, isSaving, saveDesign,
    cancelEdit, galleryImages, effectiveCoverId, stageCover, isStagedDelete, toggleDeleteImage,
    pendingImages, addPendingImages, removePendingImage, selectedTags, notSelected, addSelectedTag,
    removeSelectedTag, tagQuery, onTagInput, runTagSearch, tagResults, tagOpen, setTagOpen, onTagKeyDown,
    showCreateTag, createNewTag, newTagColor, setNewTagColor, selectedCollections, colResults,
    addCollectionSel, removeCollectionSel, colQuery, setColQuery, colOpen, setColOpen, onColKeyDown,
    showCreateCol, createNewCollection, customFields, customValues, setCustomValues } = deps

  const [isDraggingImage, setIsDraggingImage] = createSignal(false)
  let imageInput: HTMLInputElement | undefined
  let tagInput: HTMLInputElement | undefined
  let collectionInput: HTMLInputElement | undefined

  const setField = (changes: Partial<DesignEditForm>) => setEditForm(form => ({ ...form, ...changes }))

  /** Fields put on this design, in the order the user defined them. */
  const fieldsOnDesign = () => customFields().filter(field => String(field.id) in customValues())
  const fieldsOffDesign = () => customFields().filter(field => !(String(field.id) in customValues()))

  const textField = (label: string, key: 'name' | 'category' | 'license' | 'author' | 'source_url', hint?: string) => (
    <label class="md-field"><span class="md-label">{label}</span>
      <input class="md-input" value={editForm()[key]} onInput={event => setField({ [key]: event.currentTarget.value })} />
      <Show when={hint}><span class="md-hint">{hint}</span></Show>
    </label>
  )
  const section = (title: string, children: JSX.Element, name = '') => (
    <section class={`md-edit-section ${name}`}><h2 class="md-h2">{title}</h2>{children}</section>
  )
  /** A picked tag or collection, with the button that takes it off again. */
  const picked = (label: string, remove: () => void, color?: string) => (
    <span class="md-tag"><Show when={color}><i style={{ background: color }} /></Show><span class="md-ellipsis">{label}</span>
      <button onClick={event => { event.stopPropagation(); remove() }} aria-label={`${translate('btn_remove')}: ${label}`}><Icon name="close" size={14} /></button>
    </span>
  )
  // The list stays open while an entry in it is pressed: the field would lose the
  // focus first and close it under the pointer.
  const hold = (event: MouseEvent) => event.preventDefault()
  /** Escape closes an open list, and only that. */
  const closeList = (event: KeyboardEvent, open: boolean, close: () => void) => {
    if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close() }
  }

  const images = () => (
    <>
      <div class="md-edit-images">
        <For each={galleryImages()}>{image => {
          const doomed = () => isStagedDelete(image.id)
          const isCover = () => effectiveCoverId() === image.id
          // id 0 is the cover_path fallback - a picture that is not a
          // gallery row, so it can be neither recovered nor deleted here.
          const stageable = () => image.id > 0
          return (
            <div class="md-edit-image" classList={{ cover: isCover() && !doomed(), doomed: doomed() }}>
              <button class="pick" disabled={!stageable() || doomed()} aria-pressed={isCover()} onClick={() => stageCover(image.id)}
                title={translate(isCover() ? 'label_cover' : 'btn_set_cover')} aria-label={translate(isCover() ? 'label_cover' : 'btn_set_cover')}><img src={api.coverUrl(image.path)} alt="" /></button>
              <Show when={isCover() && !doomed()}><span class="mark">{translate('label_cover')}</span></Show>
              <Show when={stageable()}>
                <Show when={doomed()} fallback={
                  <button class="remove" onClick={() => toggleDeleteImage(image.id)} title={translate('btn_delete_image')} aria-label={translate('btn_delete_image')}><Icon name="trash" size={16} /></button>
                }><button class="undo" onClick={() => toggleDeleteImage(image.id)}>{translate('btn_undo_delete')}</button></Show>
              </Show>
            </div>
          )
        }}</For>
        <For each={pendingImages()}>{(chosen, index) => {
          const isCover = () => effectiveCoverId() === chosen.key
          return (
            <div class="md-edit-image" classList={{ cover: isCover() }}>
              <button class="pick" aria-pressed={isCover()} onClick={() => stageCover(chosen.key)} title={translate('btn_set_cover')} aria-label={translate('btn_set_cover')}><img src={chosen.url} alt="" /></button>
              <span class="mark">{translate(isCover() ? 'label_cover' : 'edit_image_pending')}</span>
              <button class="remove" onClick={() => removePendingImage(index())} title={translate('btn_remove')} aria-label={translate('btn_remove')}><Icon name="trash" size={16} /></button>
            </div>
          )
        }}</For>
        <button class="md-edit-drop" classList={{ over: isDraggingImage() }} onClick={() => imageInput?.click()}
          onDragOver={event => { event.preventDefault(); setIsDraggingImage(true) }}
          onDragLeave={() => setIsDraggingImage(false)}
          onDrop={event => {
            event.preventDefault()
            setIsDraggingImage(false)
            addPendingImages(event.dataTransfer?.files ?? [])
          }}>
          <Icon name="plus" /><span>{translate('dsgn_add_photos')}</span>
        </button>
      </div>
      <input ref={imageInput} type="file" accept="image/*" multiple hidden
        onChange={event => {
          addPendingImages(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
        }} />
      <p class="md-hint">{translate('edit_images_hint')}</p>
    </>
  )

  const tags = () => (
    <div class="md-field">
      <span class="md-label">{translate('label_tags')}</span>
      <div class="md-combo" onClick={() => tagInput?.focus()}>
        <For each={selectedTags()}>{tag => picked(tag.name, () => removeSelectedTag(tag.id), tag.color)}</For>
        <input ref={tagInput} value={tagQuery()} placeholder={translate('dsgn_add_tag')} aria-label={translate('tag_search_placeholder')}
          onInput={event => onTagInput(event.currentTarget.value)}
          onFocus={() => { setTagOpen(true); runTagSearch(tagQuery()) }}
          onClick={() => { if (!tagOpen()) { setTagOpen(true); runTagSearch(tagQuery()) } }}
          onBlur={() => setTimeout(() => setTagOpen(false), 150)}
          onKeyDown={event => { closeList(event, tagOpen(), () => setTagOpen(false)); onTagKeyDown(event) }} />
        <Show when={tagOpen() && (tagResults().filter(notSelected).length > 0 || showCreateTag())}>
          <div class="md-pop md-combo-list" onMouseDown={hold} onClick={event => event.stopPropagation()}>
            <For each={tagResults().filter(notSelected)}>{tag => (
              <button onClick={() => addSelectedTag(tag)}><i style={{ background: tag.color }} /><span class="md-ellipsis">{tag.name}</span></button>
            )}</For>
            <Show when={showCreateTag()}>
              <div class="md-combo-new">
                <button class="md-btn small" onClick={createNewTag}><Icon name="plus" size={16} /><span class="md-ellipsis">{translate('tag_create', { name: tagQuery().trim() })}</span></button>
                <span role="radiogroup" aria-label={translate('dsgn_tag_color')}><For each={TAG_COLOR_PRESETS.slice(0, 7)}>{color => (
                  <button class="swatch" role="radio" aria-checked={newTagColor() === color} aria-label={color} classList={{ on: newTagColor() === color }} style={{ background: color }} onClick={() => setNewTagColor(color)} />
                )}</For></span>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )

  const collections = () => (
    <div class="md-field">
      <span class="md-label">{translate('collection_title')}</span>
      <div class="md-combo" onClick={() => collectionInput?.focus()}>
        <For each={selectedCollections()}>{collection => picked(collection.name, () => removeCollectionSel(collection.id))}</For>
        <input ref={collectionInput} value={colQuery()} placeholder={translate('dsgn_add_collection')} aria-label={translate('collection_search_placeholder')}
          onInput={event => { setColQuery(event.currentTarget.value); setColOpen(true) }}
          onFocus={() => setColOpen(true)}
          onClick={() => setColOpen(true)}
          onBlur={() => setTimeout(() => setColOpen(false), 150)}
          onKeyDown={event => { closeList(event, colOpen(), () => setColOpen(false)); onColKeyDown(event) }} />
        <Show when={colOpen() && (colResults().length > 0 || showCreateCol())}>
          <div class="md-pop md-combo-list" onMouseDown={hold} onClick={event => event.stopPropagation()}>
            <For each={colResults()}>{collection => <button onClick={() => addCollectionSel(collection)}><span class="md-ellipsis">{collection.name}</span></button>}</For>
            <Show when={showCreateCol()}>
              <div class="md-combo-new"><button class="md-btn small" onClick={createNewCollection}><Icon name="plus" size={16} /><span class="md-ellipsis">{translate('collection_create', { name: colQuery().trim() })}</span></button></div>
            </Show>
          </div>
        </Show>
      </div>
      <span class="md-hint">{translate('edit_collections_hint')}</span>
    </div>
  )

  const customField = (field: CustomField) => {
    const value = () => customValues()[String(field.id)] ?? ''
    const setValue = (next: string) => setCustomValues(current => ({ ...current, [String(field.id)]: next }))
    const drop = () => setCustomValues(current => {
      const { [String(field.id)]: _removed, ...rest } = current
      return rest
    })
    return (
      <div class="md-field" classList={{ wide: field.field_type === 'multiselect' }}>
        <div class="md-edit-own"><span class="md-label">{field.name}</span>
          <button class="md-btn icon small quiet" onClick={drop} title={translate('custom_field_remove_hint')} aria-label={`${translate('btn_remove')}: ${field.name}`}><Icon name="close" size={16} /></button>
        </div>
        <Show when={field.field_type === 'multiselect'}>
          <div class="md-edit-choices">
            <For each={field.options ?? []}>{choice => {
              const isPicked = () => parseChoices(value()).includes(choice)
              return (
                <button class="md-btn small" classList={{ on: isPicked() }} aria-pressed={isPicked()} onClick={() => {
                  const current = parseChoices(value())
                  setValue(serialiseChoices(isPicked() ? current.filter(entry => entry !== choice) : [...current, choice]))
                }}>{choice}</button>
              )
            }}</For>
          </div>
        </Show>
        <Show when={field.field_type === 'select'}>
          <select class="md-input" aria-label={field.name} value={value()} onChange={event => setValue(event.currentTarget.value)}>
            <option value="">-</option>
            <For each={field.options ?? []}>{choice => <option value={choice}>{choice}</option>}</For>
          </select>
        </Show>
        <Show when={field.field_type === 'boolean'}>
          <div class="md-row"><Switch checked={value() === '1'} onChange={on => setValue(on ? '1' : '0')} label={field.name} /><span>{translate(value() === '1' ? 'label_yes' : 'label_no')}</span></div>
        </Show>
        <Show when={!['multiselect', 'select', 'boolean'].includes(field.field_type)}>
          <input class="md-input" aria-label={field.name} type={field.field_type === 'int' || field.field_type === 'float' ? 'number' : 'text'}
            step={field.field_type === 'float' ? 'any' : '1'} placeholder={translate(`custom_field_type_${field.field_type}` as any)}
            value={value()} onInput={event => setValue(event.currentTarget.value)} />
        </Show>
      </div>
    )
  }

  return (
    <div class="md-edit">
      {/* A task offers its two exits where the design offers what can be done to it. */}
      <header class="md-edit-head">
        <h1 class="md-h1">{translate('dsgn_edit_title')}</h1>
        <span class="md-muted md-ellipsis">{shownName()}</span>
        <button class="md-btn quiet" onClick={cancelEdit}>{translate('btn_cancel')}</button>
        <button class="md-btn primary" onClick={saveDesign} disabled={isSaving()}>{translate(isSaving() ? 'btn_saving' : 'btn_save')}</button>
      </header>
      <ErrorBox message={errorMessage()} />

      <div class="md-edit-body">
        <div>
          {section(translate('edit_section_images'), images(), 'images')}
          {section(translate('edit_section_basics'), <>
            {textField(`${translate('field_name')} *`, 'name')}
            <label class="md-field"><span class="md-label">{translate('field_description')}</span>
              <textarea class="md-input" rows={7} value={editForm().description} onInput={event => setField({ description: event.currentTarget.value })} /></label>
            <label class="md-field"><span class="md-label">{translate('dsgn_your_notes')}</span>
              <textarea class="md-input" rows={4} value={editForm().notes} placeholder={translate('notes_placeholder')} onInput={event => setField({ notes: event.currentTarget.value })} /></label>
          </>)}
        </div>
        <div>
          {section(translate('edit_section_filing'), <>{tags()}{collections()}</>)}
          {section(translate('edit_section_facts'), <>
            <div class="md-edit-pair">
              {textField(translate('field_author'), 'author')}{textField(translate('field_license'), 'license')}{textField(translate('field_category'), 'category')}
              {/* Saved with the rest here, unlike the stars on the detail view,
                  which write straight through - Cancel has to mean cancel. */}
              <div class="md-field"><span class="md-label">{translate('field_rating')}</span><Stars value={editForm().rating} onChange={rating => setField({ rating })} /></div>
            </div>
            {textField(translate('dsgn_source_address'), 'source_url', translate('edit_source_hint'))}
          </>)}
          {/* The user's own fields, and only the ones put on this design: a field
              that is not here is not on the design at all, so a yes/no does not
              read as "no" on everything ever defined. */}
          <Show when={customFields().length > 0}>
            {section(translate('dsgn_your_fields'), <>
              <Show when={fieldsOnDesign().length > 0} fallback={<p class="md-muted">{translate('custom_fields_none_on_design')}</p>}>
                <div class="md-edit-pair"><For each={fieldsOnDesign()}>{customField}</For></div>
              </Show>
              <Show when={fieldsOffDesign().length > 0}>
                <select class="md-input" value="" aria-label={translate('custom_field_add_to_design')}
                  onChange={event => {
                    const chosen = customFields().find(field => String(field.id) === event.currentTarget.value)
                    event.currentTarget.value = ''
                    if (!chosen) return
                    // A yes/no starts at no, which is a value like any other now that
                    // the field is deliberately on this design.
                    setCustomValues(current => ({ ...current, [String(chosen.id)]: chosen.field_type === 'boolean' ? '0' : '' }))
                  }}>
                  <option value="">{translate('custom_field_add_to_design')}</option>
                  <For each={fieldsOffDesign()}>{field => <option value={String(field.id)}>{field.name}</option>}</For>
                </select>
              </Show>
            </>)}
          </Show>
          {section(translate('field_visibility'), <>
            <div class="md-row"><Switch checked={!editForm().is_hidden} onChange={shown => setField({ is_hidden: shown ? 0 : 1 })} label={translate('edit_visibility_shown')} /><span>{translate('edit_visibility_shown')}</span></div>
            <p class="md-hint">{translate('edit_visibility_hint')}</p>
          </>)}
          <p class="md-hint">{translate('edit_not_editable_hint')}</p>
        </div>
      </div>
    </div>
  )
}
