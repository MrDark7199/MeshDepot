import { For, Show, createMemo, createSignal } from 'solid-js'
import type { Setter } from 'solid-js'
import { api } from '../services/api'
import { formatDate } from '../utils/datetime'
import { is3dFile } from '../utils/meshTools'
import { formatBytes } from '../utils/format'
import { diffVersions, diffSummary, type DiffRow } from '../utils/versionDiff'
import { lowerExt } from '../constants/fileFormats'
import { Icon } from '../components/Icon'
import { Menu } from '../design/Menu'
import type { MenuGroup } from '../design/Menu'
import { useTheme } from '../ThemeContext'
import { isNarrow } from '../hooks/useNarrow'
import type { DesignFile, DesignFileEntry, GcodeMeta } from '../types'
import type { DesignPageProps } from '../components/DesignPage'

export interface DesignFilesTabDeps {
  props: DesignPageProps
  translate: (key: any, params?: any) => string
  lang: () => string
  fileVersions: () => DesignFile[]
  /** The version in use: its files are the ones shown first. */
  currentVersion: () => DesignFile | null
  isLoadingFiles: () => boolean
  openUploadVersion: () => void
  openPrints: () => void
  /** The file the slicer button hands over. */
  slicerEntryId: () => number | null
  /** The file on screen in the workspace, and how another is put there. */
  stagedEntryId: () => number | null
  stageEntry?: (fileVersionId: number, entry: DesignFileEntry) => void
  expandedVersionIds: () => Set<number>
  setExpandedVersionIds: Setter<Set<number>>
  /** The folders that are open. All of them start folded. */
  openFolders: () => Set<string>
  setOpenFolders: Setter<Set<string>>
  openAddFiles: (fileVersionId: number) => void
  /** Opens the 3D viewer with both fassungen of one file in it. */
  compareInViewer: (olderVersionId: number, olderEntry: DesignFileEntry,
                    newerVersionId: number, newerEntry: DesignFileEntry) => void
  /** Asks for a name and creates the folder in that version. */
  openNewFolder: (fileVersionId: number) => void
  /** Asks for a new name for a folder that is already there. */
  openRenameFolder: (fileVersionId: number, folder: string) => void
  /** Puts one file into a folder of its version, "" for the version's root. The
   *  order, when given, is that folder's files as they should read afterwards. */
  moveEntryToFolder: (fileVersionId: number, entryId: number, folder: string, order?: number[]) => void
  /** Arranges one folder's files, nothing changing folder. */
  reorderEntries: (fileVersionId: number, entryIds: number[]) => void
  /** Asks what should happen to the folder and the files it holds. */
  askDeleteFolder: (fileVersionId: number, folder: string, fileCount: number) => void
  deleteFileEntry: (fileVersionId: number, entry: DesignFileEntry) => void
  setConfirmDeleteFileId: Setter<number | null>
  showEntryInViewer: (fileVersionId: number, entry: DesignFileEntry) => void
  isGcodeFile: (name: string) => boolean
  isResinFile: (name: string) => boolean
  isResinViewable: (name: string) => boolean
  gcodeSummary: (meta: GcodeMeta) => string
}

/** "3 files, 1.2 MB" for one version. */
export function versionSummary(version: DesignFile, translate: DesignFilesTabDeps['translate']) {
  const count = version.entries?.length ?? version.file_count ?? 0
  const bytes = (version.entries || []).reduce((sum, entry) => sum + (entry.size_bytes || 0), 0) || version.size_bytes || 0
  const files = count === 1 ? translate('dsgn_file_one') : translate('dsgn_file_many', { count })
  return { files, size: bytes > 0 ? formatBytes(bytes) : '' }
}

const versionNote = (version: DesignFile, translate: DesignFilesTabDeps['translate']) =>
  version.notes === 'Downloaded' ? translate('file_version_note_downloaded') : version.notes

/** What can be done to one version, for the menu beside it. */
function versionMenu(deps: DesignFilesTabDeps, version: DesignFile): MenuGroup[] {
  const { props, translate, openAddFiles, openNewFolder, setConfirmDeleteFileId } = deps
  return [
    { items: [
      { label: translate('dsgn_download_zip'), icon: 'download', onSelect: () => { window.location.href = api.downloadUrl(props.designId, version.id) } },
      ...(props.isReadOnly ? [] : [
        { label: translate('dsgn_add_files'), icon: 'plus' as const, onSelect: () => openAddFiles(version.id) },
        { label: translate('btn_new_folder'), icon: 'folder' as const, onSelect: () => openNewFolder(version.id) },
      ]),
    ] },
    { items: props.isReadOnly ? [] : [{ label: translate('dsgn_delete_version'), icon: 'trash', danger: true, onSelect: () => { setConfirmDeleteFileId(version.id) } }] },
  ]
}

