import { For, Show, createSignal, onCleanup } from 'solid-js'
import { Icon } from '../components/Icon'
import { useI18n } from '../i18n/index'
import type { Tag } from '../types'
import { MAX_TAGS, searchTags, tagById } from './filters'
import type { CountedTag } from './filters'

/** How many of the loaded tags are listed before a search is the better way. */
const LISTED = 60

/**
 * A search field over a list of tags to tick. What is typed is looked up on the
 * server, because an account can have far more tags than were loaded here.
 */
export function TagPicker(props: { allTags: Tag[]; selected: number[]; onToggle: (tag: Tag) => void; limit?: boolean }) {
  const { translate } = useI18n()
  const [query, setQuery] = createSignal('')
  const [found, setFound] = createSignal<CountedTag[] | null>(null)
  let timer: ReturnType<typeof setTimeout>
  let latest = 0
  onCleanup(() => clearTimeout(timer))

  const search = (value: string) => {
    setQuery(value)
    clearTimeout(timer)
    const run = ++latest
    if (!value.trim()) { setFound(null); return }
    timer = setTimeout(async () => {
      try { const tags = await searchTags(value); if (run === latest) setFound(tags) }
      catch { if (run === latest) setFound([]) }
    }, 200)
  }
  const listed = (): CountedTag[] => {
    const hits = found()
    if (hits) return hits
    // The ticked ones first, or one from far down the list could not be unticked.
    const ticked = props.selected.map(id => tagById(props.allTags, id)).filter((tag): tag is Tag => !!tag)
    return [...ticked, ...props.allTags.filter(tag => !props.selected.includes(tag.id)).slice(0, LISTED)]
  }
  const full = () => !!props.limit && props.selected.length >= MAX_TAGS

  return (
    <div class="md-lib-picker">
      <div class="md-search">
        <Icon name="search" size={16} />
        <input class="md-input" type="search" value={query()} placeholder={translate('lib_find_tag')} aria-label={translate('lib_find_tag')}
          onInput={event => search(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            const first = query().trim() && listed().find(tag => !props.selected.includes(tag.id))
            if (first && !full()) { props.onToggle(first); search('') }
          }} />
      </div>
      <div class="md-lib-ticks">
        <For each={listed()} fallback={<p class="md-hint">{translate('lib_no_tag_found')}</p>}>{tag => {
          const on = () => props.selected.includes(tag.id)
          return (
            <label class="md-check md-lib-tick">
              <input type="checkbox" checked={on()} disabled={!on() && full()} onChange={() => props.onToggle(tag)} />
              <span class="md-ellipsis">{tag.name}</span>
              <Show when={tag.usage_count !== undefined}><span class="n">{tag.usage_count}</span></Show>
            </label>
          )
        }}</For>
      </div>
    </div>
  )
}
