import { createSignal, Show, For } from 'solid-js'
import { useI18n } from '../../i18n/index'
import { formatBytes } from '../../utils/format'
import { ErrorBox } from '../ErrorBox'
import { Icon } from '../Icon'
import { Dialog } from '../../design/Dialog'

export interface UploadFilesModalProps {
  title: string
  /** The version and notes fields, which only a new version asks for. */
  withVersionFields?: boolean
  version?: string
  onVersionInput?: (value: string) => void
  versionPlaceholder?: string
  notes?: string
  onNotesInput?: (value: string) => void
  error?: string
  busy?: boolean
  /** Filenames the target folder already holds, marked as they are picked. */
  takenNames?: string[]
  /** The folders of the version. Given, the dialog asks where the files go. */
  folders?: string[]
  folder?: string
  onFolderChange?: (folder: string) => void
  onClose: () => void
  onSubmit: (files: File[]) => void
}

/**
 * Picks files by click or by dropping them, and lists what was picked before
 * anything is sent. Shared by "upload a new version" and "add files to this
 * version": the two differ only in the version and notes fields.
 */
/**
 * The option that turns the folder list into a text field. Two colons, because
 * a folder can never be named that - they are stripped from a folder name - and
 * because the NUL character this used to be never survived the DOM, so the
 * option matched nothing and the field never appeared.
 */
const NEW_FOLDER = '::new'

export function UploadFilesModal(props: UploadFilesModalProps) {
  const { translate } = useI18n()
  const [creatingFolder, setCreatingFolder] = createSignal(false)
  const [chosen, setChosen] = createSignal<File[]>([])
  const [dragging, setDragging] = createSignal(false)
  let fileInput: HTMLInputElement | undefined

  // Added to what is there rather than replacing it, so dropping twice collects
  // instead of starting over. Same name and size counts as the same file.
  const add = (files: File[]) => {
    if (files.length === 0) return
    setChosen(current => {
      const known = new Set(current.map(file => file.name + ':' + file.size))
      return [...current, ...files.filter(file => !known.has(file.name + ':' + file.size))]
    })
  }

  const totalBytes = () => chosen().reduce((sum, file) => sum + file.size, 0)

  // The server refuses the whole upload over one name the version already has,
  // so the clash is shown while picking rather than after sending.
  const taken = () => new Set((props.takenNames ?? []).map(name => name.toLowerCase()))
  const isTaken = (file: File) => taken().has(file.name.toLowerCase())
  const clashCount = () => chosen().filter(isTaken).length

  // Once files are picked, a click beside it or Escape would throw the selection
  // away, and during an upload the place for its error. Cancel is the way out.
  return (
    <Dialog title={props.title} width={560} closeOnBackdrop={!props.busy && chosen().length === 0} onClose={props.onClose}>
      <div class="md-upload">
        <ErrorBox message={props.error ?? ''} />
        <button class="md-upload-drop" classList={{ over: dragging() }} onClick={() => fileInput?.click()}
          onDragOver={event => { event.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={event => {
            event.preventDefault()
            setDragging(false)
            add(Array.from(event.dataTransfer?.files ?? []))
          }}><Icon name="upload" />{translate('upload_drop_hint')}</button>
        <input ref={fileInput} type="file" multiple hidden
          onChange={event => { add(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = '' }} />

        <Show when={chosen().length}>
          <ul class="md-upload-list">
            <For each={chosen()}>{(file, index) => (
              <li classList={{ bad: isTaken(file) }}>
                <span class="md-ellipsis" title={isTaken(file) ? translate('error.filename_exists') : file.name}>{file.name}</span>
                <span class="size">{formatBytes(file.size)}</span>
                <button class="md-btn icon small quiet" onClick={() => setChosen(current => current.filter((_, position) => position !== index()))}
                  aria-label={`${translate('btn_remove')}: ${file.name}`}><Icon name="close" size={16} /></button>
              </li>
            )}</For>
          </ul>
          <p class="md-hint" classList={{ bad: clashCount() > 0 }} role={clashCount() ? 'alert' : undefined}>
            {clashCount()
              ? translate('upload_clash_hint').replace('{count}', String(clashCount()))
              : translate('upload_selected_summary').replace('{count}', String(chosen().length)).replace('{size}', formatBytes(totalBytes()))}
          </p>
        </Show>

        {/* Where the files land. Offered wherever the dialog is given somewhere
            to put the answer - a version with no folders yet included, since
            making the first one is exactly what one wants there. */}
        <Show when={props.onFolderChange}>
          <div>
            <span class="md-label">{translate('label_target_folder')}</span>
            <Show when={creatingFolder()} fallback={
              <select class="md-input" value={props.folder ?? ''} aria-label={translate('label_target_folder')}
                onChange={event => {
                  if (event.currentTarget.value === NEW_FOLDER) {
                    setCreatingFolder(true)
                    props.onFolderChange?.('')
                    return
                  }
                  props.onFolderChange?.(event.currentTarget.value)
                }}>
                <option value="">{translate('label_main_folder')}</option>
                <For each={props.folders ?? []}>{folder => <option value={folder}>{folder}</option>}</For>
                <option value={NEW_FOLDER}>{translate('btn_new_folder')}</option>
              </select>
            }>
              <div class="md-row">
                <input class="md-input" value={props.folder ?? ''} placeholder={translate('new_folder_placeholder')} aria-label={translate('new_folder_placeholder')}
                  ref={element => queueMicrotask(() => element.focus())} onInput={event => props.onFolderChange?.(event.currentTarget.value)} />
                <button class="md-btn" onClick={() => { setCreatingFolder(false); props.onFolderChange?.('') }}>{translate('btn_cancel')}</button>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={props.withVersionFields}>
          <div class="md-upload-version">
            <label><span class="md-label">{translate('field_version')} *</span>
              <input class="md-input" value={props.version ?? ''} placeholder={props.versionPlaceholder} onInput={event => props.onVersionInput?.(event.currentTarget.value)} /></label>
            <label><span class="md-label">{translate('field_notes')}</span>
              <input class="md-input" value={props.notes ?? ''} placeholder={translate('dsgn_optional')} onInput={event => props.onNotesInput?.(event.currentTarget.value)} /></label>
          </div>
        </Show>
      </div>
      <div class="md-dialog-actions">
        <button class="md-btn" onClick={props.onClose}>{translate('btn_cancel')}</button>
        <button class="md-btn primary" onClick={() => props.onSubmit(chosen())} disabled={props.busy || chosen().length === 0 || clashCount() > 0}>
          {translate(props.busy ? 'btn_uploading' : 'btn_upload')}
        </button>
      </div>
    </Dialog>
  )
}