/** The files of a design: the version in use first, the older ones folded away. */
export function designFiles(deps: DesignFilesTabDeps) {
  const { props, translate, lang, fileVersions, currentVersion, isLoadingFiles, openUploadVersion, openPrints,
    slicerEntryId, stagedEntryId, stageEntry, expandedVersionIds, setExpandedVersionIds, openFolders, setOpenFolders,
    openRenameFolder, moveEntryToFolder, reorderEntries, askDeleteFolder, deleteFileEntry,
    showEntryInViewer, isGcodeFile, isResinFile, isResinViewable, gcodeSummary } = deps
  const { layout } = useTheme()

  // The file being dragged, and the folder row under the pointer. Both are only
  // interesting while a drag is going on, so they live here rather than on the
  // page.
  const [draggedFile, setDraggedFile] = createSignal<{ versionId: number; entryId: number; from: string } | null>(null)
  const [dropTarget, setDropTarget] = createSignal('')
  // The gap the file would drop into: the row it is over and which side of it.
  // Null while the pointer is over a folder but not over any particular row,
  // which means "at the end".
  const [insertBefore, setInsertBefore] = createSignal<{ entryId: number; above: boolean } | null>(null)
  const folderKeyOf = (versionId: number, folder: string) => versionId + ':' + folder

  /** What a file is, in a line under its name. */
  const describe = (entry: DesignFileEntry) => [
    // A phone has no room for a column of sizes.
    ...(isNarrow() ? [formatBytes(entry.size_bytes)] : []),
    ...(entry.id === slicerEntryId() ? [translate('dsgn_opens_in_slicer')] : ['stl', 'obj'].includes(lowerExt(entry.filename)) ? [translate('dsgn_mesh')] : []),
    ...(isResinFile(entry.filename) ? [translate('label_resin')] : []),
    ...(entry.gcode_meta && gcodeSummary(entry.gcode_meta) ? [gcodeSummary(entry.gcode_meta)] : []),
  ].join(', ')

  const versionEntries = (fileVersion: DesignFile) => {
    const entries = fileVersion.entries || []
    // A folder with files follows from their relative_path; one that is
    // still empty comes from the server's own list. Both are shown, or a
    // folder just created would look as though nothing had happened.
    const inFolder: Record<string, DesignFileEntry[]> = { '': [] }
    for (const folder of fileVersion.folders ?? []) inFolder[folder] = []
    for (const entry of entries) {
      const relativePath = entry.relative_path || entry.filename
      const directory = relativePath.includes('/') ? relativePath.substring(0, relativePath.lastIndexOf('/')) : ''
      if (!inFolder[directory]) inFolder[directory] = []
      inFolder[directory].push(entry)
    }
    // '' sorts first, so the version's own files stay at the top.
    const folderKeys = Object.keys(inFolder).sort()
    const hasFolders = folderKeys.some(key => key !== '')
    // Everything below the folder, nested folders included: that is what
    // deleting it is about.
    const filesUnder = (folder: string) =>
      entries.filter(entry => (entry.relative_path || entry.filename).startsWith(folder + '/')).length

    // The same folder counts too: dropping a file back into it is
    // how it is sorted.
    const canDropInto = (folder: string) => {
      const dragged = draggedFile()
      return !!dragged && dragged.versionId === fileVersion.id
    }
    const dragOver = (folder: string) => (event: DragEvent) => {
      if (!canDropInto(folder)) return
      // Without this the browser refuses the drop and the file
      // springs back, which is what "nothing happens" looks like.
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      setDropTarget(folderKeyOf(fileVersion.id, folder))
      // Over the group but not over a row: the end of the folder.
      if (event.target === event.currentTarget) setInsertBefore(null)
    }
    const dragLeave = (folder: string) => (event: DragEvent) => {
      // Moving onto a child of the group fires a leave on the group
      // itself; only a pointer that really left it counts.
      const related = event.relatedTarget as Node | null
      if (related && (event.currentTarget as HTMLElement).contains(related)) return
      setInsertBefore(null)
      setDropTarget(current => current === folderKeyOf(fileVersion.id, folder) ? '' : current)
    }
    /**
     * The folder's files in the order they would read after the
     * drop: the dragged one taken out, then put back where the
     * line is showing - or at the end when it is over no row.
     */
    const orderAfterDrop = (folder: string, draggedId: number) => {
      const ids = inFolder[folder].map(entry => entry.id).filter(id => id !== draggedId)
      const gap = insertBefore()
      if (!gap) return [...ids, draggedId]
      const index = ids.indexOf(gap.entryId)
      if (index < 0) return [...ids, draggedId]
      ids.splice(gap.above ? index : index + 1, 0, draggedId)
      return ids
    }
    const drop = (folder: string) => (event: DragEvent) => {
      if (!canDropInto(folder)) return
      event.preventDefault()
      const dragged = draggedFile()!
      const order = orderAfterDrop(folder, dragged.entryId)
      setDraggedFile(null)
      setDropTarget('')
      setInsertBefore(null)
      if (dragged.from === folder) reorderEntries(fileVersion.id, order)
      else moveEntryToFolder(fileVersion.id, dragged.entryId, folder, order)
    }
    const isDropTarget = (folder: string) => dropTarget() === folderKeyOf(fileVersion.id, folder)


    const viewable = (entry: DesignFileEntry) => is3dFile(entry.filename) || isGcodeFile(entry.filename) || isResinViewable(entry.filename)
    const viewTitle = (entry: DesignFileEntry) => translate(isGcodeFile(entry.filename) ? 'btn_view_gcode' : 'dsgn_view_3d')
    // Middle click opens the viewer in a tab of its own, as on a link.
    const openInTab = (event: MouseEvent, entry: DesignFileEntry) => {
      if (event.button !== 1) return
      event.preventDefault()
      window.open(`${window.location.pathname}?design=${props.designId}&viewer=${fileVersion.id}-${entry.id}`, '_blank', 'noopener')
    }
    const holdMiddle = (event: MouseEvent) => { if (event.button === 1) event.preventDefault() }

    const fileMenu = (entry: DesignFileEntry, folder: string): MenuGroup[] => [
      { items: viewable(entry) ? [{ label: viewTitle(entry), icon: 'cube', onSelect: () => showEntryInViewer(fileVersion.id, entry) }] : [] },
      // The same as dragging it there, for a touch screen and the keyboard.
      { items: props.isReadOnly ? [] : folderKeys.filter(key => key !== folder).map(key => ({
        label: translate('dsgn_move_to', { folder: key || translate('label_main_folder') }), icon: 'folder' as const,
        onSelect: () => moveEntryToFolder(fileVersion.id, entry.id, key),
      })) },
      // Every file of an own design is deletable. Restricting this to printer
      // formats left models (stl, 3mf, obj) in place with no way to remove them.
      { items: props.isReadOnly ? [] : [{ label: translate('btn_delete'), icon: 'trash', danger: true, onSelect: () => deleteFileEntry(fileVersion.id, entry) }] },
    ]

    const row = (entry: DesignFileEntry, folder: string) => (
      <li class="md-file" draggable={!props.isReadOnly} title={!props.isReadOnly && hasFolders ? translate('files_drag_hint') : undefined}
        classList={{
          nested: folder !== '', dragged: draggedFile()?.entryId === entry.id, staged: stagedEntryId() === entry.id,
          // The line showing where it would land, above or below this row.
          'gap-above': insertBefore()?.entryId === entry.id && insertBefore()!.above,
          'gap-below': insertBefore()?.entryId === entry.id && !insertBefore()!.above,
        }}
        onDragStart={event => {
          setDraggedFile({ versionId: fileVersion.id, entryId: entry.id, from: folder })
          event.dataTransfer?.setData('text/plain', entry.filename)
          if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
        }}
        onDragEnd={() => { setDraggedFile(null); setDropTarget(''); setInsertBefore(null) }}
        onDragOver={event => {
          if (!canDropInto(folder) || draggedFile()?.entryId === entry.id) return
          // Which half of the row the pointer is in decides whether the file
          // lands above it or below it.
          const box = event.currentTarget.getBoundingClientRect()
          setInsertBefore({ entryId: entry.id, above: event.clientY < box.top + box.height / 2 })
        }}>
        <Icon name={is3dFile(entry.filename) || isResinFile(entry.filename) ? 'cube' : 'file'} size={20} />
        <span class="md-file-name">
          <Show when={viewable(entry)} fallback={<span class="md-ellipsis" title={entry.filename}>{entry.filename}</span>}>
            <button class="md-ellipsis" title={entry.filename} onMouseDown={holdMiddle} onAuxClick={event => openInTab(event, entry)}
              onClick={() => (stageEntry ?? showEntryInViewer)(fileVersion.id, entry)}>{entry.filename}</button>
          </Show>
          <Show when={describe(entry)}><small class="md-ellipsis">{describe(entry)}</small></Show>
        </span>
        <span class="md-file-size">{formatBytes(entry.size_bytes)}</span>
        <Show when={viewable(entry)}>
          <button class="md-btn small md-file-view" title={viewTitle(entry)} onMouseDown={holdMiddle} onAuxClick={event => openInTab(event, entry)}
            onClick={() => showEntryInViewer(fileVersion.id, entry)}><Icon name="cube" size={16} />{translate('dsgn_view')}</button>
        </Show>
        <a class="md-btn icon small md-file-get" href={api.entryUrl(props.designId, fileVersion.id, entry.id)} download={entry.filename} draggable={false}
          title={translate('btn_download')} aria-label={`${translate('btn_download')}: ${entry.filename}`}><Icon name="download" size={16} /><span>{translate('btn_download')}</span></a>
        <Show when={fileMenu(entry, folder).some(group => group.items.length)}>
          <Menu class="md-btn icon small quiet" label={`${translate('dsgn_more')}: ${entry.filename}`} groups={() => fileMenu(entry, folder)}><Icon name="more" size={16} /></Menu>
        </Show>
      </li>
    )

    const isFolded = (folder: string) => !openFolders().has(folderKeyOf(fileVersion.id, folder))
    const toggleFolder = (folder: string) => setOpenFolders(currentSet => {
      const key = folderKeyOf(fileVersion.id, folder)
      const nextSet = new Set(currentSet)
      if (nextSet.has(key)) nextSet.delete(key); else nextSet.add(key)
      return nextSet
    })

    return (
      <div class="md-files-list">
        <Show when={entries.length === 0 && !hasFolders}><p class="md-files-none">{translate('label_no_files_recorded')}</p></Show>
        <For each={folderKeys}>{folder => (
          <div class="md-folder" classList={{ over: isDropTarget(folder) }} onDragOver={dragOver(folder)} onDragLeave={dragLeave(folder)} onDrop={drop(folder)}>
            {/* The root gets a row of its own as soon as there are folders: without
                one there is nowhere to drop a file to get it out of a folder again.
                A version with no folders has none. */}
            <Show when={folder !== ''} fallback={<Show when={hasFolders}><div class="md-folder-head"><Icon name="folder" size={16} />{translate('label_main_folder')}</div></Show>}>
              <div class="md-folder-head">
                <button aria-expanded={!isFolded(folder)} onClick={() => toggleFolder(folder)}>
                  <Icon name={isFolded(folder) ? 'chevronRight' : 'chevronDown'} size={16} /><Icon name="folder" size={16} /><span class="md-ellipsis">{folder}</span>
                </button>
                <Show when={!props.isReadOnly}>
                  <Menu class="md-btn icon small quiet" label={`${translate('dsgn_more')}: ${folder}`} groups={() => [{ items: [
                    { label: translate('dsgn_rename_folder'), icon: 'edit', onSelect: () => openRenameFolder(fileVersion.id, folder) },
                    { label: translate('btn_delete_folder'), icon: 'trash', danger: true, onSelect: () => askDeleteFolder(fileVersion.id, folder, filesUnder(folder)) },
                  ] }]}><Icon name="more" size={16} /></Menu>
                </Show>
              </div>
            </Show>
            <Show when={inFolder[folder].length === 0 && (folder !== '' ? !isFolded(folder) : hasFolders)}><p class="md-folder-empty">{translate('label_folder_empty')}</p></Show>
            <Show when={folder === '' || !isFolded(folder)}>
              <ul><For each={inFolder[folder]}>{entry => row(entry, folder)}</For></ul>
            </Show>
          </div>
        )}</For>
      </div>
    )
  }

  const olderVersions = () => fileVersions().filter(version => version.id !== currentVersion()?.id)
  // Gallery names the older versions in one line until they are asked for.
  const [olderShown, setOlderShown] = createSignal(false)
  const toggleVersion = (id: number) => setExpandedVersionIds(currentSet => {
    const nextSet = new Set(currentSet)
    if (nextSet.has(id)) nextSet.delete(id); else nextSet.add(id)
    return nextSet
  })

  return (
    <section class="md-design-files">
      <Show when={currentVersion()} fallback={
        <Show when={!isLoadingFiles()} fallback={<p class="md-muted" role="status">{translate('label_loading')}</p>}>
          <div class="md-design-files-head"><h2 class="md-h2">{translate('tab_files')}</h2></div>
          <div class="md-files-empty">
            <b>{translate('label_no_files')}</b>
            <Show when={!props.isReadOnly}>
              <p>{translate('dsgn_no_files_hint')}</p>
              <button class="md-btn" onClick={openUploadVersion}><Icon name="upload" size={16} />{translate('dsgn_upload_version')}</button>
            </Show>
          </div>
        </Show>
      }>
        <div class="md-design-files-head">
          <h2 class="md-h2">{layout() === 'workspace' ? translate('dsgn_version', { version: currentVersion()!.version }) : translate('tab_files')}</h2>
          <span class="md-muted">{[versionSummary(currentVersion()!, translate).files, versionSummary(currentVersion()!, translate).size].filter(Boolean).join(', ')}</span>
          <Show when={layout() === 'ink'}><button class="md-btn small prints" onClick={openPrints}>{translate('dsgn_prints')}</button></Show>
          <Show when={!props.isReadOnly && (layout() === 'refined' || layout() === 'ink')}>
            <button class="md-btn small new-version" onClick={openUploadVersion}><Show when={layout() !== 'ink'}><Icon name="upload" size={16} /></Show>{translate('dsgn_upload_version')}</button>
          </Show>
          <Menu class="md-btn icon small quiet" label={`${translate('dsgn_more')}: ${translate('dsgn_version', { version: currentVersion()!.version })}`} groups={() => versionMenu(deps, currentVersion()!)}><Icon name="more" size={16} /></Menu>
        </div>
        {/* Keyed: the rows are built once from what the version holds. */}
        <Show when={currentVersion()} keyed>{version => versionEntries(version)}</Show>

        <Show when={layout() === 'gallery' && olderVersions().length > 0 && !olderShown()}>
          <button class="md-design-link-button" onClick={() => setOlderShown(true)}>
            {olderVersions().length === 1 ? translate('dsgn_older_one') : translate('dsgn_older_many', { count: olderVersions().length })}
          </button>
        </Show>
        <Show when={layout() !== 'gallery' || olderShown()}>
          <For each={olderVersions()}>{version => (
            <div class="md-older">
              <div class="md-older-head">
                <button aria-expanded={expandedVersionIds().has(version.id)} onClick={() => toggleVersion(version.id)}>
                  <Icon name={expandedVersionIds().has(version.id) ? 'chevronDown' : 'chevronRight'} size={16} />
                  <span class="md-ellipsis">{[translate('dsgn_version', { version: version.version }), versionSummary(version, translate).files, formatDate(version.created_at, lang())].join(', ')}</span>
                </button>
                <Menu class="md-btn icon small quiet" label={`${translate('dsgn_more')}: ${translate('dsgn_version', { version: version.version })}`} groups={() => versionMenu(deps, version)}><Icon name="more" size={16} /></Menu>
              </div>
              <Show when={expandedVersionIds().has(version.id)}>{versionEntries(version)}</Show>
            </div>
          )}</For>
        </Show>
      </Show>
    </section>
  )
}

