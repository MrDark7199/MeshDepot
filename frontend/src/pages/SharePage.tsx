import { createSignal, createEffect, For, Show, onMount } from 'solid-js'
import { Icon } from '../components/Icon'
import { Logo } from '../components/Logo'
import { platformLabel } from '../constants/platforms'
import { Menu } from '../design/Menu'
import { useI18n } from '../i18n/index'
import { api } from '../services/api'
import { copyText } from '../utils/copyText'
import { buildDescriptionFragment, descriptionCss } from '../utils/description'
import { formatBytes } from '../utils/format'
import '../public/public.css'

/**
 * The design behind a share link, for someone with no account.
 *
 * Deliberately its own page rather than the detail view in a read-only mode:
 * that view assumes a session on nearly every line - it edits, syncs, shares
 * and deletes - and the safest way not to offer any of it is not to mount it.
 * What arrives here is only what the server chose to put in the public payload.
 */

interface SharedFile {
  id: number
  filename: string
  size_bytes?: number
}

interface SharedDesign {
  name: string
  description?: string | null
  author?: string | null
  source_url?: string | null
  source_platform?: string | null
  cover_path?: string | null
  category?: string | null
  license?: string | null
  version?: string
  images?: { path: string; is_cover?: number }[]
  files?: SharedFile[]
}

