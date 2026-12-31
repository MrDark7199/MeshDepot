import { createSignal, createEffect, createMemo, mergeProps, onCleanup, Show, For, Switch, Match } from 'solid-js'
import { api } from '../services/api'
import { useAuth } from '../services/AuthContext'
import { useI18n } from '../i18n/index'
import { useTheme } from '../ThemeContext'
import { isNarrow } from '../hooks/useNarrow'
import { useUnsavedChanges } from '../utils/unsavedChanges'
import { StlViewerModal } from './StlViewer'
import { is3dFile } from '../utils/meshTools'
import { displayName, displayDescription } from '../utils/designText'
import { formatDate, formatDateTime } from '../utils/datetime'
import { UploadFilesModal } from './design/UploadFilesModal'
import { parseChoices } from '../utils/customFieldValue'
import { errorKey } from '../utils/errorMessage'
import type { CustomField, Design, DesignFile, DesignFileEntry, DesignID, Tag, Collection, GcodeMeta, ShareLink } from '../types'
import { platformLabel } from '../constants/platforms'
import { buildDescriptionFragment } from '../utils/description'
import { TAG_COLOR_PRESETS } from '../styles/formStyles'
import { GCODE_FORMATS, RESIN_FORMATS, RESIN_VIEWER_FORMATS, SLICER_FORMATS, lowerExt } from '../constants/fileFormats'
import { normalizeSourceUrl } from '../utils/sourceUrl'
import { formatBytes, formatPrintTime } from '../utils/format'
import { leadingPrintMeta } from '../utils/printMeta'
import { Icon } from './Icon'
import { SlicerButtons, slicerMenu, type SlicerTarget } from './SlicerButtons'
import { ErrorBox } from './ErrorBox'
import { Description } from '../design/Description'
import { Dialog } from '../design/Dialog'
import { Stars } from '../design/controls'
import { designActions, designBack, type DesignBreadcrumbDeps } from '../app/designBreadcrumb'
import { designSyncBanner, type DesignSyncBannerDeps } from '../app/designSyncBanner'
import { designFiles, designVersions, versionSummary, type DesignFilesTabDeps } from '../app/designFilesTab'
import { designSharePanel, type DesignShareTabDeps } from '../app/designShareTab'
import { designEditScreen, type DesignEditScreenDeps } from '../app/designEditScreen'
import '../design/design.css'

/** Where the workspace keeps whether a design opens on its photos or in 3D. */
const STAGE_KEY = 'meshdepot_design_stage'
/** Above this a model is only loaded when asked for: reading it takes seconds. */
const STAGE_AUTO_BYTES = 30 * 1024 * 1024

export interface DesignPageProps {
  designId:             DesignID
  onBack:               () => void
  showToast:            (message: string, variant?: string) => void
  allTags:              Tag[]
  allCollections:       Collection[]
  onTagsChanged:        () => void
  onCollectionsChanged: () => void
  onOpenCollection?:    (id: number) => void
  isReadOnly:           boolean
  initialEditMode?:     boolean
  onSync?:              (id: DesignID, name: string) => void
  syncTick?:            number
  syncStatus?:          string
  syncProgress?:        number
  syncStep?:            { step: string; cur: number; tot: number }
  syncError?:           string
}

/**
 * The design fields the detail view edits inline. Kept separate from `Design`
 * because the form normalizes nullable columns to '' and the hidden flag to
 * 0/1, which is what the PUT endpoint expects.
 */
export interface DesignEditForm {
  name: string
  description: string
  category: string
  license: string
  author: string
  source_url: string
  rating: number
  print_time_minutes: number | string
  notes: string
  is_hidden: number
}

/** Blank form used before a design has loaded. */
function emptyEditForm(): DesignEditForm {
  return { name: '', description: '', category: '', license: '', author: '', source_url: '', rating: 0, print_time_minutes: '', notes: '', is_hidden: 0 }
}

/** The form as the design stands on the server: nullable columns as '', the
 *  hidden flag as 0/1, which is what the PUT endpoint expects. */
function formFromDesign(loaded: Design): DesignEditForm {
  return {
    name:               loaded.name || '',
    description:        loaded.description || '',
    category:           loaded.category || '',
    license:            loaded.license || '',
    author:             loaded.author || '',
    source_url:         loaded.source_url || '',
    rating:             loaded.rating || 0,
    print_time_minutes: loaded.print_time_minutes || '',
    notes:              loaded.notes || '',
    is_hidden:          loaded.is_hidden ? 1 : 0,
  }
}

/**
 * The page of one design: photos, what can be done with it, its files, and
 * behind two tabs the print settings with the versions and what is shared.
 *
 * The four layouts put the same pieces in different places; each piece is
 * written once and placed at the end of this component. All mutations reload
 * the design from the API to keep the view in sync.
 */
