import { For, Show } from 'solid-js'
import type { Setter } from 'solid-js'
import { Icon } from '../components/Icon'
import { ShareLinkSection } from '../components/ShareLinkSection'
import { formatDate } from '../utils/datetime'
import type { Design, ShareLink } from '../types'
import type { DesignPageProps } from '../components/DesignPage'

type ShareUser = { id: string; name: string; email: string }

export interface DesignShareTabDeps {
  props: DesignPageProps
  translate: (key: any, params?: any) => string
  lang: () => string
  design: () => Design | null
  shareOpen: () => boolean
  setShareOpen: Setter<boolean>
  shareEmailInput: () => string
  setShareEmailInput: Setter<string>
  shareUserSuggestions: () => ShareUser[]
  loadShareUserSuggestions: (query: string) => void
  sharePicked: () => ShareUser[]
  setSharePicked: Setter<ShareUser[]>
  pickShareUser: (user: ShareUser) => void
  shareWithUsers: () => void
  unshareUser: (shareId: number) => void
  isSharing: () => boolean
  shareLinks: () => ShareLink[]
  createShareLink: () => void
  deleteShareLink: (linkId: number) => void
  copyShareLink: (token: string) => void
  copiedToken: () => string
  creatingLink: () => boolean
  linkDays: () => string
  setLinkDays: Setter<string>
}

/**
 * Who the design is shared with, and the links handed out. Shown in the share
 * dialog and, with the same content, as a tab of the page.
 */
export function designSharePanel(deps: DesignShareTabDeps) {
  const { props, translate, lang, design, shareOpen, setShareOpen, shareEmailInput,
    setShareEmailInput, shareUserSuggestions, loadShareUserSuggestions, sharePicked, setSharePicked,
    pickShareUser, shareWithUsers, unshareUser, isSharing, shareLinks, createShareLink,
    deleteShareLink, copyShareLink, copiedToken, creatingLink, linkDays, setLinkDays } = deps
  let field: HTMLInputElement | undefined
  const initial = (name?: string) => <span class="md-design-avatar" aria-hidden="true">{name?.[0]?.toUpperCase() || '?'}</span>
  return (
    <Show when={!props.isReadOnly} fallback={<p class="md-muted">{translate('share_readonly_hint')}</p>}>
      <div class="md-design-share">
        <section>
          <h3 class="md-h3">{translate('dsgn_people')}</h3>
          <p class="md-hint">{translate('share_readonly_hint')}</p>
          {/* Suggestions are selected into chips, and one share request goes out
              for all of them at once. Typing a name and pressing the button used
              to send whatever stood there, which answered a stray "a" with a
              success toast. */}
          <div class="md-design-share-add">
            <div class="md-combo" onClick={() => field?.focus()}>
              <Icon name="search" />
              <For each={sharePicked()}>{picked => (
                <span class="md-tag">{picked.name || picked.email}
                  <button aria-label={`${translate('btn_remove')}: ${picked.name || picked.email}`} onClick={() => setSharePicked(current => current.filter(entry => entry.id !== picked.id))}><Icon name="close" size={14} /></button>
                </span>
              )}</For>
              <input ref={field} value={shareEmailInput()} aria-label={translate('share_search_placeholder')}
                placeholder={sharePicked().length === 0 ? translate('share_search_placeholder') : ''}
                onInput={event => { setShareEmailInput(event.currentTarget.value); setShareOpen(true); loadShareUserSuggestions(event.currentTarget.value) }}
                onFocus={() => { setShareOpen(true); loadShareUserSuggestions(shareEmailInput()) }}
                onBlur={() => setTimeout(() => setShareOpen(false), 150)}
                onKeyDown={(event: KeyboardEvent) => {
                  if (event.key === 'Enter' && shareUserSuggestions().length > 0) { event.preventDefault(); pickShareUser(shareUserSuggestions()[0]) }
                  else if (event.key === 'Escape' && shareOpen() && shareUserSuggestions().length > 0) { event.preventDefault(); setShareOpen(false) }
                  else if (event.key === 'Backspace' && !shareEmailInput()) setSharePicked(current => current.slice(0, -1))
                }} />
              <Show when={shareOpen() && shareUserSuggestions().length > 0}>
                <div class="md-pop md-combo-list">
                  <For each={shareUserSuggestions()}>{user => (
                    <button onMouseDown={event => event.preventDefault()} onClick={event => { event.stopPropagation(); pickShareUser(user) }}>
                      {initial(user.name || user.email)}<span class="md-ellipsis">{user.name}<small>{user.email}</small></span>
                    </button>
                  )}</For>
                </div>
              </Show>
            </div>
            <button class="md-btn primary" onClick={shareWithUsers} disabled={isSharing() || sharePicked().length === 0}>{translate('share_add_btn')}</button>
          </div>
          <Show when={design()?.shares?.length} fallback={<p class="md-muted">{translate('share_empty')}</p>}>
            <ul class="md-design-people">
              <For each={design()!.shares}>{share => (
                <li>{initial(share.shared_with_name || share.shared_with_email)}
                  <span class="md-ellipsis"><b>{share.shared_with_name}</b><small>{share.shared_with_email}</small></span>
                  <button class="md-btn small quiet" onClick={() => unshareUser(share.id)}>{translate('btn_remove')}</button>
                </li>
              )}</For>
            </ul>
          </Show>
        </section>
        <ShareLinkSection
          links={shareLinks()}
          days={linkDays()}
          onDays={setLinkDays}
          creating={creatingLink()}
          copiedToken={copiedToken()}
          onCreate={createShareLink}
          onCopy={copyShareLink}
          onDelete={deleteShareLink}
          translate={translate}
          formatDate={stamp => formatDate(stamp, lang())}
        />
      </div>
    </Show>
  )
}