export default function SharePage(props: { token: string }) {
  const { translate } = useI18n()
  const [design, setDesign] = createSignal<SharedDesign | null>(null)
  const [failed, setFailed] = createSignal(false)
  const [activeImage, setActiveImage] = createSignal(0)
  const [broken, setBroken] = createSignal<Record<string, boolean>>({})
  const [copied, setCopied] = createSignal(false)

  const base = `/api/v1/public/share/${encodeURIComponent(props.token)}`

  onMount(() => {
    fetch(base)
      .then(response => response.ok ? response.json() : Promise.reject(response.status))
      .then(payload => setDesign(payload.data))
      .catch(() => setFailed(true))
  })

  const savePackage = () => {
    const link = document.createElement('a')
    link.href = `${base}/package`
    link.download = ''
    link.click()
  }
  const copyLink = async () => {
    const url = api.shareLinkUrl(props.token)
    if (!await copyText(url)) { window.prompt(translate('share_link_copy'), url); return }
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const images = () => {
    const shared = design()
    if (!shared) return []
    if (shared.images?.length) return shared.images.map(image => image.path)
    return shared.cover_path ? [shared.cover_path] : []
  }
  const shownImage = () => images()[activeImage()] ?? images()[0]
  // The token travels with every picture: this page has no session, and the
  // image endpoint now asks who is looking before it serves a design's cover.
  const imageUrl = (path: string) =>
    `/api/v1/covers/${path}?share=${encodeURIComponent(props.token)}`

  /** A design made by hand has no platform to name. */
  const platform = () => {
    const key = design()?.source_platform
    return key && key !== 'manual' ? platformLabel(key, translate) : ''
  }
  const facts = () => [
    { label: translate('field_category'), value: design()?.category },
    { label: translate('field_license'), value: design()?.license },
    { label: translate('pub_version'), value: design()?.version },
  ].filter(fact => fact.value)

  // The description arrives as stored: platform HTML for an imported design,
  // otherwise plain text. Rendering and styling it are shared with the detail
  // view, so a share link shows the same thing an account holder sees.
  let descriptionHost: HTMLDivElement | undefined
  createEffect(() => {
    const raw = design()?.description || ''
    if (!descriptionHost) return
    descriptionHost.replaceChildren(raw ? buildDescriptionFragment(raw, design()?.source_platform) : '')
  })

  return (
    <div class="md-public">
      <header class="md-public-top"><Logo size={28} /><span class="md-spacer" /><span class="md-muted">{translate('pub_badge')}</span></header>

      <Show when={failed()}>
        <main class="md-public-state">
          <div class="md-empty">
            <Icon name="link" size={32} />
            <h1 class="md-h2">{translate('share_link_invalid_title')}</h1>
            <p>{translate('share_link_invalid_hint')}</p>
          </div>
        </main>
      </Show>
      <Show when={!failed() && !design()}>
        <main class="md-public-state"><div class="md-spinner" role="status" aria-label={translate('label_loading')} /></main>
      </Show>

      <Show when={design()}>
        {shared => (
          <main class="md-public-page">
            <div class="md-public-photos">
              <div class="md-public-hero">
                <Show when={shownImage() && !broken()[shownImage()]} fallback={<Icon name="cube" size={56} />}>
                  {/* contain, not cover: this is the one picture the recipient came
                      for, and a fixed frame that crops it takes the top and bottom
                      off every portrait photo. The frame keeps its height, the
                      background fills what the image leaves over. */}
                  <img src={imageUrl(shownImage())} alt={shared().name}
                    onError={() => { const path = shownImage(); setBroken(current => ({ ...current, [path]: true })) }} />
                </Show>
              </div>
              <Show when={images().length > 1}>
                <div class="md-public-thumbs">
                  <For each={images()}>{(path, index) => (
                    <button type="button" aria-label={translate('pub_photo', { number: index() + 1 })} aria-pressed={activeImage() === index()}
                      onClick={() => setActiveImage(index())}><img src={imageUrl(path)} alt="" loading="lazy" /></button>
                  )}</For>
                </div>
              </Show>
            </div>

            <div class="md-public-info">
              <h1 class="md-h1">{shared().name}</h1>
              <Show when={shared().author || platform() || shared().source_url}>
                <p class="md-public-by">
                  <Show when={shared().author}>{translate('pub_by', { name: shared().author! })} </Show>
                  <Show when={shared().author && platform()}>{translate('pub_on')} </Show>
                  <Show when={shared().source_url} fallback={platform()}>
                    <a href={shared().source_url!} target="_blank" rel="noopener noreferrer">{platform() || translate('pub_source')}</a>
                  </Show>
                </p>
              </Show>
              <Show when={shared().files?.length}>
                <div class="md-public-get">
                  <div class="md-split">
                    <a class="md-btn primary" href={`${base}/download`} download="">
                      <Icon name={copied() ? 'check' : 'download'} /><span role="status">{translate(copied() ? 'pub_link_copied' : 'share_link_download_all')}</span>
                    </a>
                    <Menu class="md-btn primary" label={translate('pub_more_ways')} groups={() => [{ items: [
                      { label: translate('pub_save_package'), hint: translate('pub_save_package_hint'), icon: 'cube', onSelect: savePackage },
                      { label: translate('pub_copy_link'), hint: translate('pub_copy_link_hint'), icon: 'link', onSelect: copyLink },
                    ] }]}><Icon name="chevronDown" size={16} /></Menu>
                  </div>
                </div>
              </Show>

              <section>
                <h2 class="md-h2">{translate('tab_files')}</h2>
                <Show when={shared().files?.length} fallback={<p class="md-muted">{translate('label_no_files')}</p>}>
                  <ul class="md-public-files">
                    <For each={shared().files}>{file => (
                      <li>
                        <Icon name="cube" size={20} />
                        <div><b>{file.filename}</b><Show when={file.size_bytes}><p>{formatBytes(file.size_bytes!)}</p></Show></div>
                        <a class="md-btn small" href={`${base}/files/${file.id}`} download="" aria-label={`${translate('btn_download')}: ${file.filename}`}>
                          <Icon name="download" size={16} /><span>{translate('btn_download')}</span>
                        </a>
                      </li>
                    )}</For>
                  </ul>
                </Show>
              </section>

              <Show when={shared().description}>
                <section>
                  <h2 class="md-h2">{translate('field_description')}</h2>
                  <style>{descriptionCss}</style>
                  <div ref={descriptionHost} class="design-description md-public-text" />
                </section>
              </Show>

              <Show when={facts().length}>
                <dl class="md-public-facts">
                  <For each={facts()}>{fact => <><dt>{fact.label}</dt><dd>{fact.value}</dd></>}</For>
                </dl>
              </Show>
            </div>
          </main>
        )}
      </Show>
    </div>
  )
}
