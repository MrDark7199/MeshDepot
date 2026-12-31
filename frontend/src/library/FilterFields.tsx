import { For, Show, createSignal } from 'solid-js'
import type { JSX } from 'solid-js'
import { PLATFORM_LABELS, platformLabel } from '../constants/platforms'
import { useI18n } from '../i18n/index'
import type { Collection, CustomField, Filters, Tag } from '../types'
import { MAX_TAGS, PAGE_SIZES, SORTS, customFields, tagById } from './filters'
import type { SortDir } from './filters'
import type { SortField } from '../app/gridMain'
import { TagPicker } from './TagPicker'

/** Offered directly; the rest is behind "all tags". */
const DIRECT_TAGS = 8
/** Past this many choices a list is easier to read than a wall of buttons. */
const MAX_BUTTONS = 8

/** One line of the filter: what it is about, and its choices. */
export function Group(props: { label: string; class?: string; children: JSX.Element }) {
  return (
    <div class={`md-lib-group ${props.class ?? ''}`} role="group" aria-label={props.label}>
      <h3>{props.label}</h3>
      <div>{props.children}</div>
    </div>
  )
}

export function Option(props: { on?: boolean; onClick: () => void; children: JSX.Element }) {
  return <button class="md-lib-opt" classList={{ on: props.on }} aria-pressed={!!props.on} onClick={props.onClick}>{props.children}</button>
}

/** The user's own fields. A free text is taken over when the field is left. */
export function CustomFieldGroups(props: { filters: Filters; change: (change: (current: Filters) => Filters) => void }) {
  const { translate } = useI18n()
  const value = (field: CustomField) => props.filters.custom?.[String(field.id)] ?? ''
  const set = (field: CustomField, next: string) =>
    props.change(current => ({ ...current, custom: { ...current.custom, [String(field.id)]: next } }))
  // A multiple choice filters on one of its entries, so it offers the same list
  // as a single choice does.
  const choices = (field: CustomField): [string, string][] | null =>
    field.field_type === 'boolean' ? [['1', translate('label_yes')], ['0', translate('label_no')]]
      : field.field_type === 'select' || field.field_type === 'multiselect' ? (field.options ?? []).map(option => [option, option])
      : null
  return (
    <For each={customFields()}>{field => (
      <Group label={field.name}>
        <Show when={choices(field)} fallback={
          <input class="md-input" value={value(field)} aria-label={field.name} placeholder={translate(`custom_field_type_${field.field_type}`)}
            onChange={event => set(field, event.currentTarget.value.trim())} />
        }>{list =>
          <Show when={list().length <= MAX_BUTTONS} fallback={
            <select class="md-input" value={value(field)} aria-label={field.name} onChange={event => set(field, event.currentTarget.value)}>
              <option value="">{translate('filter_all')}</option>
              <For each={list()}>{([key, label]) => <option value={key}>{label}</option>}</For>
            </select>
          }>
            <For each={list()}>{([key, label]) =>
              <Option on={value(field) === key} onClick={() => set(field, value(field) === key ? '' : key)}>{label}</Option>
            }</For>
          </Show>
        }</Show>
      </Group>
    )}</For>
  )
}

export function PageSizeGroup(props: { value: number; onChange: (size: number) => void }) {
  const { translate } = useI18n()
  return (
    <Group label={translate('lib_per_page')}>
      <For each={PAGE_SIZES}>{size => <Option on={props.value === size} onClick={() => props.onChange(size)}>{size}</Option>}</For>
    </Group>
  )
}

/** Every filter there is, for the sheet and for the panel on the page. */
export function FilterFields(props: {
  filters: Filters
  change: (change: (current: Filters) => Filters) => void
  allTags: Tag[]
  /** What only the library has: an order, pages, and the way to the collections. */
  library?: {
    collections: Collection[]
    openCollections: (id?: number | null) => void
    perPage: number
    onPerPage: (size: number) => void
    sort: { field: SortField; dir: SortDir }
    onSort: (field: SortField, dir: SortDir) => void
  }
}) {
  const { translate } = useI18n()
  const [picking, setPicking] = createSignal(false)
  const toggleTag = (tag: Tag) => props.change(current => ({
    ...current,
    tag_ids: current.tag_ids.includes(tag.id) ? current.tag_ids.filter(id => id !== tag.id)
      : current.tag_ids.length < MAX_TAGS ? [...current.tag_ids, tag.id] : current.tag_ids,
  }))
  const directTags = () => {
    const first = props.allTags.slice(0, DIRECT_TAGS)
    const further = props.filters.tag_ids.filter(id => !first.some(tag => tag.id === id)).map(id => tagById(props.allTags, id))
    return [...first, ...further.filter((tag): tag is Tag => !!tag)]
  }
  return (
    <>
      <Show when={props.allTags.length}>
        <Group label={translate('nav_tags')} class="tags">
          <For each={directTags()}>{tag =>
            <Option on={props.filters.tag_ids.includes(tag.id)} onClick={() => toggleTag(tag)}>{tag.name}</Option>
          }</For>
          <Show when={props.allTags.length > DIRECT_TAGS}>
            <button class="md-lib-opt more" aria-expanded={picking()} onClick={() => setPicking(open => !open)}>
              {picking() ? translate('nav_fewer_tags') : translate('nav_all_tags', { count: props.allTags.length })}
            </button>
            <Show when={picking()}><TagPicker allTags={props.allTags} selected={props.filters.tag_ids} onToggle={toggleTag} limit /></Show>
          </Show>
        </Group>
      </Show>
      <Group label={translate('filter_platform')}>
        <For each={Object.keys(PLATFORM_LABELS)}>{key =>
          <Option on={props.filters.source_platform === key}
            onClick={() => props.change(current => ({ ...current, source_platform: current.source_platform === key ? '' : key }))}>
            {platformLabel(key, translate)}
          </Option>
        }</For>
      </Group>
      <Show when={props.library?.collections.length}>
        <Group label={translate('lib_collection')}>
          <For each={props.library!.collections.slice(0, 6)}>{collection =>
            <button class="md-lib-opt" onClick={() => props.library!.openCollections(collection.id)}>{collection.name}</button>
          }</For>
          <button class="md-lib-opt more" onClick={() => props.library!.openCollections()}>{translate('lib_all_collections')}</button>
        </Group>
      </Show>
      <CustomFieldGroups filters={props.filters} change={props.change} />
      <Group label={translate('lib_show')}>
        <Option on={props.filters.shared_only} onClick={() => props.change(current => ({ ...current, shared_only: !current.shared_only }))}>{translate('lib_shared')}</Option>
        <Option on={props.filters.show_hidden} onClick={() => props.change(current => ({ ...current, show_hidden: !current.show_hidden }))}>{translate('lib_hidden')}</Option>
      </Group>
      <Show when={props.library}>{library => <>
        <Group label={translate('lib_sort')}>
          <For each={SORTS}>{sort =>
            <Option on={library().sort.field === sort.field && library().sort.dir === sort.dir} onClick={() => library().onSort(sort.field, sort.dir)}>{translate(sort.label)}</Option>
          }</For>
        </Group>
        <PageSizeGroup value={library().perPage} onChange={size => library().onPerPage(size)} />
      </>}</Show>
    </>
  )
}
