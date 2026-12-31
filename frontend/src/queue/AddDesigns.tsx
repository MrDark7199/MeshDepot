import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from 'solid-js'
import { createStore } from 'solid-js/store'
import { Icon } from '../components/Icon'
import { PLATFORMS, PLATFORMS_REQUIRING_CREDENTIALS, PLATFORM_LABELS, SHARED_LINK, detectPlatformFromUrl, isShareLink } from '../constants/platforms'
import { isNarrow } from '../hooks/useNarrow'
import { useI18n } from '../i18n/index'
import { useAuth } from '../services/AuthContext'
import { api } from '../services/api'
import { useTheme } from '../ThemeContext'
import type { DesignID, SharedPreview } from '../types'
import { isAuthErrorMessage, makeTranslateError } from '../utils/authError'
import { readPackage } from '../utils/designPackage'
import type { PackageInfo } from '../utils/designPackage'
import { errorKey } from '../utils/errorMessage'
import { formatBytes } from '../utils/format'
import { PackagePanel, SharedInfo } from './SharedDesign'

/** The first version of a design that starts with uploaded files. */
const FIRST_VERSION = '1.0'

export const shortUrl = (url?: string) => url?.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') ?? ''

interface Problem {
  text: string
  /** The link cannot be imported as it stands. */
  blocks: boolean
  /** Solved in the platform settings. */
  login?: boolean
  designId?: DesignID
}