export function DesignPage(input: DesignPageProps) {
  // The caller knows a shared design from its list. One opened by its link may
  // not be on the page that list holds, so the design itself is asked as well.
  const props = mergeProps(input, { get isReadOnly() { return !!input.isReadOnly || !!design()?.is_shared } })
  const { translate, lang, translateDesigns } = useI18n()
  const t = translate // Kurz-Alias, u. a. für die Fehler-Übersetzung in catch-Blöcken.
  const { user } = useAuth()
  const { layout } = useTheme()

  /**
   * Author line for the header. A design added by hand ("manual") has no real
   * foreign author field, so it shows the owner's own name. On a shared design
   * (isReadOnly) the stored author stays, or the viewer's name would appear in
   * place of the owner's.
   */
  const shownAuthor = () => {
    const d = design()
    if (!d) return ''
    if (d.source_platform === 'manual' && !props.isReadOnly) return user()?.name || ''
    return d.author || ''
  }

  const [design, setDesign] = createSignal<Design | null>(null)
  const [isLoading, setIsLoading] = createSignal(true)
  const [activeImageIndex, setActiveImageIndex] = createSignal(0)
  const [activeTab, setActiveTab] = createSignal<'details' | 'gcode' | 'share'>('details')
  const [fileVersions, setFileVersions] = createSignal<DesignFile[]>([])
  const [isLoadingFiles, setIsLoadingFiles] = createSignal(false)
  const [stlViewUrl, setStlViewUrl] = createSignal<string | null>(null)
  const [stlViewName, setStlViewName] = createSignal('')
  const [stlViewFilename, setStlViewFilename] = createSignal('')
  /** The open model is Z-up (a reconstructed resin mesh), so the viewer stands it upright. */
  const [stlViewZUp, setStlViewZUp] = createSignal(false)
  /** Version the viewer was opened from - where its split tool writes the parts back to. */
  const [stlViewVersionId, setStlViewVersionId] = createSignal<number | null>(null)
  /** The file on screen, to mark it among the others in the viewer's bar. */
  const [stlViewEntryId, setStlViewEntryId] = createSignal<number | null>(null)
  /** The older fassung the viewer holds against the one on screen, if any. */
  const [compareUrl, setCompareUrl] = createSignal<string | null>(null)
  const [compareLabel, setCompareLabel] = createSignal('')
  const [baseLabel, setBaseLabel] = createSignal('')
  /** When true, the detail view shows the canonical (untranslated) name/description. */
  const [showOriginal, setShowOriginal] = createSignal(false)

  /**
   * True when a translation is actually being shown - i.e. a translation for the
   * display language exists AND the user has design translation enabled. Drives the
   * "translated" badge and the per-design original/translation toggle.
   */
  const isTranslated = () => {
    const d = design()
    if (!d || !translateDesigns()) return false
    return displayName(d, lang(), true) !== d.name || displayDescription(d, lang(), true) !== (d.description || '')
  }
  /** Name to render, honouring the global preference and the per-design toggle. */
  const shownName = () => {
    const d = design()!
    return showOriginal() ? d.name : displayName(d, lang(), translateDesigns())
  }
  /** Description to render, honouring the global preference and the per-design toggle. */
  const shownDescription = () => {
    const d = design()!
    return showOriginal() ? (d.description || '') : displayDescription(d, lang(), translateDesigns())
  }

  /** The rendered description as a DOM fragment (see utils/description). */
  const descriptionFragment = (): DocumentFragment =>
    buildDescriptionFragment(shownDescription(), design()?.source_platform)

  const [isEditing, setIsEditing] = createSignal(false)
  const [editForm, setEditForm] = createSignal<DesignEditForm>(emptyEditForm())
  /**
   * Staged cover selection while editing: the design_image id the user picked
   * as new cover. Only applied to the server on save; `null` means unchanged.
   */
  const [pendingCoverId, setPendingCoverId] = createSignal<number | null>(null)
  /**
   * Gallery images staged for deletion while editing. Nothing is removed on the
   * server until the user clicks Save (see {@link saveDesign}); until then the
   * thumbnail stays visible but marked, and the deletion can be undone.
   */
  const [pendingDeleteImageIds, setPendingDeleteImageIds] = createSignal<number[]>([])
  const isStagedDelete = (id: number) => pendingDeleteImageIds().includes(id)
  /** Stages/unstages a gallery image for deletion (applied on Save). */
  const toggleDeleteImage = (id: number) => {
    setPendingDeleteImageIds(ids => ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id])
    if (pendingCoverId() === id) setPendingCoverId(null) // can't keep a to-be-deleted image as cover
  }
  const [isSaving, setIsSaving] = createSignal(false)
  const [errorMessage, setErrorMessage] = createSignal('')
  const { resetDirty, guardClose, setShouldBlock } = useUnsavedChanges(translate('confirm_discard_changes'))
  let editSnapshot = ''
  let initialEditModeDone = false

  const editState = () => JSON.stringify({ form: editForm(), tags: selectedTagIds(), cols: designCollectionIds(), cover: pendingCoverId(), del: pendingDeleteImageIds(), fields: customValues(), added: pendingImages().length })

  const customFields = () => (design()?.custom_fields ?? []) as CustomField[]

  // What the lists looked like before the form touched them. Cancel puts them
  // back: the detail view reads the same signals, so a tag added and then
  // dropped would otherwise keep showing there.
  let tagsBeforeEdit: Tag[] = []
  let collectionsBeforeEdit: Collection[] = []

  const enterEditMode = () => {
    setCustomValues(Object.fromEntries(customFields()
      .filter(field => field.present)
      .map(field => [String(field.id), field.value ?? ''])))
    setPendingCoverId(null)
    setPendingDeleteImageIds([])
    clearPendingImages()
    setErrorMessage('')
    tagsBeforeEdit = selectedTags()
    collectionsBeforeEdit = selectedCollections()
    editSnapshot = editState()
    setShouldBlock(() => editState() !== editSnapshot)
    setIsEditing(true)
  }

  /**
   * Leaves the form and drops what it staged. A save passes false: what was
   * staged is the server's state by then, and the reload that follows brings it
   * back with real ids.
   */
  const exitEditMode = (restoreStaged = true) => {
    resetDirty()
    setPendingCoverId(null)
    setPendingDeleteImageIds([])
    clearPendingImages()
    if (restoreStaged) {
      // The typed fields go back as well. Without this a name, a note or the
      // visibility switch kept the abandoned value and stood there again the
      // next time the screen was opened, looking saved.
      const loaded = design()
      if (loaded) setEditForm(formFromDesign(loaded))
      setSelectedTags(tagsBeforeEdit)
      setSelectedCollections(collectionsBeforeEdit)
    }
    // The error box belongs to the form that was abandoned. It is shown on the
    // detail view as well, where "Please enter a name." stood over a design
    // that has one.
    setErrorMessage('')
    setIsEditing(false)
  }

  // Photos picked but never saved are only in memory; their preview URLs are
  // released rather than left behind.
  onCleanup(() => clearPendingImages())

  const [confirmDelete, setConfirmDelete] = createSignal(false)
  const [isDeleting, setIsDeleting] = createSignal(false)
  // Preselected: a design deleted on purpose is one the user does not want
  // back, and the sync would otherwise hand it over again on its next run.
  // Off by default. Excluding a design from the sync outlives the deletion - the
  // platform keeps it and MeshDepot deliberately does not fetch it again - and a
  // lasting decision should be taken on purpose, not by leaving a switch alone.
  const [excludeFromSync, setExcludeFromSync] = createSignal(false)

  // syncTick: reload design+files when a background sync finishes
  createEffect(() => {
    const tick = props.syncTick
    if (tick && tick > 0) { loadDesign(); loadFiles() }
  })

  const [confirmDeleteFileId, setConfirmDeleteFileId] = createSignal<number | null>(null)
  const [uploadVersionOpen, setUploadVersionOpen] = createSignal(false)
  // The fields this design carries while editing, keyed by field id as a string -
  // which is how they travel to the server as well. A field missing from here is
  // taken off the design; that is why it is the complete set rather than a patch.
  const [customValues, setCustomValues] = createSignal<Record<string, string>>({})
  const [addFilesToVersionId, setAddFilesToVersionId] = createSignal<number | null>(null)
  /**
   * The folder dialog: which version it is for, the name being typed, and - when
   * a folder is being renamed rather than made - the one it is about.
   */
  const [folderDialog, setFolderDialog] = createSignal<{ versionId: number; renaming?: string } | null>(null)
  const [folderName, setFolderName] = createSignal('')
  /** The folder waiting for the delete dialog, with what is in it. */
  const [folderToDelete, setFolderToDelete] =
    createSignal<{ versionId: number; folder: string; fileCount: number } | null>(null)
  /** Where the files of the "+ Files" dialog should land. */
  const [uploadFolder, setUploadFolder] = createSignal('')
  const [pendingFileEntryDelete, setPendingFileEntryDelete] =
    createSignal<{ fileVersionId: number; entry: DesignFileEntry } | null>(null)

  const [openFolders, setOpenFolders] = createSignal<Set<string>>(new Set())
  // Which file-version cards are expanded. Newest (current) is expanded by default.
  const [expandedVersionIds, setExpandedVersionIds] = createSignal<Set<number>>(new Set())

  const [isUploadingImage, setIsUploadingImage] = createSignal(false)

  /**
   * Photos picked on the edit screen. They are kept as files with a preview URL
   * and only sent when Save is pressed, so leaving the screen takes them with
   * it instead of leaving them in the gallery.
   */
  // Each carries a provisional id, negative like a new tag's, so it can be
  // picked as the cover before it exists: the save maps that id to the row the
  // upload creates. Without it a freshly added design - which has no stored
  // image at all - offered no way to say which picture is the cover.
  const [pendingImages, setPendingImages] = createSignal<{ key: number; file: File; url: string }[]>([])
  const addPendingImages = (files: FileList | File[]) => {
    const picked = Array.from(files).filter(file => file.type.startsWith('image/'))
    if (picked.length === 0) return
    setPendingImages(current => [...current,
      ...picked.map(file => ({ key: takeProvisionalId(), file, url: URL.createObjectURL(file) }))])
  }
  const removePendingImage = (index: number) => setPendingImages(current => {
    const dropped = current[index]
    URL.revokeObjectURL(dropped.url)
    // A picture that is going away cannot stay the chosen cover.
    if (pendingCoverId() === dropped.key) setPendingCoverId(null)
    return current.filter((_, position) => position !== index)
  })
  const clearPendingImages = () => {
    for (const picked of pendingImages()) URL.revokeObjectURL(picked.url)
    setPendingImages([])
  }

  /**
   * Ids a tag or collection the user invented while editing carries until Save
   * creates it. Negative, so a real id is never mistaken for one.
   */
  let lastProvisionalId = 0
  const takeProvisionalId = () => --lastProvisionalId

  // Tags as a select2-style combobox: the picked ones are held as full objects
  // (chips), and matches are searched on the server rather than loaded up front.
  const [selectedTags, setSelectedTags] = createSignal<Tag[]>([])
  const selectedTagIds = () => selectedTags().map(t => t.id)
  const [tagQuery, setTagQuery] = createSignal('')
  const [tagResults, setTagResults] = createSignal<Tag[]>([])
  const [tagOpen, setTagOpen] = createSignal(false)
  const [newTagColor, setNewTagColor] = createSignal(TAG_COLOR_PRESETS[0])

  const notSelected = (t: Tag) => !selectedTagIds().includes(t.id)
  const addSelectedTag = (t: Tag) => {
    if (notSelected(t)) setSelectedTags(ts => [...ts, t])
    setTagQuery(''); setTagResults([]); setTagOpen(false)
  }
  const removeSelectedTag = (id: number) => setSelectedTags(ts => ts.filter(t => t.id !== id))
  const runTagSearch = async (v: string) => {
    try { const r = await api.searchTags(v.trim()) as { data: Tag[] }; setTagResults(r.data || []) }
    catch { setTagResults([]) }
  }
  let tagSearchTimer: ReturnType<typeof setTimeout>
  const onTagInput = (v: string) => {
    setTagQuery(v); setTagOpen(true)
    clearTimeout(tagSearchTimer)
    tagSearchTimer = setTimeout(() => runTagSearch(v), 200)
  }
  // Only offer the create row when the input is not an exact name match.
  const showCreateTag = () => {
    const q = tagQuery().trim().toLowerCase()
    return q !== '' && !tagResults().some(t => t.name.toLowerCase() === q) && !selectedTags().some(t => t.name.toLowerCase() === q)
  }
  const onTagKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      const avail = tagResults().filter(notSelected)
      if (avail.length > 0) addSelectedTag(avail[0])
      else if (tagQuery().trim()) createNewTag()
    } else if (e.key === 'Escape') { setTagOpen(false) }
  }

  // Collections as the same select2-style combobox: the picks are full objects
  // (chips), and the dropdown filters props.allCollections on the client.
  const [selectedCollections, setSelectedCollections] = createSignal<Collection[]>([])
  const designCollectionIds = () => selectedCollections().map(c => c.id)
  const [colQuery, setColQuery] = createSignal('')
  const [colOpen, setColOpen] = createSignal(false)
  // The picker offers hidden collections too, so a design can still be put into
  // one. The read-only view further down keeps hiding them (it intersects
  // props.allCollections, which never contains hidden ones).
  const [pickerCollections, setPickerCollections] = createSignal<Collection[]>([])
  /** The collections the server has this design in - what the staged list is
   *  compared against when saving. */
  const [savedCollectionIds, setSavedCollectionIds] = createSignal<number[]>([])

  const notColSelected = (c: Collection) => !designCollectionIds().includes(c.id)
  const colResults = () => {
    const q = colQuery().trim().toLowerCase()
    return pickerCollections().filter(c => notColSelected(c) && (q === '' || c.name.toLowerCase().includes(q)))
  }
  // Only offer the create row when the input is not an exact name match (hidden
  // collections included, since the backend rejects a duplicate name).
  const showCreateCol = () => {
    const q = colQuery().trim().toLowerCase()
    return q !== '' && !pickerCollections().some(c => c.name.toLowerCase() === q)
      && !selectedCollections().some(c => c.name.toLowerCase() === q)
  }
  const onColKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      const avail = colResults()
      if (avail.length > 0) addCollectionSel(avail[0])
      else if (colQuery().trim()) createNewCollection()
    } else if (e.key === 'Escape') { setColOpen(false) }
  }

  const [shareEmailInput, setShareEmailInput] = createSignal('')
  /** Recipients picked but not shared yet - the dialog collects them before one
   *  request goes out, so sharing with five people is one action, not five. */
  const [sharePicked, setSharePicked] = createSignal<{id:string,name:string,email:string}[]>([])
  const [shareUserSuggestions, setShareUserSuggestions] = createSignal<{id:string,name:string,email:string}[]>([])

  /** Whether the recipient dropdown is open (opens on click, like a select2). */
  const [shareOpen, setShareOpen] = createSignal(false)

  // Links that hand the design to someone without an account.
  const [shareLinks, setShareLinks] = createSignal<ShareLink[]>([])
  // Days rather than a fixed list: an owner knows how long they want the link to
  // last better than a dropdown does. Empty or 0 means it never expires.
  const [linkDays, setLinkDays] = createSignal('7')
  const [creatingLink, setCreatingLink] = createSignal(false)
  const [copiedToken, setCopiedToken] = createSignal('')

  const loadShareLinks = () => {
    if (props.isReadOnly) return
    api.getShareLinks(props.designId)
      .then(response => setShareLinks(response.data || []))
      .catch(() => {})
  }

  const createShareLink = async () => {
    setCreatingLink(true)
    try {
      await api.createShareLink(props.designId, Math.max(0, parseInt(linkDays(), 10) || 0) * 24)
      loadShareLinks()
      props.showToast(translate('share_link_created'))
    } catch (failure: unknown) {
      props.showToast(t(errorKey(failure)), 'error')
    } finally { setCreatingLink(false) }
  }

  const deleteShareLink = async (linkId: number) => {
    try {
      await api.deleteShareLink(props.designId, linkId)
      loadShareLinks()
      props.showToast(translate('share_link_revoked'))
    } catch (failure: unknown) {
      props.showToast(t(errorKey(failure)), 'error')
    }
  }

  const copyShareLink = async (token: string) => {
    const url = api.shareLinkUrl(token)
    try {
      await navigator.clipboard.writeText(url)
      setCopiedToken(token)
      setTimeout(() => setCopiedToken(current => current === token ? '' : current), 2000)
    } catch {
      // A browser without clipboard permission still has to hand the link over.
      window.prompt(translate('share_link_copy'), url)
    }
  }

  // Loaded when the tab or the dialog is opened rather than with the design: most visits never
  // look at it, and it is one request per design otherwise.
  const [shareDialogOpen, setShareDialogOpen] = createSignal(false)
  createEffect(() => { if (activeTab() === 'share' || shareDialogOpen()) loadShareLinks() })

  let shareSearchTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * Loads the pickable accounts. An empty query lists the first accounts rather
   * than nothing: the field opens its list on click, and a member who does not
   * know who else is on the server has no first letter to guess.
   */
  const loadShareUserSuggestions = (query: string) => {
    clearTimeout(shareSearchTimer)
    shareSearchTimer = setTimeout(async () => {
      try {
        const res = await api.searchUsers(query.trim()) as { data: {id:string,name:string,email:string}[] }
        // Neither the people it is already shared with nor the ones waiting in
        // the chips are worth suggesting again.
        const alreadyShared = new Set((design()?.shares || []).map(share => share.shared_with_email))
        const picked = new Set(sharePicked().map(user => user.id))
        setShareUserSuggestions((res.data || []).filter(u => !alreadyShared.has(u.email) && !picked.has(u.id)))
      } catch {}
    }, 200)
  }
  const [isSharing, setIsSharing] = createSignal(false)

  // File upload (multiple files allowed per version)
  const [uploadFileObject, setUploadFileObject] = createSignal<File[]>([])
  const [uploadVersion, setUploadVersion] = createSignal('')
  const [uploadNotes, setUploadNotes] = createSignal('')
  const [isUploading, setIsUploading] = createSignal(false)
  const [uploadError, setUploadError] = createSignal('')
  let fileInputRef: HTMLInputElement | undefined

  /** True for text g-code extensions (.gcode/.gco/.g) - the source of the print parameters. */
  const isGcodeFile = (name: string) => GCODE_FORMATS.includes(lowerExt(name))

  /** True for resin/MSLA slicer formats (.pwmx among others - see {@link RESIN_FORMATS}). */
  const isResinFile = (name: string) => RESIN_FORMATS.includes(lowerExt(name))

  /** True for resin files the server can turn back into a mesh - see {@link RESIN_VIEWER_FORMATS}. */
  const isResinViewable = (name: string) => RESIN_VIEWER_FORMATS.includes(lowerExt(name))

  /** Compact one-line summary of the print parameters for the file list. */
  const gcodeSummary = (m: GcodeMeta): string => {
    const parts: string[] = []
    if (m.layer_height != null) parts.push(`${m.layer_height} mm`)
    if (m.kind === 'resin') {
      if (m.exposure_time != null) parts.push(`${m.exposure_time} s`)
      if (m.print_time) parts.push(m.print_time)
      if (m.resin_volume != null) parts.push(`${m.resin_volume} ml`)
      return parts.join(', ')
    }
    if (m.nozzle_temp != null || m.bed_temp != null) parts.push(`${m.nozzle_temp ?? '–'}/${m.bed_temp ?? '–'} °C`)
    if (m.infill != null) parts.push(`${m.infill} % ${translate('label_infill').toLowerCase()}`)
    if (m.print_time) parts.push(m.print_time)
    if (m.filament_used_g != null) parts.push(`${m.filament_used_g} g`)
    return parts.join(', ')
  }

  /** Filament usage as text (weight and/or length), null when neither is known. */
  const filamentText = (m: GcodeMeta): string | null => {
    const p: string[] = []
    if (m.filament_used_g != null) p.push(`${m.filament_used_g} g`)
    if (m.filament_used_m != null) p.push(`${m.filament_used_m} m`)
    return p.length ? p.join(', ') : null
  }

  /** Suggestion for the next version: the highest existing number + 1.0, mirroring the backend. */
  const nextVersion = () => {
    const nums = fileVersions().map(v => parseFloat(v.version)).filter(n => !isNaN(n))
    return ((nums.length ? Math.max(...nums) : 0) + 1).toFixed(1)
  }

  /** All files of the current version that carry print parameters, sorted by name. */
  const currentPrintEntries = (): DesignFileEntry[] =>
    (currentVersion()?.entries || [])
      .filter(e => e.gcode_meta)
      .sort((a, b) => a.filename.localeCompare(b.filename))

  /**
   * Label/value tiles for the print settings tab.
   *
   * FDM and resin have almost no parameters in common, so the two processes get
   * their own field list; `kind` picks it. Empty values are dropped by the caller.
   */
  const printFields = (m: GcodeMeta): { label: string, value: string | null }[] => {
    if (m.kind === 'resin') {
      const resolution = m.resolution_x != null && m.resolution_y != null ? `${m.resolution_x} × ${m.resolution_y} px` : null
      const display = m.display_width != null && m.display_height != null ? `${m.display_width} × ${m.display_height} mm` : null
      return [
        { label: translate('label_layer_height'),          value: m.layer_height != null ? `${m.layer_height} mm` : null },
        { label: translate('label_exposure_time'),         value: m.exposure_time != null ? `${m.exposure_time} s` : null },
        { label: translate('label_bottom_exposure_time'),  value: m.bottom_exposure_time != null ? `${m.bottom_exposure_time} s` : null },
        { label: translate('label_bottom_layers'),         value: m.bottom_layers != null ? String(m.bottom_layers) : null },
        { label: translate('label_light_off_time'),        value: m.light_off_time != null ? `${m.light_off_time} s` : null },
        { label: translate('dsgn_print_time'),            value: m.print_time || null },
        { label: translate('label_layer_count'),           value: m.layer_count != null ? String(m.layer_count) : null },
        { label: translate('label_resin_volume'),          value: m.resin_volume != null ? `${m.resin_volume} ml` : null },
        { label: translate('label_resin_weight'),          value: m.resin_weight != null ? `${m.resin_weight} g` : null },
        { label: translate('label_resin_cost'),            value: m.resin_cost != null ? String(m.resin_cost) : null },
        { label: translate('label_lift_height'),           value: m.lift_height != null ? `${m.lift_height} mm` : null },
        { label: translate('label_lift_speed'),            value: m.lift_speed != null ? `${m.lift_speed} mm/min` : null },
        { label: translate('label_bottom_lift_height'),    value: m.bottom_lift_height != null ? `${m.bottom_lift_height} mm` : null },
        { label: translate('label_bottom_lift_speed'),     value: m.bottom_lift_speed != null ? `${m.bottom_lift_speed} mm/min` : null },
        { label: translate('label_retract_speed'),         value: m.retract_speed != null ? `${m.retract_speed} mm/min` : null },
        { label: translate('label_resolution'),            value: resolution },
        { label: translate('label_pixel_size'),            value: m.pixel_size != null ? `${m.pixel_size} µm` : null },
        { label: translate('label_display_size'),          value: display },
        { label: translate('label_anti_aliasing'),         value: m.anti_aliasing != null ? String(m.anti_aliasing) : null },
        { label: translate('label_material'),              value: m.material || null },
        { label: translate('label_printer'),               value: m.printer || null },
        { label: translate('label_slicer'),                value: m.slicer || null },
      ]
    }
    return [
      { label: translate('label_layer_height'),    value: m.layer_height != null ? `${m.layer_height} mm` : null },
      { label: translate('label_nozzle_temp'),     value: m.nozzle_temp != null ? `${m.nozzle_temp} °C` : null },
      { label: translate('label_bed_temp'),        value: m.bed_temp != null ? `${m.bed_temp} °C` : null },
      { label: translate('label_infill'),          value: m.infill != null ? `${m.infill} %` : null },
      { label: translate('dsgn_print_time'),      value: m.print_time || null },
      { label: translate('label_plates'),          value: m.plates != null ? String(m.plates) : null },
      { label: translate('label_filament_used'),   value: filamentText(m) },
      { label: translate('label_nozzle_diameter'), value: m.nozzle_diameter != null ? `${m.nozzle_diameter} mm` : null },
      { label: translate('label_filament_type'),   value: m.filament_type || null },
      { label: translate('label_printer'),         value: m.printer || null },
      { label: translate('label_slicer'),          value: m.slicer || null },
    ]
  }

  /**
   * Fetches the full design record and its collection memberships from the API,
   * then hydrates the edit form and tag/collection signals.
   */
  const loadDesign = async () => {
    // Reloading while the edit screen is open must leave it standing: uploading
    // an image reloads the design, and the spinner would tear the form down
    // mid-edit, form contents and scroll position with it.
    const quiet = isEditing()
    // The spinner is for the first load. A design already on screen is replaced in
    // place, or a photo taken in the viewer would tear that viewer down.
    const showSpinner = !quiet && !design()
    if (showSpinner) setIsLoading(true)
    try {
      const response = await api.getDesign(props.designId)
      const loaded = response.data
      setDesign(loaded)
      setShowOriginal(false)
      // For the same reason the form is only filled from the server when nobody
      // is typing into it - otherwise an image upload discards the edits.
      if (!quiet) {
        setEditForm(formFromDesign(loaded))
        setSelectedTags(loaded.tags || [])
      }
      const [colResponse, pickerResponse]: [any, any] = await Promise.all([
        api.getDesignCollections(props.designId, true),
        api.getCollections(true),
      ])
      if (!quiet) {
        setSelectedCollections(colResponse.data)
        setSavedCollectionIds((colResponse.data || []).map((collection: Collection) => collection.id))
      }
      setPickerCollections(pickerResponse.data || [])
      if (props.initialEditMode && !initialEditModeDone) { initialEditModeDone = true; enterEditMode() }
    } catch (failure: unknown) {
      // The server's own reason, not a blanket "not found": a rejected session
      // or a pending password change say what is wrong, and the page has to
      // repeat that instead of inventing a reason. Only the 404 is rephrased -
      // it is the same answer for a deleted design and for one that is no
      // longer shared (the server deliberately does not tell them apart), and
      // "Not found." on its own leaves the reader guessing which it was.
      const key = errorKey(failure, 'error.not_found')
      setDesign(null)
      setErrorMessage(key === 'error.not_found' ? translate('design_unavailable_hint') : t(key))
    } finally { if (showSpinner) setIsLoading(false) }
  }

  /**
   * Opens a file entry in the 3D viewer. A resin file (.pwmx) carries no
   * geometry, so what is loaded is the mesh the server rebuilt from the layer
   * stack, parsed as an STL (hence the "model.stl" format hint).
   */
  /**
   * Opens one file with its older fassung laid over it. Everything the viewer
   * does to a single model - splitting, measuring, photographing - is turned off
   * there; two models in one scene make those questions ambiguous.
   */
  const compareInViewer = (olderVersionId: number, olderEntry: DesignFileEntry,
                           newerVersionId: number, newerEntry: DesignFileEntry) => {
    const versionNumber = (id: number) => fileVersions().find(version => version.id === id)?.version ?? ''
    setCompareUrl(api.entryUrl(props.designId, olderVersionId, olderEntry.id))
    setCompareLabel('v' + versionNumber(olderVersionId))
    setBaseLabel('v' + versionNumber(newerVersionId))
    setStlViewFilename(newerEntry.filename)
    setStlViewName(newerEntry.filename)
    setStlViewZUp(false)
    setStlViewVersionId(newerVersionId)
    setStlViewEntryId(newerEntry.id)
    setStlViewUrl(api.entryUrl(props.designId, newerVersionId, newerEntry.id))
  }

  const viewerSource = (fileVersionId: number, entry: DesignFileEntry) => isResinFile(entry.filename)
    ? { url: api.pwmxMeshUrl(props.designId, fileVersionId, entry.id), filename: 'model.stl', zUp: true }
    : { url: api.entryUrl(props.designId, fileVersionId, entry.id), filename: entry.filename, zUp: false }

  const showEntryInViewer = (fileVersionId: number, entry: DesignFileEntry) => {
    const source = viewerSource(fileVersionId, entry)
    setCompareUrl(null)
    setStlViewFilename(source.filename)
    setStlViewZUp(source.zUp)
    setStlViewName(entry.filename)
    setStlViewVersionId(fileVersionId)
    setStlViewEntryId(entry.id)
    setStlViewUrl(source.url)
  }

  /** The files of the viewer's version it can show, for its title bar. */
  const viewerFiles = () => {
    const versionId = stlViewVersionId()
    if (compareUrl() || !versionId) return undefined
    return (fileVersions().find(version => version.id === versionId)?.entries ?? [])
      .filter(entry => is3dFile(entry.filename) || isGcodeFile(entry.filename) || isResinViewable(entry.filename))
      .map(entry => ({ name: entry.filename, active: entry.id === stlViewEntryId(), open: () => showEntryInViewer(versionId, entry) }))
  }

  /**
   * Deep link: ?viewer=<fileVersionId>-<entryId> opens the 3D viewer for that
   * file directly (used by middle-click on the "3D" button → new window).
   * Runs once after the first file load.
   */
  let viewerDeepLinkDone = false
  const openViewerFromUrl = (versions: DesignFile[]) => {
    if (viewerDeepLinkDone) return
    viewerDeepLinkDone = true
    const param = new URLSearchParams(window.location.search).get('viewer')
    if (!param) return
    const [fvId, entryId] = param.split('-').map(Number)
    const fileVersion = versions.find(v => v.id === fvId)
    const entry = fileVersion?.entries?.find(en => en.id === entryId)
    if (!fileVersion || !entry) return
    showEntryInViewer(fileVersion.id, entry)
  }

  /** Fetches all file versions for the design and updates `fileVersions`. */
  const loadFiles = () => {
    setIsLoadingFiles(true)
    api.getFiles(props.designId)
      .then((r: any) => {
        const versions: DesignFile[] = r.data || []
        setFileVersions(versions)
        // Prefill the version field with the suggestion while it is untouched.
        if (!uploadVersion().trim()) setUploadVersion(nextVersion())
        // The newest (current) version is expanded to begin with. What is open
        // stays open afterwards: every move of a file reloads the list, and
        // collapsing the card being worked in would close it under the hand.
        const newest = versions.find(v => v.is_current) || versions[0]
        setExpandedVersionIds(current => {
          const known = new Set(versions.map(version => version.id))
          const kept = new Set([...current].filter(id => known.has(id)))
          if (kept.size === 0 && newest) kept.add(newest.id)
          return kept
        })
        openViewerFromUrl(versions)
      })
      .catch(() => {})
      .finally(() => setIsLoadingFiles(false))
  }

  loadDesign()
  loadFiles()

  /** All gallery images: uploaded images OR cover_path fallback. */
  const galleryImages = () => {
    const currentDesign = design()
    if (!currentDesign) return []
    if (currentDesign.images && currentDesign.images.length > 0) return currentDesign.images
    if (currentDesign.cover_path) return [{ path: currentDesign.cover_path, id: 0, design_id: props.designId, sort_order: 0, is_cover: true }]
    return []
  }

  const currentImageUrl = () => {
    const imgs = galleryImages()
    if (!imgs.length) return null
    return api.coverUrl((imgs[activeImageIndex()] || imgs[0]).path)
  }

  /** Persisted cover image id (from the server's is_cover flag), or null. */
  const persistedCoverId = () => {
    const cover = (design()?.images || []).find(img => (img as any).is_cover)
    return cover ? (cover as any).id as number : null
  }
  /** Cover shown in the UI: the staged pick while editing, else the persisted one. */
  const effectiveCoverId = () => pendingCoverId() !== null ? pendingCoverId() : persistedCoverId()

  /** The most recent (current) file version. */
  const currentVersion = () => fileVersions().find(version => version.is_current) || fileVersions()[0] || null

  /** First 3D-previewable file entry in the current version. */
  const firstPreviewEntry = () => {
    const cv = currentVersion()
    return cv?.entries?.find(entry => is3dFile(entry.filename)) || null
  }

  /** The files of the current version a desktop slicer can open. */
  const slicerEntries = () => {
    const cv = currentVersion()
    if (!cv) return null
    const entries = (cv.entries || []).filter(entry => SLICER_FORMATS.includes(lowerExt(entry.filename)))
    return entries.length > 0 ? { fileVersionId: cv.id, entries } : null
  }

  // A project file comes with plates and settings, a mesh is the next best, and
  // g-code has already been sliced.
  const [pickedSlicerEntry, setPickedSlicerEntry] = createSignal<number | null>(null)
  const slicerRank = (name: string) => {
    const at = ['3mf', 'step', 'stp', 'stl', 'obj', 'amf'].indexOf(lowerExt(name))
    return at < 0 ? 9 : at
  }
  const slicerTarget = (): SlicerTarget | null => {
    const found = slicerEntries()
    if (!found) return null
    const picked = found.entries.find(entry => entry.id === pickedSlicerEntry())
      ?? found.entries.reduce((best, entry) => slicerRank(entry.filename) < slicerRank(best.filename) ? entry : best)
    return { designId: props.designId, ...found, selectedId: picked.id, onSelect: setPickedSlicerEntry }
  }

  // - Actions ---------------------------------

  /**
   * Persists the current edit form to the API, updates the design's tag
   * associations, and exits edit mode. Shows a toast on success.
   */
  const saveDesign = async () => {
    if (!editForm().name?.trim()) { setErrorMessage(translate('validation.name_required')); return }
    // Checked here as well as on the server, so a typo is answered at the field
    // instead of after a round trip.
    const sourceUrl = normalizeSourceUrl(editForm().source_url)
    if (sourceUrl === null) { setErrorMessage(translate('error.invalid_url')); return }
    setIsSaving(true); setErrorMessage('')
    try {
      await api.updateDesign(props.designId, { ...editForm(), source_url: sourceUrl, custom_values: customValues() })

      // Tags and collections the user invented exist only in the form until
      // here; they are created first, so the links below have real ids to use.
      const tagIds: number[] = []
      for (const tag of selectedTags()) {
        if (tag.id > 0) { tagIds.push(tag.id); continue }
        const created = await api.createTag({ name: tag.name, color: tag.color }) as { data: Tag }
        tagIds.push(created.data.id)
      }
      await api.setDesignTags(props.designId, tagIds)

      const collectionIds: number[] = []
      let collectionsChanged = false
      for (const collection of selectedCollections()) {
        if (collection.id > 0) { collectionIds.push(collection.id); continue }
        const created = await api.createCollection({ name: collection.name }) as { data: Collection }
        collectionIds.push(created.data.id)
        collectionsChanged = true
      }
      // Only the difference is written: the rest the design is already in.
      for (const id of collectionIds) {
        if (savedCollectionIds().includes(id)) continue
        await api.addToCollection(id, [props.designId])
        collectionsChanged = true
      }
      for (const id of savedCollectionIds()) {
        if (collectionIds.includes(id)) continue
        await api.removeFromCollection(id, props.designId)
        collectionsChanged = true
      }

      // Photos picked on the screen are sent only now, which is what lets
      // Cancel leave the gallery as it was. Each answer says which row it
      // created, so a cover chosen among them can be pointed at it below.
      const uploadedIds = new Map<number, number>()
      for (const picked of pendingImages()) {
        const formData = new FormData()
        formData.append('image', picked.file)
        const answer = await api.uploadImage(props.designId, formData) as { data?: { image_id?: number } }
        const newId = answer?.data?.image_id
        if (newId) uploadedIds.set(picked.key, newId)
      }

      // Staged image deletions (Galerie) - only now removed on the server.
      const toDelete = pendingDeleteImageIds()
      for (const id of toDelete) { try { await api.deleteImage(props.designId, id) } catch {} }
      if (toDelete.length) setActiveImageIndex(0)
      // Staged cover selection (Titelbild) - only now committed to the server.
      // A negative one names a picture from this same save, whose real id the
      // upload just handed back.
      const pendingCover = pendingCoverId()
      const coverId = pendingCover !== null && pendingCover < 0 ? uploadedIds.get(pendingCover) : pendingCover
      if (coverId) await api.setDesignImageCover(props.designId, coverId)
      props.showToast(translate('toast_design_saved'))
      props.onTagsChanged()
      if (collectionsChanged) props.onCollectionsChanged()
      exitEditMode(false)
      loadDesign()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'error.internal'
      setErrorMessage(t(message) !== message ? t(message) : message)
    } finally { setIsSaving(false) }
  }

  /**
   * Deletes the design via the API, shows a toast, and navigates back.
   */
  const deleteDesign = async () => {
    setIsDeleting(true)
    try {
      await api.deleteDesign(props.designId, excludeFromSync() && !!design()?.source_url)
      props.showToast(translate('toast_design_deleted'))
      props.onBack()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'error.internal'
      setErrorMessage(t(message) !== message ? t(message) : message)
      setIsDeleting(false)
    }
  }

  const startSyncStream = () => props.onSync?.(props.designId, design()?.name ?? '')

  /**
   * Uploads one or more image files to the design's gallery.
   * Iterates the array sequentially and shows a single toast with the total count.
   * Returns how many images actually made it through, so callers (the viewer photo) can tell a
   * failure apart from success instead of reporting success either way.
   */
  const uploadDesignImage = async (files: FileList | File[]): Promise<number> => {
    setIsUploadingImage(true)
    const fileArray = Array.from(files)
    let uploaded = 0
    for (const file of fileArray) {
      const formData = new FormData()
      formData.append('image', file)
      try {
        await api.uploadImage(props.designId, formData)
        uploaded++
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'error.internal'
        props.showToast(t(message) !== message ? t(message) : message, 'error')
      }
    }
    if (uploaded > 0) {
      props.showToast(uploaded === 1 ? translate('toast_image_uploaded') : translate('toast_images_uploaded', { count: uploaded }))
      loadDesign()
      // The first image becomes the cover server-side, so reload the overview.
      props.onTagsChanged()
    }
    setIsUploadingImage(false)
    return uploaded
  }


  /**
   * Stages a gallery image as the new cover. The change is only persisted when
   * the user clicks Save (see {@link saveDesign}); until then it's preview-only.
   */
  const stageCover = (imageId: number) => {
    setPendingCoverId(imageId)
  }

  /** Uploads the selected archive file as a new file version. */
  const uploadDesignFile = async (files?: File[]) => {
    if (files) setUploadFileObject(files)
    if (uploadFileObject().length === 0) { setUploadError(translate('validation.file_required')); return }
    const version = uploadVersion().trim()
    // Numbers only (a decimal is fine), and not a version that already exists.
    if (!/^\d+(\.\d+)?$/.test(version)) { setUploadError(t('error.version_invalid')); return }
    if (fileVersions().some(v => v.version === version)) { setUploadError(t('error.version_exists')); return }
    setIsUploading(true); setUploadError('')
    try {
      const formData = new FormData()
      for (const f of uploadFileObject()) formData.append('file', f)
      formData.append('version', version)
      if (uploadNotes().trim()) formData.append('notes', uploadNotes().trim())
      await api.uploadFile(props.designId, formData)
      props.showToast(translate('toast_file_uploaded'))
      setUploadFileObject([]); setUploadVersion(''); setUploadNotes('')
      if (fileInputRef) fileInputRef.value = ''
      setUploadVersionOpen(false)
      loadFiles() // belegt uploadVersion neu mit nextVersion()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'error.internal'
      setUploadError(t(message) !== message ? t(message) : message)
    } finally { setIsUploading(false) }
  }

  /** The folders of one version, for the pickers. */
  const foldersOfVersion = (fileVersionId: number | null) =>
    fileVersions().find(version => version.id === fileVersionId)?.folders ?? []

  /** Creates the folder, or renames the one the dialog was opened on. */
  const saveFolder = async () => {
    const dialog = folderDialog()
    const name = folderName().trim()
    if (!dialog || !name) return
    try {
      if (dialog.renaming) await api.renameFolder(props.designId, dialog.versionId, dialog.renaming, name)
      else await api.createFolder(props.designId, dialog.versionId, name)
      setFolderDialog(null)
      setFolderName('')
      loadFiles()
    } catch (failure: unknown) {
      props.showToast(t(errorKey(failure)), 'error')
    }
  }

  /**
   * Moves one file into a folder of its version - dropped there, usually. With
   * an order, the folder is also arranged the way it was dropped; the move runs
   * first, so the file is in that folder by the time the order is written.
   */
  const moveEntryToFolder = async (fileVersionId: number, entryId: number, folder: string, order?: number[]) => {
    try {
      await api.moveEntry(props.designId, fileVersionId, entryId, folder)
      if (order && order.length > 0) await api.reorderEntries(props.designId, fileVersionId, order)
      loadFiles()
    } catch (failure: unknown) {
      props.showToast(t(errorKey(failure)), 'error')
    }
  }

  /** Arranges one folder's files, without any of them changing folder. */
  const reorderEntries = async (fileVersionId: number, entryIds: number[]) => {
    try {
      await api.reorderEntries(props.designId, fileVersionId, entryIds)
      loadFiles()
    } catch (failure: unknown) {
      props.showToast(t(errorKey(failure)), 'error')
    }
  }

  /** Removes a folder, with or without what is in it - the dialog asks which. */
  const removeFolder = async (deleteFiles: boolean) => {
    const pending = folderToDelete()
    if (!pending) return
    setFolderToDelete(null)
    try {
      await api.deleteFolder(props.designId, pending.versionId, pending.folder, deleteFiles)
      loadFiles()
      if (deleteFiles) loadDesign()
    } catch (failure: unknown) {
      props.showToast(t(errorKey(failure)), 'error')
    }
  }

  /** Appends one or more files to an existing version. */
  const addFilesToVersion = async (fileVersionId: number, files: File[]) => {
    if (files.length === 0) return
    try {
      const formData = new FormData()
      for (const f of files) formData.append('file', f)
      if (uploadFolder().trim()) formData.append('folder', uploadFolder().trim())
      await api.addEntries(props.designId, fileVersionId, formData)
      props.showToast(translate('toast_file_uploaded'))
      setAddFilesToVersionId(null)
      loadFiles()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'error.internal'
      props.showToast(t(message) !== message ? t(message) : message, 'error')
    }
  }

  /** Asks first: the modal calls performFileEntryDelete once it is confirmed. */
  const deleteFileEntry = (fileVersionId: number, entry: DesignFileEntry) => {
    setPendingFileEntryDelete({ fileVersionId, entry })
  }

  const performFileEntryDelete = async (fileVersionId: number, entry: DesignFileEntry) => {
    setPendingFileEntryDelete(null)
    try {
      await api.deleteFileEntry(props.designId, fileVersionId, entry.id)
      props.showToast(translate('toast_file_deleted'))
      loadFiles()
      loadDesign()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'error.internal'
      props.showToast(t(message) !== message ? t(message) : message, 'error')
    }
  }

  /** Puts the design in a collection picked from the dropdown - staged, like
   *  everything else on the edit screen, and written when Save is pressed. */
  const addCollectionSel = (col: Collection) => {
    setColQuery(''); setColOpen(false)
    if (!notColSelected(col)) return
    setSelectedCollections(cs => [...cs, col])
  }

  /** Takes the design out of a collection (the chip's ×). Staged as well. */
  const removeCollectionSel = (id: number) => setSelectedCollections(cs => cs.filter(c => c.id !== id))

  /**
   * A collection named after what is in the search box. It does not exist yet:
   * it carries a provisional id until Save creates it, so cancelling leaves no
   * empty collection behind.
   */
  const createNewCollection = () => {
    const name = colQuery().trim()
    if (!name) return
    setSelectedCollections(cs => [...cs, { id: takeProvisionalId(), name }])
    setColQuery(''); setColOpen(false)
  }

  /**
   * Shares the design with a comma-separated list of email addresses.
   * Reloads the design after sharing to refresh the shares list.
   */
  const shareWithUsers = async () => {
    const recipients = sharePicked().map(user => user.email || user.name).filter(Boolean)
    if (!recipients.length) return
    setIsSharing(true)
    try {
      await api.shareDesign(props.designId, recipients)
      props.showToast(translate('toast_shared'))
      setSharePicked([])
      setShareEmailInput('')
      setShareUserSuggestions([])
      loadDesign()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'error.internal'
      props.showToast(t(message) !== message ? t(message) : message, 'error')
    } finally { setIsSharing(false) }
  }

  /** Adds a suggestion to the pending recipients (no duplicates). */
  const pickShareUser = (user: {id:string,name:string,email:string}) => {
    setSharePicked(current => current.some(picked => picked.id === user.id) ? current : [...current, user])
    setShareEmailInput('')
    setShareUserSuggestions(current => current.filter(entry => entry.id !== user.id))
  }

  const unshareUser = async (shareId: number) => {
    try { await api.unshareDesign(props.designId, shareId); props.showToast(translate('toast_unshared')); loadDesign() } catch {}
  }

  /**
   * A tag named after what is in the search box, in the chosen colour. Like a
   * new collection it is only promised here and created on save, so a tag typed
   * and then abandoned does not end up in the library.
   */
  const createNewTag = () => {
    const name = tagQuery().trim()
    if (!name) return
    addSelectedTag({ id: takeProvisionalId(), name, color: newTagColor() })
  }



  /** What the viewer hands back, written to the version it was opened from. The
   *  request has to throw on failure: that is the only way the viewer learns of it. */
  const saveViewerFiles = async (versionId: number | null, files: File[]) => {
    if (!versionId) throw new Error('no version')

    // Collisions are resolved here rather than in the viewer, because this
    // is the side that knows what the version already holds. A second run
    // of the split tool produces the same names as the first, and the
    // server rejects the whole batch on the first duplicate - so the parts
    // get the next free name instead of an error the user cannot act on.
    const taken = new Set(
      (fileVersions().find(version => version.id === versionId)?.entries ?? [])
        .map(entry => entry.filename.toLowerCase()),
    )
    const freeName = (filename: string) => {
      if (!taken.has(filename.toLowerCase())) { taken.add(filename.toLowerCase()); return filename }
      const dot = filename.lastIndexOf('.')
      const stem = dot > 0 ? filename.slice(0, dot) : filename
      const extension = dot > 0 ? filename.slice(dot) : ''
      for (let suffix = 2; ; suffix++) {
        const candidate = `${stem}-${suffix}${extension}`
        if (!taken.has(candidate.toLowerCase())) { taken.add(candidate.toLowerCase()); return candidate }
      }
    }

    const formData = new FormData()
    for (const file of files) formData.append('file', new File([file], freeName(file.name), { type: file.type }))
    await api.addEntries(props.designId, versionId, formData)
    props.showToast(translate('toast_file_uploaded'))
    loadFiles()
  }

  const saveViewerImage = async (name: string, blob: Blob) => {
    const uploaded = await uploadDesignImage([new File([blob], `${(name || 'modell').replace(/[^\w.-]+/g, '_')}-foto.png`, { type: 'image/png' })])
    // The upload helper swallows errors itself (toast); without re-raising, the viewer would
    // acknowledge a failure as "added".
    if (uploaded === 0) throw new Error('upload failed')
  }

  const saveNotes = async () => {
    const notes = editForm().notes
    try {
      // Updates the loaded design in place instead of calling loadDesign(): a
      // reload would fetch everything to apply a field we just sent ourselves.
      await api.updateDesign(props.designId, { notes })
      setDesign(current => (current ? { ...current, notes } : current))
      setNotesOpen(false)
      props.showToast(translate('toast_design_saved'))
    } catch (failure: unknown) {
      props.showToast(t(errorKey(failure)), 'error')
    }
  }
  const [notesOpen, setNotesOpen] = createSignal(false)
  const cancelNotes = () => { setEditForm(form => ({ ...form, notes: design()?.notes || '' })); setNotesOpen(false) }

  /** Shows one of the page's tabs from its top. */
  const openTab = (tab: 'details' | 'gcode' | 'share') => { setActiveTab(tab); window.scrollTo(0, 0) }

  // - The workspace's main surface: the photos, or a file in 3D - //
  const [stageMode, setStageMode] = createSignal<'photos' | '3d'>(localStorage.getItem(STAGE_KEY) === 'photos' ? 'photos' : '3d')
  const [stagePicked, setStagePicked] = createSignal<{ versionId: number; entryId: number } | null>(null)
  const chooseStage = (mode: 'photos' | '3d') => { localStorage.setItem(STAGE_KEY, mode); setStageMode(mode); setStageAsked(true) }
  const [stageAsked, setStageAsked] = createSignal(false)
  const stageFile = () => {
    const picked = stagePicked()
    const version = picked && fileVersions().find(candidate => candidate.id === picked.versionId)
    const entry = version?.entries?.find(candidate => candidate.id === picked!.entryId)
    if (version && entry) return { versionId: version.id, entry }
    const first = firstPreviewEntry()
    return first && currentVersion() ? { versionId: currentVersion()!.id, entry: first } : null
  }
  const stageIs3d = () => {
    const file = stageFile()
    if (layout() !== 'workspace' || isNarrow() || stageMode() !== '3d' || !file) return false
    return stageAsked() || (file.entry.size_bytes || 0) <= STAGE_AUTO_BYTES
  }
  /** Changes only when another file is on stage, so a reload of the list does not
   *  start the viewer over. */
  const stageKey = createMemo(() => {
    const file = stageIs3d() && !stlViewUrl() ? stageFile() : null
    return file ? `${file.versionId}-${file.entry.id}` : ''
  })

  const slicerGroups = () => { const target = slicerTarget(); return target ? slicerMenu(target, translate) : [] }
  const openUploadVersion = () => { setUploadError(''); setUploadVersionOpen(true) }

  const designBreadcrumbDeps: DesignBreadcrumbDeps = {
    props, translate, design, enterEditMode, openUploadVersion,
    openShare: () => setShareDialogOpen(true), openPrints: () => openTab('gcode'), slicers: slicerGroups,
    guardClose, setConfirmDelete, startSyncStream,
  }

  const designSyncBannerDeps: DesignSyncBannerDeps = { props, translate, design }

  const designFilesTabDeps: DesignFilesTabDeps = {
    props, translate, lang, fileVersions, currentVersion, isLoadingFiles, openUploadVersion,
    openPrints: () => openTab('gcode'),
    slicerEntryId: () => slicerTarget()?.selectedId ?? null,
    stagedEntryId: () => stageIs3d() ? stageFile()!.entry.id : null,
    // The workspace has the model on its main surface, so a click on a file puts
    // it there. Elsewhere it opens the viewer.
    get stageEntry() {
      return layout() === 'workspace' && !isNarrow()
        ? (versionId: number, entry: DesignFileEntry) => { setStagePicked({ versionId, entryId: entry.id }); chooseStage('3d') }
        : undefined
    },
    expandedVersionIds, setExpandedVersionIds, openFolders, setOpenFolders, deleteFileEntry, setConfirmDeleteFileId,
    openAddFiles: (fileVersionId: number) => { setUploadFolder(''); setAddFilesToVersionId(fileVersionId) },
    openNewFolder: (fileVersionId: number) => { setFolderName(''); setFolderDialog({ versionId: fileVersionId }) },
    // The field opens on the folder's own name, not on its path: renaming
    // leaves it where it stands.
    openRenameFolder: (fileVersionId: number, folder: string) => {
      setFolderName(folder.includes('/') ? folder.slice(folder.lastIndexOf('/') + 1) : folder)
      setFolderDialog({ versionId: fileVersionId, renaming: folder })
    },
    moveEntryToFolder,
    reorderEntries,
    askDeleteFolder: (fileVersionId: number, folder: string, fileCount: number) =>
      setFolderToDelete({ versionId: fileVersionId, folder, fileCount }),
    compareInViewer,
    showEntryInViewer, isGcodeFile, isResinFile, isResinViewable, gcodeSummary,
  }

  const designEditScreenDeps: DesignEditScreenDeps = {
    translate, shownName, editForm, setEditForm, errorMessage, isSaving, saveDesign,
    cancelEdit: () => guardClose(exitEditMode),
    galleryImages, effectiveCoverId, stageCover, isStagedDelete, toggleDeleteImage,
    pendingImages, addPendingImages, removePendingImage,
    selectedTags, notSelected, addSelectedTag, removeSelectedTag, tagQuery, onTagInput, runTagSearch,
    tagResults, tagOpen, setTagOpen, onTagKeyDown, showCreateTag, createNewTag,
    newTagColor, setNewTagColor,
    selectedCollections, colResults, addCollectionSel, removeCollectionSel, colQuery, setColQuery,
    colOpen, setColOpen, onColKeyDown, showCreateCol, createNewCollection,
    customFields, customValues, setCustomValues,
  }

  const designShareTabDeps: DesignShareTabDeps = {
    props, translate, lang, design, shareOpen, setShareOpen, shareEmailInput,
    setShareEmailInput, shareUserSuggestions, loadShareUserSuggestions, sharePicked, setSharePicked,
    pickShareUser, shareWithUsers, unshareUser, isSharing, shareLinks, createShareLink,
    deleteShareLink, copyShareLink, copiedToken, creatingLink, linkDays, setLinkDays,
  }

  // - The pieces of the page - //

  /** Who made it and where it is from. */
  const byline = () => {
    const platform = () => design()!.source_platform
    const source = () => design()!.source_url
    // A design of one's own names no platform; its link, if any, is its host.
    const place = () => platform() && platform() !== 'manual' ? platformLabel(platform()!, translate)
      : source() ? source()!.replace(/^https?:\/\/(www\.)?/, '').split('/')[0] : ''
    return (
      <span class="md-design-by">
        <Show when={shownAuthor()}>{translate('card_by')} {shownAuthor()}</Show>
        <Show when={place()} fallback={<Show when={platform() === 'manual'}><span>{shownAuthor() ? '' : platformLabel('manual', translate)}</span></Show>}>
          <Show when={shownAuthor()}> {translate('dsgn_on_platform')} </Show>
          <Show when={source()} fallback={place()}><a href={source()} target="_blank" rel="noopener" title={source()}>{place()}<Icon name="external" size={14} /></a></Show>
        </Show>
      </span>
    )
  }

  const rate = async (rating: number) => {
    setDesign(current => current ? { ...current, rating } : current)
    setEditForm(form => ({ ...form, rating }))
    try { await api.updateDesign(props.designId, { rating }) } catch {}
  }

  const head = () => (
    <div class="md-design-head">
      <h1 class="md-h1">{shownName()}</h1>
      <div class="md-design-sub">
        <span>{byline()}<Show when={layout() === 'ink' && !isNarrow() && design()!.created_at}><span class="md-muted">, {translate('dsgn_added', { date: formatDate(design()!.created_at!, lang()) })}</span></Show></span>
        <span class="md-design-rating">
          <Stars value={design()!.rating || 0} onChange={props.isReadOnly ? undefined : rate} />
          <Show when={layout() === 'ink' && !isNarrow() && !props.isReadOnly}>
            <span class="md-muted">{design()!.rating ? translate('dsgn_you_gave', { count: design()!.rating! }) : translate('dsgn_not_rated')}</span>
          </Show>
        </span>
      </div>
      <Show when={isTranslated()}>
        <div class="md-design-translated">
          <span class="md-muted">{translate(showOriginal() ? 'design_showing_original' : 'design_translated_badge')}</span>
          <button class="md-design-link-button" onClick={() => setShowOriginal(original => !original)}>{translate(showOriginal() ? 'design_show_translation' : 'design_show_original')}</button>
        </div>
      </Show>
    </div>
  )

  const bar = () => (
    <div class="md-design-bar">{designBack(designBreadcrumbDeps)}{designActions(designBreadcrumbDeps)}</div>
  )

  const openFirstIn3d = () => showEntryInViewer(currentVersion()!.id, firstPreviewEntry()!)
  const view3dButton = () => (
    <Show when={firstPreviewEntry()}>
      <button class="md-btn" onClick={openFirstIn3d}><Icon name="cube" />{translate('dsgn_view_3d')}</button>
    </Show>
  )
  const downloadButton = (primary = false) => (
    <Show when={currentVersion()}>
      <a class={`md-btn ${primary ? 'primary' : ''}`} href={api.downloadUrl(props.designId, currentVersion()!.id)}>
        <Icon name="download" />{primary
          ? layout() === 'ink' ? [translate('dsgn_download_all'), versionSummary(currentVersion()!, translate).size].filter(Boolean).join(', ') : translate('btn_download')
          : translate(layout() === 'ink' ? 'dsgn_download_all' : 'dsgn_download_zip')}
      </a>
    </Show>
  )
  /** The main thing to do with a design. A phone has no slicer to open it in, so
   *  there it is the download. */
  const mainActions = () => (
    <div class="md-design-main" classList={{ bare: !slicerTarget() }}>
      <Show when={!isNarrow()} fallback={<>{downloadButton(true)}{view3dButton()}</>}>
        <Show when={slicerTarget()}>{target => <SlicerButtons target={target()} />}</Show>
        <Show when={layout() !== 'workspace'}>{view3dButton()}</Show>
        {downloadButton()}
        <Show when={layout() === 'ink' && !props.isReadOnly}>
          <button class="md-btn" onClick={() => setShareDialogOpen(true)}>{translate('tab_share')}</button>
        </Show>
      </Show>
    </div>
  )

  /** The figures worth reading at a glance, taken from one file. */
  const facts = () => {
    const meta = leadingPrintMeta(currentPrintEntries())
    const version = currentVersion()
    const used = meta?.kind === 'resin'
      ? { label: translate('label_resin_volume'), value: meta.resin_volume != null ? `${meta.resin_volume} ml` : null }
      : { label: translate('dsgn_filament'), value: meta ? [meta.filament_used_g != null ? `${meta.filament_used_g} g` : '', meta.filament_type || ''].filter(Boolean).join(' ') : null }
    const list: { label: string; value: string | null | undefined }[] = [
      { label: translate('dsgn_print_time'), value: design()!.print_time_minutes ? formatPrintTime(design()!.print_time_minutes!) : meta?.print_time },
      used,
      { label: translate('label_layer_height'), value: meta?.layer_height != null ? `${meta.layer_height} mm` : null },
    ]
    if (layout() === 'workspace' && !isNarrow()) {
      list.push({ label: translate('label_infill'), value: meta?.infill != null ? `${meta.infill} %` : null })
      list.push({ label: translate('dsgn_temps'), value: meta?.nozzle_temp != null && meta.bed_temp != null
        ? translate('dsgn_temps_value', { nozzle: meta.nozzle_temp, bed: meta.bed_temp }) : null })
    } else if (layout() !== 'ink') {
      list.push({ label: translate('label_version'), value: version ? layout() === 'gallery'
        ? translate('dsgn_version_added', { version: version.version, date: formatDate(version.created_at, lang()) }) : version.version : null })
    }
    return list.filter(item => item.value)
  }
  const factList = () => (
    <Show when={facts().length > 0}>
      <dl class="md-design-facts"><For each={facts()}>{fact => <div><dt>{fact.label}</dt><dd>{fact.value}</dd></div>}</For></dl>
    </Show>
  )

  const [brokenImages, setBrokenImages] = createSignal<string[]>([])
  const stepImage = (by: number) => setActiveImageIndex(at => (at + by + galleryImages().length) % galleryImages().length)
  let touchStart: Touch | null = null
  const endSwipe = (event: TouchEvent) => {
    const from = touchStart, to = event.changedTouches[0]
    touchStart = null
    if (!from || galleryImages().length < 2) return
    const across = to.clientX - from.clientX
    if (Math.abs(across) > 40 && Math.abs(across) > 2 * Math.abs(to.clientY - from.clientY)) stepImage(across < 0 ? 1 : -1)
  }
  const photo = () => (
    <div class="md-design-photo" onTouchStart={event => { touchStart = event.touches.length === 1 ? event.touches[0] : null }} onTouchEnd={endSwipe}>
      <Show when={currentImageUrl() && !brokenImages().includes(currentImageUrl()!)} fallback={
        <div class="md-design-nophoto">
          <Icon name="image" size={40} />
          <span>{translate('dsgn_no_photos')}</span>
          <Show when={!props.isReadOnly}><button class="md-btn small" onClick={enterEditMode}>{translate('dsgn_add_photos')}</button></Show>
        </div>
      }>
        <img src={currentImageUrl()!} alt={design()!.name} onError={() => setBrokenImages(list => [...list, currentImageUrl()!])} />
      </Show>
      <Show when={galleryImages().length > 1}>
        <button class="md-design-step prev" onClick={() => stepImage(-1)} aria-label={translate('dsgn_photo_prev')}><Icon name="chevronLeft" /></button>
        <button class="md-design-step next" onClick={() => stepImage(1)} aria-label={translate('dsgn_photo_next')}><Icon name="chevronRight" /></button>
        <span class="md-design-count">{translate('dsgn_photo_of', { at: Math.min(activeImageIndex(), galleryImages().length - 1) + 1, count: galleryImages().length })}</span>
      </Show>
    </div>
  )

  const thumbs = () => (
    <Show when={galleryImages().length > 1 || (layout() === 'gallery' && firstPreviewEntry())}>
      <div class="md-design-thumbs">
        <For each={galleryImages()}>{(image, index) => (
          <button classList={{ on: activeImageIndex() === index() }} aria-current={activeImageIndex() === index() ? 'true' : undefined}
            // Which one is the cover. Choosing another happens on the edit screen.
            title={image.id > 0 && effectiveCoverId() === image.id ? translate('label_cover') : undefined}
            aria-label={translate('dsgn_photo_show', { count: index() + 1 })} onClick={() => setActiveImageIndex(index())}>
            <img src={api.coverUrl(image.path)} alt="" loading="lazy" />
          </button>
        )}</For>
        <Show when={layout() === 'gallery' && firstPreviewEntry()}>
          <button class="tile" onClick={openFirstIn3d}><Icon name="cube" size={24} />{translate('dsgn_view_3d_short')}</button>
        </Show>
      </div>
    </Show>
  )

  /** The workspace shows a file in 3D where the other layouts show a photo. */
  const stage = () => (
    <div class="md-design-stage">
      <Show when={stageIs3d()} fallback={photo()}>
        <Show when={stageKey()} keyed>{_key => {
          const file = stageFile()!
          const source = viewerSource(file.versionId, file.entry)
          return <StlViewerModal embedded url={source.url} filename={source.filename} zUp={source.zUp} designName={file.entry.filename}
            onSaveImage={props.isReadOnly ? undefined : blob => saveViewerImage(file.entry.filename, blob)}
            onSaveFiles={props.isReadOnly ? undefined : files => saveViewerFiles(file.versionId, files)}
            onExpand={() => showEntryInViewer(file.versionId, file.entry)} onClose={() => chooseStage('photos')} />
        }}</Show>
      </Show>
      <Show when={stageFile()}>
        <div class="md-seg md-design-stage-seg">
          <button class={stageIs3d() ? '' : 'on'} aria-pressed={!stageIs3d()} onClick={() => chooseStage('photos')}>{translate('dsgn_photos')}</button>
          <button class={stageIs3d() ? 'on' : ''} aria-pressed={stageIs3d()} onClick={() => chooseStage('3d')}>{translate('dsgn_view_3d_short')}</button>
        </div>
      </Show>
    </div>
  )

  const description = (fold: boolean) => (
    <Show when={shownDescription()} fallback={<p class="md-muted">{translate('label_no_description')}</p>}>
      <Description fold={fold} build={descriptionFragment} />
    </Show>
  )
  const descriptionBlock = () => (
    <section class="md-design-block"><h2 class="md-h2">{translate('field_description')}</h2>{description(true)}</section>
  )

  const notesText = () => (
    <Show when={notesOpen()} fallback={
      <Show when={design()!.notes?.trim()} fallback={
        <Show when={!props.isReadOnly} fallback={<p class="md-muted">{translate('notes_no_notes')}</p>}>
          <button class="md-design-link-button" onClick={() => setNotesOpen(true)}>{translate('dsgn_add_note')}</button>
        </Show>
      }>
        <p class="md-design-notes">{design()!.notes}</p>
        <Show when={!props.isReadOnly}><button class="md-design-link-button" onClick={() => setNotesOpen(true)}>{translate('dsgn_edit_note')}</button></Show>
      </Show>
    }>
      <div class="md-design-notes-form">
        <textarea class="md-input" rows={5} value={editForm().notes} aria-label={translate('dsgn_your_notes')} placeholder={translate('notes_placeholder')}
          ref={element => queueMicrotask(() => element.focus())}
          onInput={event => { const notes = event.currentTarget.value; setEditForm(form => ({ ...form, notes })) }} />
        <div class="md-row">
          <button class="md-btn small primary" onClick={saveNotes}>{translate('btn_save')}</button>
          <button class="md-btn small" onClick={cancelNotes}>{translate('btn_cancel')}</button>
        </div>
      </div>
    </Show>
  )
  const notesBlock = () => <section class="md-design-block"><h2 class="md-h2">{translate('dsgn_your_notes')}</h2>{notesText()}</section>

  const tagList = () => (
    <Show when={design()!.tags?.length} fallback={<span class="md-muted">{translate('label_no_tags')}</span>}>
      <span class="md-design-tags"><For each={design()!.tags}>{tag => <span class="md-tag"><i style={{ background: tag.color }} /><span class="md-ellipsis">{tag.name}</span></span>}</For></span>
    </Show>
  )
  const collectionList = () => (
    <span class="md-design-collections">
      <Show when={designCollectionIds().length === 0}><span class="md-muted">{translate('label_not_in_collection')}</span></Show>
      <For each={props.allCollections.filter(collection => designCollectionIds().includes(collection.id))}>{collection => (
        <Show when={props.onOpenCollection} fallback={<span>{collection.name}</span>}>
          <button class={layout() === 'ink' ? 'md-btn small' : 'md-design-link-button'} onClick={() => props.onOpenCollection?.(collection.id)}>{collection.name}</button>
        </Show>
      )}</For>
      {/* A collection the design is in but that is hidden: show a neutral
          placeholder instead of its name, so the design still reads as "in a
          collection" without revealing which. */}
      <For each={selectedCollections().filter(collection => collection.is_hidden)}>{() => (
        <span class="md-design-hidden"><Icon name="eyeOff" size={16} />{translate('col_hidden_placeholder')}</span>
      )}</For>
    </span>
  )

  const customFieldText = (field: CustomField) => field.field_type === 'boolean'
    ? translate(field.value === '1' || field.value === 'true' ? 'label_yes' : 'label_no')
    : field.field_type === 'multiselect' ? (parseChoices(field.value).join(', ') || '-') : (field.value || '-')
  /** Everything else known about the design, the reader's own fields last. */
  const details = () => [
    { label: translate('field_category'), value: design()!.category },
    { label: translate('field_license'), value: design()!.license },
    { label: translate('label_updated'), value: design()!.updated_at ? formatDateTime(design()!.updated_at!, lang()) : '' },
    ...customFields().filter(field => field.present).map(field => ({ label: field.name, value: customFieldText(field) })),
  ].filter(item => item.value)
  const detailRows = () => <For each={details()}>{item => <div><dt>{item.label}</dt><dd>{item.value}</dd></div>}</For>
  const detailList = () => <Show when={details().length}><dl class="md-design-details">{detailRows()}</dl></Show>

  const tabs = (first: string) => (
    <nav class="md-design-tabs" aria-label={translate('dsgn_sections')}>
      <For each={['details', 'gcode', ...(props.isReadOnly ? [] : ['share'])] as ('details' | 'gcode' | 'share')[]}>{tab => (
        <button classList={{ on: activeTab() === tab }} aria-current={activeTab() === tab ? 'page' : undefined} onClick={() => openTab(tab)}>
          {tab === 'details' ? first : tab === 'gcode' ? translate('dsgn_prints') : translate('dsgn_shared_links')}
        </button>
      )}</For>
    </nav>
  )

  const files = () => designFiles(designFilesTabDeps)
  const note = () => designSyncBanner(designSyncBannerDeps)
  const isIn = (name: string) => !isNarrow() && layout() === name

  /** The same pieces, put together the way each layout does it. */
  const overview = () => (
    <Switch>
      <Match when={isNarrow()}>
        <div class="md-design-lead">{photo()}{head()}</div>
        {/* Where the photo is only a small picture beside the name, the others
            are reached from the row below; elsewhere by swiping. */}
        <Show when={layout() === 'workspace' || layout() === 'ink'}>{thumbs()}</Show>
        {mainActions()}
        <Show when={layout() === 'workspace'}>{note()}</Show>
        {factList()}
        <Show when={layout() !== 'workspace'}>{note()}</Show>
        {files()}
        {descriptionBlock()}
        {notesBlock()}
        <section class="md-design-block"><h2 class="md-h2">{translate('label_tags')}</h2>{tagList()}</section>
        <section class="md-design-block"><h2 class="md-h2">{translate('collection_title')}</h2>{collectionList()}</section>
        {detailList()}
      </Match>
      <Match when={isIn('refined')}>
        {bar()}
        <div class="md-design-columns">
          <div>
            {photo()}{thumbs()}
            <dl class="md-design-details">
              <div><dt>{translate('label_tags')}</dt><dd>{tagList()}</dd></div>
              <div><dt>{translate('collection_title')}</dt><dd>{collectionList()}</dd></div>
              <div><dt>{translate('dsgn_your_notes')}</dt><dd>{notesText()}</dd></div>
              {detailRows()}
            </dl>
          </div>
          <div>{head()}{mainActions()}{factList()}{note()}{files()}</div>
        </div>
        {tabs(translate('field_description'))}
        <div class="md-design-text">{description(false)}</div>
      </Match>
      <Match when={isIn('workspace')}>
        <div class="md-design-desk">
          <div class="md-design-center">
            <div class="md-design-bar">{designBack(designBreadcrumbDeps)}<h1 class="md-h1 md-ellipsis" title={shownName()}>{shownName()}</h1></div>
            {stage()}
            <Show when={!stageIs3d()}>{thumbs()}</Show>
            <div class="md-design-two">{descriptionBlock()}{notesBlock()}</div>
          </div>
          <aside class="md-design-side">
            {designActions(designBreadcrumbDeps)}
            {head()}{mainActions()}{note()}{factList()}{files()}
            <h3 class="md-h3">{translate('label_tags')}</h3>{tagList()}
            <h3 class="md-h3">{translate('collection_title')}</h3>{collectionList()}
            <Show when={details().length}><h3 class="md-h3">{translate('tab_details')}</h3>{detailList()}</Show>
          </aside>
        </div>
      </Match>
      <Match when={isIn('gallery')}>
        <div class="md-design-columns">
          <div>{photo()}{thumbs()}<div class="md-design-two">{descriptionBlock()}{notesBlock()}</div></div>
          <div>
            {bar()}{head()}{mainActions()}{note()}{factList()}{files()}
            <div class="md-design-foot">{tagList()}</div>
            {detailList()}
            <div class="md-design-foot">{collectionList()}</div>
          </div>
        </div>
      </Match>
      <Match when={isIn('ink')}>
        {designBack(designBreadcrumbDeps)}
        <div class="md-design-columns">
          <div>{photo()}{thumbs()}</div>
          <div>
            <div class="md-design-title">{head()}{designActions(designBreadcrumbDeps)}</div>
            {mainActions()}{factList()}{description(true)}{tagList()}
          </div>
        </div>
        {note()}
        <div class="md-design-two">
          {notesBlock()}
          <section class="md-design-block"><h2 class="md-h2">{translate('collection_title')}</h2>{collectionList()}</section>
        </div>
        {files()}
        <Show when={details().length}><section class="md-design-block framed"><h2 class="md-h2">{translate('tab_details')}</h2>{detailList()}</section></Show>
      </Match>
    </Switch>
  )

  /** One section per sliced file of the current version. The filename heads every
   *  one, a single one included: without it nothing says what the values belong to. */
  const printSettings = () => (
    <section class="md-design-prints">
      <For each={currentPrintEntries()} fallback={
        <div><h2 class="md-h2">{translate('dsgn_print_settings')}</h2><p class="md-muted">{translate('dsgn_no_prints')}</p></div>
      }>{entry => (
        <div>
          <h2 class="md-h3">{entry.filename}</h2>
          <dl class="md-design-figures"><For each={printFields(entry.gcode_meta!).filter(item => item.value)}>{item => <div><dt>{item.label}</dt><dd>{item.value}</dd></div>}</For></dl>
        </div>
      )}</For>
    </section>
  )

  /** The two tabs beside the overview, under a short version of the head. */
  const subpage = () => (
    <>
      <Show when={!isNarrow()}><div>{designBack(designBreadcrumbDeps)}</div></Show>
      <div class="md-design-brief">
        <Show when={galleryImages().length}><img src={api.coverUrl((galleryImages().find(image => image.id === persistedCoverId()) ?? galleryImages()[0]).path)} alt="" /></Show>
        <div><h1 class="md-h1">{shownName()}</h1>{byline()}</div>
        <Show when={!isNarrow() && slicerTarget()}>{target => <SlicerButtons plain target={target()} />}</Show>
      </div>
      {tabs(translate('dsgn_overview'))}
      {note()}
      <Show when={activeTab() === 'gcode'} fallback={<div class="md-design-sharing">{designSharePanel(designShareTabDeps)}</div>}>
        <div class="md-design-numbers">{printSettings()}{designVersions(designFilesTabDeps)}</div>
      </Show>
    </>
  )

  return (
    <main class="md-design" classList={{ editing: isEditing(), sub: activeTab() !== 'details' }}>
      <Show when={isLoading()} fallback={
        <Show when={design()} fallback={
          /* Nothing loaded: say why, and offer the way back. */
          <div class="md-empty">
            <Icon name="alert" size={32} />
            <h1 class="md-h2">{translate('design_unavailable_title')}</h1>
            <p>{errorMessage() || translate('design_unavailable_hint')}</p>
            <button class="md-btn primary" onClick={props.onBack}>{translate('btn_back')}</button>
          </div>
        }>
          {/* Editing takes the whole page. The form used to sit below the detail
              view, which meant reading one layout while typing into another, with
              the tabs underneath showing what was not being edited. */}
          <Show when={isEditing() && !props.isReadOnly} fallback={
            <>
              <Show when={isNarrow()}>{bar()}</Show>
              <Show when={!confirmDelete()}><ErrorBox message={errorMessage()} /></Show>
              <Show when={activeTab() === 'details'} fallback={subpage()}>{overview()}</Show>
            </>
          }>
            {designEditScreen(designEditScreenDeps)}
          </Show>
        </Show>
      }>
        <div class="md-design-wait" role="status" aria-label={translate('label_loading')}><div class="md-spinner" /></div>
      </Show>

      {/* 3D viewer. Keyed: another file means another model, so it starts over. */}
      <Show when={stlViewUrl()} keyed>{url => (
        <StlViewerModal url={url} filename={stlViewFilename()} designName={stlViewName()} zUp={stlViewZUp()}
          title={design() ? shownName() : undefined} files={viewerFiles()}
          headerAction={() => <Show when={slicerTarget()}>{target => <SlicerButtons target={target()} />}</Show>}
          compareUrl={compareUrl() ?? undefined} compareLabel={compareLabel()} baseLabel={baseLabel()}
          onSaveFiles={props.isReadOnly ? undefined : files => saveViewerFiles(stlViewVersionId(), files)}
          onSaveImage={props.isReadOnly ? undefined : blob => saveViewerImage(stlViewName(), blob)}
          onClose={() => {
            setStlViewUrl(null)
            setCompareUrl(null)
            // Drop a ?viewer= deep link so a reload doesn't reopen the viewer
            if (new URLSearchParams(window.location.search).has('viewer')) {
              history.replaceState(null, '', `${window.location.pathname}?design=${props.designId}`)
            }
          }} />
      )}</Show>

      <Show when={shareDialogOpen()}>
        <Dialog title={translate('dsgn_share_design')} width={560} onClose={() => setShareDialogOpen(false)}>{designSharePanel(designShareTabDeps)}</Dialog>
      </Show>

      <Show when={confirmDelete()}>
        <Dialog title={translate('dsgn_delete_title')} onClose={() => setConfirmDelete(false)}>
          <p>{translate('dsgn_delete_body', { name: design() ? displayName(design()!, lang(), translateDesigns()) : '' })}</p>
          <Show when={design()?.source_url}>
            <label class="md-check"><input type="checkbox" checked={excludeFromSync()} onChange={event => setExcludeFromSync(event.currentTarget.checked)} />{translate('dsgn_delete_keep_out')}</label>
          </Show>
          <ErrorBox message={errorMessage()} />
          <div class="md-dialog-actions">
            <button class="md-btn" onClick={() => setConfirmDelete(false)}>{translate('btn_cancel')}</button>
            <button class="md-btn md-design-destroy" onClick={deleteDesign} disabled={isDeleting()}>{translate('dsgn_delete_now')}</button>
          </div>
        </Dialog>
      </Show>

      <Show when={confirmDeleteFileId() !== null}>
        <Dialog title={translate('dsgn_delete_version_title', { version: fileVersions().find(version => version.id === confirmDeleteFileId())?.version ?? '' })} onClose={() => setConfirmDeleteFileId(null)}>
          <p>{translate('dsgn_delete_version_body')}</p>
          <div class="md-dialog-actions">
            <button class="md-btn" onClick={() => setConfirmDeleteFileId(null)}>{translate('btn_cancel')}</button>
            <button class="md-btn md-design-destroy" onClick={async () => {
              const id = confirmDeleteFileId()
              if (id === null) return
              try { await api.deleteFile(props.designId, id); setConfirmDeleteFileId(null); loadFiles() }
              catch (failure: unknown) { props.showToast(t(errorKey(failure)), 'error') }
            }}>{translate('dsgn_delete_version')}</button>
          </div>
        </Dialog>
      </Show>

      <Show when={pendingFileEntryDelete()}>{pending => (
        <Dialog title={translate('dsgn_delete_file')} onClose={() => setPendingFileEntryDelete(null)}>
          <p>{translate('dsgn_delete_file_body', { name: pending().entry.filename })}</p>
          <div class="md-dialog-actions">
            <button class="md-btn" onClick={() => setPendingFileEntryDelete(null)}>{translate('btn_cancel')}</button>
            <button class="md-btn md-design-destroy" onClick={() => performFileEntryDelete(pending().fileVersionId, pending().entry)}>{translate('btn_delete')}</button>
          </div>
        </Dialog>
      )}</Show>

      <Show when={uploadVersionOpen()}>
        <UploadFilesModal
          title={translate('dsgn_upload_version_title')}
          withVersionFields
          version={uploadVersion()}
          onVersionInput={setUploadVersion}
          versionPlaceholder={nextVersion()}
          notes={uploadNotes()}
          onNotesInput={setUploadNotes}
          error={uploadError()}
          busy={isUploading()}
          onClose={() => setUploadVersionOpen(false)}
          onSubmit={files => uploadDesignFile(files)} />
      </Show>

      <Show when={addFilesToVersionId() !== null}>
        <UploadFilesModal
          title={translate('title_add_files_to_version')}
          folders={foldersOfVersion(addFilesToVersionId())}
          folder={uploadFolder()}
          onFolderChange={setUploadFolder}
          // Only the names of the chosen folder clash: the same name in two
          // folders is two files, on disk as in the ZIP export.
          takenNames={(fileVersions().find(version => version.id === addFilesToVersionId())?.entries ?? [])
            .filter(entry => {
              const path = entry.relative_path || entry.filename
              const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
              return folder === uploadFolder().trim()
            })
            .map(entry => entry.filename)}
          onClose={() => setAddFilesToVersionId(null)}
          onSubmit={files => addFilesToVersion(addFilesToVersionId()!, files)} />
      </Show>

      {/* Naming a folder - a new one, or the one being renamed */}
      <Show when={folderDialog()}>{dialog => (
        <Dialog title={translate(dialog().renaming ? 'rename_folder_title' : 'new_folder_title')} onClose={() => setFolderDialog(null)}>
          <input class="md-input" value={folderName()} placeholder={translate('new_folder_placeholder')} aria-label={translate('new_folder_placeholder')} autofocus
            onInput={event => setFolderName(event.currentTarget.value)}
            onKeyDown={(event: KeyboardEvent) => { if (event.key === 'Enter') saveFolder() }} />
          <div class="md-dialog-actions">
            <button class="md-btn" onClick={() => setFolderDialog(null)}>{translate('btn_cancel')}</button>
            <button class="md-btn primary" onClick={saveFolder} disabled={!folderName().trim()}>{translate(dialog().renaming ? 'btn_save' : 'btn_create')}</button>
          </div>
        </Dialog>
      )}</Show>

      {/* Deleting a folder. Two ways out, because both are reasonable and neither
          can be undone, so the one that destroys nothing is the default. No closing
          on a click beside it: the answers differ in what they destroy, and the way
          out of that question is one of them, not a stray click. */}
      <Show when={folderToDelete()}>{pending => (
        <Dialog title={translate('delete_folder_title').replace('{name}', pending().folder)} width={600} onClose={() => setFolderToDelete(null)}>
          <p>{pending().fileCount > 0 ? translate('delete_folder_body').replace('{count}', String(pending().fileCount)) : translate('delete_folder_empty')}</p>
          <div class="md-dialog-actions">
            <button class="md-btn" onClick={() => setFolderToDelete(null)}>{translate('btn_cancel')}</button>
            <Show when={pending().fileCount > 0}>
              <button class="md-btn danger" onClick={() => removeFolder(true)}>{translate('btn_folder_delete_files').replace('{count}', String(pending().fileCount))}</button>
            </Show>
            <button class="md-btn primary" onClick={() => removeFolder(false)}>{translate(pending().fileCount > 0 ? 'btn_folder_keep_files' : 'btn_delete_folder')}</button>
          </div>
        </Dialog>
      )}</Show>
    </main>
  )
}
