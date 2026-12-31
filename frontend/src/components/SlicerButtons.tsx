import { Show, createSignal } from 'solid-js'
import { api } from '../services/api'
import type { DesignID } from '../types'
import { SLICERS } from '../constants/fileFormats'
import { Icon } from './Icon'
import { Menu } from '../design/Menu'
import type { MenuGroup } from '../design/Menu'
import { useI18n } from '../i18n/index'

const SLICER_KEY = 'meshdepot_slicer'
type Slicer = typeof SLICERS[number]

// The slicer used last is the one offered next time, in every place that opens one.
const [slicerName, setSlicerName] = createSignal(localStorage.getItem(SLICER_KEY) ?? 'OrcaSlicer')
const currentSlicer = (): Slicer => SLICERS.find(slicer => slicer.name === slicerName()) ?? SLICERS[0]

export interface SlicerTarget {
  designId: DesignID
  fileVersionId: number
  /** The files a desktop slicer can open. */
  entries: { id: number; filename: string }[]
  /** The one that is handed over, and how another is picked. */
  selectedId: number
  onSelect: (entryId: number) => void
}

const [busy, setBusy] = createSignal(false)

/** Fetches a one-time token for the file and hands it to the slicer. */
async function openInSlicer(target: SlicerTarget, slicer: Slicer) {
  if (busy()) return
  setBusy(true)
  localStorage.setItem(SLICER_KEY, slicer.name)
  setSlicerName(slicer.name)
  try {
    const response = await api.createDownloadToken(target.designId, target.fileVersionId, target.selectedId) as any
    const token = response?.token ?? response?.data?.token
    if (!token) return
    window.location.href = slicer.scheme(`${window.location.origin}/api/v1/files/token/${token}`)
  } catch { /* the button stays available for another try */ }
  finally { setBusy(false) }
}

/** The slicers, and the file to open when there is more than one. */
export function slicerMenu(target: SlicerTarget, translate: (key: string, vars?: Record<string, string | number>) => string): MenuGroup[] {
  return [
    { title: translate('dsgn_open_with'), items: SLICERS.map(slicer => ({ label: slicer.name, icon: 'external' as const, onSelect: () => { openInSlicer(target, slicer) } })) },
    { title: translate('dsgn_open_file'), items: target.entries.length < 2 ? [] : target.entries.map(entry => ({
      label: entry.filename, checked: entry.id === target.selectedId, stay: true, onSelect: () => target.onSelect(entry.id),
    })) },
  ]
}

/**
 * Opens a file of the current version in a desktop slicer.
 *
 * A design usually carries several printable files. The file list marks the one
 * that is handed over, and the menu next to the button picks another - so the
 * main button can act at once without its choice being a hidden guess.
 */
export function SlicerButtons(props: { target: SlicerTarget; /** Without the menu, where the button is only a shortcut. */ plain?: boolean }) {
  const { translate } = useI18n()
  const main = () => (
    <button class="md-btn primary" disabled={busy()} onClick={() => openInSlicer(props.target, currentSlicer())}>
      {translate('dsgn_open_in', { name: currentSlicer().name })}
    </button>
  )
  return (
    <Show when={!props.plain} fallback={main()}>
      <div class="md-split">
        {main()}
        <Menu class="md-btn primary" label={translate('dsgn_other_slicer')} groups={() => slicerMenu(props.target, translate)} disabled={busy()}>
          <Icon name="chevronDown" size={16} />
        </Menu>
      </div>
    </Show>
  )
}