/** Links to import, files to drop, and the form for a design made by hand. */
export function AddDesigns(props: {
  showToast: (message: string, variant?: string) => void
  onOpenSettings: (tab?: string) => void
  onOpenDesign: (id: DesignID) => void
  onSaved: (designId?: DesignID) => void
  onImported: () => void
  onQueued: (links: { url: string; platform: string }[]) => void
}) {
  const { translate, lang } = useI18n()
  const { user } = useAuth()
  const { layout } = useTheme()
  const translateError = makeTranslateError(translate)

  const [text, setText] = createSignal('')
  const [submitting, setSubmitting] = createSignal(false)
  const [emptyError, setEmptyError] = createSignal(false)
  const [configuredPlatforms, setConfiguredPlatforms] = createSignal<Set<string>>(new Set())
  /** Until the accounts are in, the warning cannot be trusted either way. */
  const [accountsLoaded, setAccountsLoaded] = createSignal(false)
  /** What the library already has, per link; null once checked and not found. */
  const [known, setKnown] = createStore<Record<string, { name: string; id?: DesignID } | null>>({})
  /** What the server said when it refused a link. */
  const [refused, setRefused] = createStore<Record<string, string | undefined>>({})
  /** What other MeshDepots said about their share links. */
  const [shared, setShared] = createStore<Record<string, { design?: SharedPreview; error?: string }>>({})
  const [packages, setPackages] = createSignal<{ file: File; info: PackageInfo }[]>([])
  const [manual, setManual] = createSignal(false)
  const [files, setFiles] = createSignal<File[]>([])
  const [dragging, setDragging] = createSignal(false)

  let linkField!: HTMLTextAreaElement
  let fileInput!: HTMLInputElement

  // One line that grows where the design has a single field; three lines where
  // a list of links is the normal case.
  const compact = () => isNarrow() || layout() === 'workspace' || layout() === 'gallery'
  const links = createMemo(() => [...new Set(text().split(/\s+/).filter(Boolean))])
  const rows = () => Math.min(10, Math.max(compact() ? 1 : 3, text().split('\n').length))
  const platformNames = () => new Intl.ListFormat(lang(), { type: 'conjunction' }).format(PLATFORMS.map(platform => PLATFORM_LABELS[platform]))

  onMount(() => {
    if (!isNarrow()) linkField.focus({ preventScroll: true })
    const userId = user()?.id
    if (!userId) return
    api.getPlatformAccounts(userId).then(response => {
      setConfiguredPlatforms(new Set((response.data || []).filter(account => account.token || account.username).map(account => account.platform)))
      setAccountsLoaded(true)
    }).catch(() => setAccountsLoaded(true))
  })

  // Debounced: is one of the links in the library already?
  createEffect(() => {
    const unchecked = links().filter(url => known[url] === undefined && detectPlatformFromUrl(url) !== 'manual')
    if (unchecked.length === 0) return
    const timer = setTimeout(() => {
      for (const url of unchecked) {
        api.checkUrl(url)
          .then(response => setKnown(url, response.data?.exists ? { name: response.data.design?.name ?? '?', id: response.data.design?.id } : null))
          .catch(() => {})
      }
    }, 400)
    onCleanup(() => clearTimeout(timer))
  })

  // The same for share links, which only the other server can tell about.
  createEffect(() => {
    // An answer is kept only while its link is in the field. The same link later
    // is asked again: the design may be here by then, or the server back.
    for (const url of untrack(() => Object.keys(shared))) if (!links().includes(url)) setShared(url, undefined!)
    const unchecked = links().filter(url => isShareLink(url) && !shared[url])
    if (unchecked.length === 0) return
    const timer = setTimeout(() => {
      for (const url of unchecked) {
        setShared(url, {})
        api.previewShared(url)
          .then(response => setShared(url, { design: response.data }))
          .catch((failure: unknown) => setShared(url, { error: errorKey(failure) }))
      }
    }, 400)
    onCleanup(() => clearTimeout(timer))
  })

  /**
   * True for a link to a platform this account cannot download from. The queue
   * would take the entry and fail it minutes later, so the import is refused
   * here instead - with the reason, and a way to it.
   */
  const missingLogin = (platform: string) =>
    accountsLoaded() && PLATFORMS_REQUIRING_CREDENTIALS.includes(platform) && !configuredPlatforms().has(platform)

  const problemOf = (url: string): Problem | null => {
    if (isShareLink(url)) {
      const { design, error } = shared[url] ?? {}
      const answer = refused[url] ?? error
      if (answer) return { text: translateError(answer), blocks: !!error }
      if (design?.existing) return { text: translate('q_link_duplicate', { name: design.existing.name }), blocks: true, designId: design.existing.id }
      return null
    }
    const platform = detectPlatformFromUrl(url)
    if (platform === 'manual') return { text: translate('q_link_unknown'), blocks: true }
    if (missingLogin(platform)) return { text: translate('q_link_login', { platform: PLATFORM_LABELS[platform] || platform }), blocks: true, login: true }
    const answer = refused[url]
    if (answer) return { text: translateError(answer), blocks: false, login: isAuthErrorMessage(answer) }
    const existing = known[url]
    if (existing) return { text: translate('q_link_duplicate', { name: existing.name }), blocks: false, designId: existing.id }
    return null
  }
  const problems = createMemo(() => links().map(url => ({ url, problem: problemOf(url) })).filter(entry => entry.problem) as { url: string; problem: Problem }[])
  const ready = () => links().filter(url => !problemOf(url)?.blocks)

  /** Queues every link that can be downloaded; the ones refused stay in the field. */
  const importLinks = async () => {
    if (submitting()) return
    if (links().length === 0) { setEmptyError(true); linkField.focus(); return }
    const wanted = ready()
    if (wanted.length === 0) return
    setSubmitting(true)
    const queued: { url: string; platform: string }[] = []
    for (const url of wanted) {
      setRefused(url, undefined)
      try {
        await api.queueDownload({ source_url: url })
        queued.push({ url, platform: isShareLink(url) ? SHARED_LINK : detectPlatformFromUrl(url) })
      } catch (failure: unknown) {
        const answer = errorKey(failure)
        if (answer.startsWith('error.duplicate_design:')) setKnown(url, current => ({ ...current, name: answer.slice(answer.indexOf(':') + 1) }))
        else setRefused(url, answer)
      }
    }
    const done = new Set(queued.map(entry => entry.url))
    // The queue lists a share link in the server's own spelling.
    const listed = queued.map(entry => ({ ...entry, url: shared[entry.url]?.design?.url ?? entry.url }))
    setText(links().filter(url => !done.has(url)).join('\n'))
    setSubmitting(false)
    if (listed.length) props.onQueued(listed)
  }

  const onLinkKey = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.isComposing) return
    // In the one-line field Enter imports. In the large one it starts the next
    // line, and Ctrl or Cmd with Enter imports.
    if (compact() ? event.shiftKey : !(event.ctrlKey || event.metaKey)) return
    event.preventDefault()
    importLinks()
  }

  // Added to what is there rather than replacing it, so dropping twice collects
  // instead of starting over. Same name and size counts as the same file.
  const addFiles = async (chosen: File[]) => {
    const added: File[] = []
    for (const file of chosen) {
      const info = await readPackage(file)
      if (!info) added.push(file)
      else setPackages(current => [...current.filter(entry => entry.file.name !== file.name || entry.file.size !== file.size), { file, info }])
    }
    if (added.length === 0) return
    const existing = new Set(files().map(file => file.name + ':' + file.size))
    setFiles(current => [...current, ...added.filter(file => !existing.has(file.name + ':' + file.size))])
    setManual(true)
  }

  const isFileDrag = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files')

  return (
    <section class="md-q-add" classList={{ dragging: dragging() }}
      onDragOver={event => { if (!isFileDrag(event)) return; event.preventDefault(); setDragging(true) }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
      onDrop={event => {
        if (!isFileDrag(event)) return
        event.preventDefault()
        setDragging(false)
        addFiles(Array.from(event.dataTransfer?.files ?? []))
      }}>
      <form class="md-q-links" onSubmit={event => { event.preventDefault(); importLinks() }}>
        <Show when={layout() === 'ink'}><h2 class="md-h2">{translate('q_add_title')}</h2></Show>
        <div class="md-q-field">
          <Show when={compact()}><Icon name="link" /></Show>
          <textarea ref={linkField} class="md-input" rows={rows()} value={text()} spellcheck={false} autocapitalize="off" inputmode="url"
            aria-label={translate('q_links_label')} aria-describedby="md-q-hint" aria-invalid={emptyError()}
            placeholder={translate(compact() ? 'q_link_placeholder' : 'q_links_placeholder')}
            onInput={event => { setText(event.currentTarget.value); setEmptyError(false) }} onKeyDown={onLinkKey} />
        </div>
        <div class="md-q-buttons">
          <button type="submit" class="md-btn primary" disabled={submitting() || (links().length > 0 && ready().length === 0)}>
            {submitting() ? translate('q_importing') : ready().length > 1 ? translate('q_import_many', { count: ready().length }) : translate('q_import')}
          </button>
          <button type="button" class="md-btn md-q-upload" onClick={() => fileInput.click()}><Icon name="upload" />{translate('q_upload_files')}</button>
          <button type="button" class="md-btn quiet" aria-expanded={manual()} onClick={() => setManual(true)}><Icon name="edit" />{translate('q_by_hand')}</button>
        </div>
        <p class="md-q-hint md-muted" id="md-q-hint">{translate('q_links_hint', { platforms: platformNames() })}</p>
        <Show when={emptyError()}><p class="md-q-empty-error" role="alert">{translate('validation.url_required')}</p></Show>
        <For each={links().filter(isShareLink)}>{url => (
          <Show when={shared[url]?.design} fallback={
            <Show when={!shared[url]?.error}><div class="md-q-shared md-muted" role="status">{translate('q_shared_loading')}</div></Show>
          }>
            {design => (
              <div class="md-q-shared">
                <SharedInfo from={translate('q_shared_from', { host: design().host })} design={{
                  name: design().name, author: design().author, platform: design().source_platform, version: design().version,
                  fileCount: design().file_count, sizeBytes: design().size_bytes, imageCount: design().image_count,
                  hasDescription: design().has_description, hasLicense: design().has_license, cover: design().cover,
                }} />
              </div>
            )}
          </Show>
        )}</For>
        <Show when={problems().length}>
          <ul class="md-q-problems" aria-live="polite">
            <For each={problems()}>{entry => (
              <li classList={{ bad: entry.problem.blocks || !entry.problem.designId }}>
                <Icon name={entry.problem.login ? 'key' : 'alert'} />
                <div><b class="md-ellipsis">{shortUrl(entry.url)}</b><p>{entry.problem.text}</p></div>
                <Show when={entry.problem.login}>
                  <button type="button" class="md-btn small" onClick={() => props.onOpenSettings('platforms')}>{translate('q_set_up_login')}</button>
                </Show>
                <Show when={entry.problem.designId}>
                  {id => <button type="button" class="md-btn small" onClick={() => props.onOpenDesign(id())}>{translate('q_open')}</button>}
                </Show>
              </li>
            )}</For>
          </ul>
        </Show>
      </form>
      {/* No `accept` on purpose, see constants/fileFormats.ts. */}
      <input ref={fileInput} type="file" multiple hidden
        onChange={event => { addFiles(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = '' }} />
      <div class="md-q-drop">
        <Icon name="upload" size={22} />
        <b>{translate('q_drop_title')}</b>
        <span>{translate(dragging() ? 'q_drop_now' : 'q_drop')}</span>
        <button type="button" class={layout() === 'ink' ? 'md-btn' : 'md-q-textlink'} onClick={() => fileInput.click()}>{translate('q_choose_files')}</button>
      </div>
      <For each={packages()}>{entry => (
        <PackagePanel file={entry.file} info={entry.info} showToast={props.showToast} onOpenDesign={props.onOpenDesign} onImported={props.onImported}
          onClose={() => setPackages(current => current.filter(other => other !== entry))} />
      )}</For>
      <Show when={manual()}>
        <ManualForm files={files()} setFiles={setFiles} onChooseFiles={() => fileInput.click()} showToast={props.showToast}
          onClose={() => { setManual(false); setFiles([]) }} onSaved={props.onSaved} />
      </Show>
    </section>
  )
}

/** A design of one's own: a name, and the files that come with it, if any. */
function ManualForm(props: {
  files: File[]
  setFiles: (change: (files: File[]) => File[]) => void
  onChooseFiles: () => void
  onClose: () => void
  onSaved: (designId?: DesignID) => void
  showToast: (message: string, variant?: string) => void
}) {
  const { translate } = useI18n()
  const translateError = makeTranslateError(translate)
  const [typedName, setTypedName] = createSignal<string | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  // Set once the design exists. A failed upload is then repeated for that one
  // instead of leaving a second empty design behind.
  const [createdId, setCreatedId] = createSignal<DesignID | null>(null)
  let nameField!: HTMLInputElement
  let panel!: HTMLFormElement

  onMount(() => { panel.scrollIntoView({ block: 'nearest' }); nameField.focus({ preventScroll: true }) })

  // The first file names the design until something is typed.
  const name = () => typedName() ?? (props.files[0]?.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ') ?? '')
  const reason = (failure: unknown) => translateError(errorKey(failure, 'error.internal'))

  const save = async () => {
    if (busy()) return
    if (!name().trim()) { setError(translate('validation.name_required')); nameField.focus(); return }
    setBusy(true); setError('')
    let id = createdId()
    try {
      if (!id) {
        const response = await api.createDesign({ name: name().trim(), source_platform: 'manual' })
        id = response.data.id
        setCreatedId(id)
      }
    } catch (failure: unknown) { setError(reason(failure)); setBusy(false); return }
    if (props.files.length) {
      try {
        const formData = new FormData()
        for (const file of props.files) formData.append('file', file)
        formData.append('version', FIRST_VERSION)
        await api.uploadFile(id, formData)
      } catch (failure: unknown) {
        setError(translate('q_upload_failed', { reason: reason(failure) }))
        setBusy(false)
        return
      }
    }
    setBusy(false)
    props.showToast(translate('toast_design_saved'))
    props.onClose()
    props.onSaved(id)
  }

  return (
    <form ref={panel} class="md-q-manual md-panel" onSubmit={event => { event.preventDefault(); save() }}
      onKeyDown={event => { if (event.key === 'Escape' && !busy() && !createdId()) props.onClose() }}>
      <div>
        <h2 class="md-h2">{translate('q_by_hand_title')}</h2>
        <p class="md-muted">{translate('q_by_hand_hint')}</p>
      </div>
      <div>
        <label class="md-label" for="md-q-name">{translate('q_name')}</label>
        <input ref={nameField} id="md-q-name" class="md-input" value={name()} disabled={!!createdId()} placeholder={translate('add_design_name_placeholder')}
          onInput={event => { setTypedName(event.currentTarget.value); setError('') }} />
      </div>
      <div>
        <div class="md-row md-q-filehead">
          <span class="md-label">{translate('q_files')}</span>
          <button type="button" class="md-btn small" onClick={() => props.onChooseFiles()}><Icon name="plus" size={16} />{translate('q_choose_files')}</button>
        </div>
        <Show when={props.files.length} fallback={<p class="md-hint">{translate('q_files_none')}</p>}>
          <ul class="md-q-files">
            <For each={props.files}>{file => (
              <li>
                <Icon name="file" /><span class="md-ellipsis">{file.name}</span><span class="md-muted">{formatBytes(file.size)}</span>
                <button type="button" class="md-btn quiet icon small" aria-label={translate('q_remove_file', { name: file.name })}
                  onClick={() => props.setFiles(current => current.filter(entry => entry !== file))}><Icon name="close" size={16} /></button>
              </li>
            )}</For>
          </ul>
        </Show>
      </div>
      <Show when={error()}><p class="md-q-error" role="alert">{error()}</p></Show>
      <div class="md-row">
        <button type="submit" class="md-btn primary" disabled={busy()}>
          {busy() ? translate('q_creating') : createdId() ? translate('q_upload_again') : translate('q_create')}
        </button>
        <Show when={createdId()} fallback={<button type="button" class="md-btn quiet" disabled={busy()} onClick={() => props.onClose()}>{translate('btn_cancel')}</button>}>
          {id => <button type="button" class="md-btn quiet" disabled={busy()} onClick={() => { props.onClose(); props.onSaved(id()) }}>{translate('q_open_without')}</button>}
        </Show>
      </div>
    </form>
  )
}
