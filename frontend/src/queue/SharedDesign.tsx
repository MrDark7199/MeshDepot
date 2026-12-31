import { Show, createSignal, onCleanup, onMount } from 'solid-js'
import { Icon } from '../components/Icon'
import { detectPlatformFromUrl, platformLabel } from '../constants/platforms'
import { useI18n } from '../i18n/index'
import { api } from '../services/api'
import type { DesignID } from '../types'
import { makeTranslateError } from '../utils/authError'
import type { PackageInfo } from '../utils/designPackage'
import { errorKey } from '../utils/errorMessage'
import { formatBytes } from '../utils/format'

/** What is known about a design from another MeshDepot before it is imported. */
export interface SharedSummary {
  name: string
  author: string
  platform: string
  version: string
  fileCount: number
  sizeBytes: number
  imageCount: number
  hasDescription: boolean
  hasLicense: boolean
  cover: string
}

/** Picture, name and contents of such a design. */
export function SharedInfo(props: { design: SharedSummary; /** Where it comes from: the server, or the file. */ from: string }) {
  const { translate } = useI18n()
  const [broken, setBroken] = createSignal(false)
  const count = (key: string, number: number) => translate(number === 1 ? `${key}_one` : key, { count: number })
  const origin = () => {
    const platform = props.design.platform !== 'manual' ? platformLabel(props.design.platform, translate) : ''
    return [props.design.author && translate('pub_by', { name: props.design.author }), platform && `${translate('pub_on')} ${platform}`].filter(Boolean).join(' ')
  }
  const contents = () => [
    props.design.version && `${translate('pub_version')} ${props.design.version}`,
    `${count('q_shared_files', props.design.fileCount)} (${formatBytes(props.design.sizeBytes)})`,
    props.design.imageCount > 0 && count('q_shared_images', props.design.imageCount),
    props.design.hasDescription && translate('field_description'),
    props.design.hasLicense && translate('field_license'),
  ].filter(Boolean).join(', ')
  return (
    <>
      <Show when={props.design.cover && !broken()} fallback={<span class="md-q-shared-none"><Icon name="cube" size={28} /></span>}>
        <img src={props.design.cover} alt="" onError={() => setBroken(true)} />
      </Show>
      <div>
        <b>{props.design.name}</b>
        <Show when={origin()}><p>{origin()}</p></Show>
        <p>{contents()}</p>
        <p class="md-muted">{props.from}</p>
      </div>
    </>
  )
}

/** A design that was saved on the share page of another MeshDepot. */
export function PackagePanel(props: {
  file: File
  info: PackageInfo
  onClose: () => void
  onImported: () => void
  onOpenDesign: (id: DesignID) => void
  showToast: (message: string, variant?: string) => void
}) {
  const { translate } = useI18n()
  const translateError = makeTranslateError(translate)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const [existing, setExisting] = createSignal<{ name: string; id?: DesignID } | null>(null)
  let panel!: HTMLElement

  const cover = props.info.cover ? URL.createObjectURL(props.info.cover) : ''
  onCleanup(() => { if (cover) URL.revokeObjectURL(cover) })
  onMount(() => {
    panel.scrollIntoView({ block: 'nearest' })
    if (!props.info.sourceUrl) return
    api.checkUrl(props.info.sourceUrl)
      .then(response => { if (response.data?.exists) setExisting({ name: response.data.design?.name ?? '?', id: response.data.design?.id }) })
      .catch(() => {}) // The server checks again when importing.
  })
  const design = (): SharedSummary => ({ ...props.info, platform: detectPlatformFromUrl(props.info.sourceUrl), cover })

  const save = async () => {
    if (busy()) return
    setBusy(true); setError('')
    try {
      const formData = new FormData()
      formData.append('file', props.file)
      await api.importPackage(formData)
    } catch (failure: unknown) {
      const answer = errorKey(failure)
      if (answer.startsWith('error.duplicate_design:')) setExisting(current => current ?? { name: answer.slice(answer.indexOf(':') + 1) })
      else setError(translateError(answer))
      setBusy(false)
      return
    }
    props.showToast(translate('toast_download_done'))
    props.onImported()
    props.onClose()
  }

  return (
    <section ref={panel} class="md-q-manual md-panel" aria-label={translate('q_package_title')}>
      <h2 class="md-h2">{translate('q_package_title')}</h2>
      <div class="md-q-shared file"><SharedInfo design={design()} from={props.file.name} /></div>
      <Show when={existing()}>
        {known => (
          <div class="md-row md-q-known">
            <Icon name="alert" /><span>{translate('q_link_duplicate', { name: known().name })}</span>
            <Show when={known().id}>{id => <button type="button" class="md-btn small" onClick={() => props.onOpenDesign(id())}>{translate('q_open')}</button>}</Show>
          </div>
        )}
      </Show>
      <Show when={error()}><p class="md-q-error" role="alert">{error()}</p></Show>
      <div class="md-row">
        <button type="button" class="md-btn primary" disabled={busy() || !!existing()} onClick={save}>{translate(busy() ? 'q_importing' : 'q_import')}</button>
        <button type="button" class="md-btn quiet" disabled={busy()} onClick={() => props.onClose()}>{translate('btn_cancel')}</button>
      </div>
    </section>
  )
}