/** Every version with its note and date, and what differs between two of them. */
export function designVersions(deps: DesignFilesTabDeps) {
  const { props, translate, lang, fileVersions, currentVersion, compareInViewer } = deps

  // Which two versions are held against each other. Empty until asked for, so
  // the tab looks as it did for anybody not comparing anything.
  const [compareOpen, setCompareOpen] = createSignal(false)
  const [olderId, setOlderId] = createSignal<number | null>(null)
  const [newerId, setNewerId] = createSignal<number | null>(null)
  const versionById = (id: number | null) => fileVersions().find(version => version.id === id)

  // The versions newest first, as the list shows them; the two picks default to
  // the newest and the one before it, which is the comparison people mean.
  const openCompare = () => {
    const versions = fileVersions()
    if (versions.length >= 2) {
      setNewerId(current => current ?? versions[0].id)
      setOlderId(current => current ?? versions[1].id)
    }
    setCompareOpen(true)
  }

  const diffRows = createMemo<DiffRow[]>(() => {
    const older = versionById(olderId())
    const newer = versionById(newerId())
    if (!older || !newer || older.id === newer.id) return []
    return diffVersions(older, newer)
  })

  const signedSize = (bytes: number) => (bytes > 0 ? '+' : '') + formatBytes(Math.abs(bytes)).replace(/^/, bytes < 0 ? '-' : '')


  const versionPicker = (value: () => number | null, pick: (id: number) => void, label: string) => (
    <select class="md-input" aria-label={label} value={String(value() ?? '')} onChange={event => pick(parseInt(event.currentTarget.value, 10))}>
      <For each={fileVersions()}>{version => <option value={String(version.id)}>{translate('dsgn_version', { version: version.version })}</option>}</For>
    </select>
  )

  return (
    <section class="md-design-versions">
      <div class="md-design-files-head">
        <h2 class="md-h2">{translate('dsgn_versions')}</h2>
        {/* Only worth offering from the second version onwards, and folded away
            until it is asked for. */}
        <Show when={fileVersions().length > 1 && !compareOpen()}><button class="md-btn small" onClick={openCompare}>{translate('btn_compare_versions')}</button></Show>
      </div>

      <Show when={compareOpen()}>
        <div class="md-design-compare">
          <div class="md-row">
            {versionPicker(olderId, id => setOlderId(id), translate('compare_side_old'))}
            <Icon name="chevronRight" size={16} />
            {versionPicker(newerId, id => setNewerId(id), translate('compare_side_new'))}
            <button class="md-btn icon small quiet" onClick={() => setCompareOpen(false)} aria-label={translate('btn_close')}><Icon name="close" size={16} /></button>
          </div>
          <Show when={diffRows().length > 0} fallback={<p class="md-muted">{translate('compare_pick_two')}</p>}>
            <p class="md-muted">{(() => {
              const counts = diffSummary(diffRows())
              return translate('compare_summary').replace('{changed}', String(counts.changed)).replace('{added}', String(counts.added))
                .replace('{removed}', String(counts.removed)).replace('{same}', String(counts.same + counts.renamed))
            })()}</p>
            <ul>
              <For each={diffRows()}>{row => (
                <li class={row.status}>
                  <span class="status">{translate(`compare_status_${row.status}`)}</span>
                  <span class="md-ellipsis" title={row.filename}>{row.filename}<Show when={row.previousName}><small> ← {row.previousName}</small></Show></span>
                  <Show when={row.sizeDelta}><span class="md-muted">{signedSize(row.sizeDelta!)}</span></Show>
                  {/* Only a changed mesh is worth holding against its older self;
                      the rest have nothing to overlay. */}
                  <Show when={row.status === 'changed' && row.newer && row.older && is3dFile(row.filename)}>
                    <button class="md-btn small" onClick={() => compareInViewer(olderId()!, row.older!, newerId()!, row.newer!)}>{translate('compare_in_3d')}</button>
                  </Show>
                </li>
              )}</For>
            </ul>
          </Show>
        </div>
      </Show>

      <Show when={fileVersions().length > 0} fallback={<p class="md-muted">{translate('label_no_files')}</p>}>
        <ul class="md-versions">
          <For each={fileVersions()}>{version => (
            <li>
              <span class="md-version-name">
                <b>{translate('dsgn_version', { version: version.version })}</b>
                <Show when={version.id === currentVersion()?.id}><span class="md-in-use">{translate('dsgn_in_use')}</span></Show>
                <Show when={version.notes}><small>{versionNote(version, translate)}</small></Show>
              </span>
              <span class="md-muted">{versionSummary(version, translate).files}</span>
              <span class="md-muted">{formatDate(version.created_at, lang())}</span>
              <a class="md-btn small" href={api.downloadUrl(props.designId, version.id)}><Icon name="download" size={16} />{translate('btn_download')}</a>
              <Menu class="md-btn icon small quiet" label={`${translate('dsgn_more')}: ${translate('dsgn_version', { version: version.version })}`} groups={() => versionMenu(deps, version)}><Icon name="more" size={16} /></Menu>
            </li>
          )}</For>
        </ul>
      </Show>
    </section>
  )
}
