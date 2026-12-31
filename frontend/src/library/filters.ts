import { createSignal } from 'solid-js'
import type { SortField } from '../app/gridMain'
import { platformLabel } from '../constants/platforms'
import { api } from '../services/api'
import type { CustomField, Filters, Tag } from '../types'

export type Translate = (key: string, vars?: Record<string, string | number>) => string
export type SortDir = 'asc' | 'desc'

/** A tag as the list endpoints return it: with how many designs carry it. */
export type CountedTag = Tag & { usage_count?: number }

/** The server refuses a query with more tags than this. */
export const MAX_TAGS = 20

export const PAGE_SIZES = [5, 50, 100, 500, 1000]

export const noFilters = (): Filters => ({ source_platform: '', tag_ids: [], shared_only: false, show_hidden: false, custom: {} })

export const SORTS: { field: SortField; dir: SortDir; label: string }[] = [
  { field: 'updated_at', dir: 'desc', label: 'lib_sort_newest' },
  { field: 'updated_at', dir: 'asc', label: 'lib_sort_oldest' },
  { field: 'name', dir: 'asc', label: 'lib_sort_name_asc' },
  { field: 'name', dir: 'desc', label: 'lib_sort_name_desc' },
  { field: 'platform', dir: 'asc', label: 'lib_sort_platform_asc' },
  { field: 'platform', dir: 'desc', label: 'lib_sort_platform_desc' },
]

/** Picks the singular or plural text of a key ending in _one and _other. */
export const plural = (translate: Translate, key: string, count: number, vars: Record<string, string | number> = {}) =>
  translate(`${key}_${count === 1 ? 'one' : 'other'}`, { count, ...vars })

// Only the reader's own fields. Shared by the bar, the sheet and the chips, which
// are not all below the same component.
const [customFields, setCustomFields] = createSignal<CustomField[]>([])
export { customFields }
export const loadCustomFields = () =>
  api.customFields().then(answer => setCustomFields(answer?.data ?? [])).catch(() => setCustomFields([]))

// Tags met through the server-side search, so a chip can name one that is not in
// the list loaded with the page.
const [foundTags, setFoundTags] = createSignal<CountedTag[]>([])
export async function searchTags(query: string): Promise<CountedTag[]> {
  const found = ((await api.searchTags(query.trim())).data || []) as CountedTag[]
  setFoundTags(known => [...known.filter(tag => !found.some(other => other.id === tag.id)), ...found])
  return found
}
export const tagById = (all: Tag[], id: number) => all.find(tag => tag.id === id) ?? foundTags().find(tag => tag.id === id)

export const customValueLabel = (field: CustomField, value: string, translate: Translate) =>
  field.field_type === 'boolean' ? translate(value === '1' ? 'label_yes' : 'label_no') : value

export interface ActiveFilter { key: string; label: string; without: (filters: Filters) => Filters }

/** What is switched on right now, each with the way to switch it off again. */
export function activeFilters(filters: Filters, allTags: Tag[], translate: Translate): ActiveFilter[] {
  const active: ActiveFilter[] = filters.tag_ids.map(id => ({
    key: `tag-${id}`,
    label: translate('lib_chip_tag', { name: tagById(allTags, id)?.name ?? `#${id}` }),
    without: current => ({ ...current, tag_ids: current.tag_ids.filter(other => other !== id) }),
  }))
  if (filters.source_platform) active.push({
    key: 'platform', label: platformLabel(filters.source_platform, translate),
    without: current => ({ ...current, source_platform: '' }),
  })
  if (filters.shared_only) active.push({
    key: 'shared', label: translate('lib_shared'), without: current => ({ ...current, shared_only: false }),
  })
  if (filters.show_hidden) active.push({
    key: 'hidden', label: translate('filter_show_hidden'), without: current => ({ ...current, show_hidden: false }),
  })
  for (const [id, value] of Object.entries(filters.custom ?? {})) {
    if (!value) continue
    const field = customFields().find(candidate => String(candidate.id) === id)
    active.push({
      key: `custom-${id}`,
      label: field ? `${field.name}: ${customValueLabel(field, value, translate)}` : value,
      without: current => ({ ...current, custom: { ...current.custom, [id]: '' } }),
    })
  }
  return active
}
