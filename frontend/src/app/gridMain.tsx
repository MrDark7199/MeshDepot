import type { Setter } from 'solid-js'
import type { Collection, Design, DownloadJob, Filters, Tag } from '../types'
import { createDownloadQueueStore } from '../hooks/useDownloadQueue'
import { createSyncProgressStore } from '../hooks/useSyncProgress'
import { LibraryPage } from '../library/LibraryPage'

export type SortField = 'name' | 'platform' | 'updated_at'

export interface GridMainDeps {
  translate: (key: any, params?: any) => string
  loading: () => boolean
  /** The newest load failed. What was on screen before is still in designs(). */
  loadFailed: () => boolean
  retryLoad: () => void
  designs: () => Design[]
  sortedDesigns: () => Design[]
  visibleDownloadJobs: () => DownloadJob[]
  viewMode: () => 'grid' | 'list'
  sortField: () => SortField
  sortDir: () => 'asc' | 'desc'
  toggleSort: (field: SortField) => void
  /** Changes the order, the page size or both, and loads page 1. */
  applyView: (change: { sort?: { field: SortField; dir: 'asc' | 'desc' }; perPage?: number }) => void
  page: () => number
  perPage: () => number
  totalDesigns: () => number
  setPage: (page: number) => void
  loadDesigns: (query?: string, filters?: Filters, page?: number, perPage?: number) => void
  search: () => string
  filters: () => Filters
  openDesign: (design: Design) => void
  syncOne: (design: Design) => void
  openSettings: (tab?: string) => void
  openQueue: () => void
  setSearch: (value: string) => void
  setFilters: Setter<Filters>
  setViewMode: (mode: 'grid' | 'list') => void
  setShowFilters: Setter<boolean>
  allTags: () => Tag[]
  allCollections: () => Collection[]
  /** Reads the collections again, after designs were put into one. */
  collectionsChanged: () => void
  openCollections: (id?: number | null) => void
  hasPlatformAccount: () => boolean
  /** Asks, then checks every design for a new version. */
  askSyncAll: () => void
  showToast: (message: string, variant?: string) => void
  downloads: ReturnType<typeof createDownloadQueueStore>
  sync: ReturnType<typeof createSyncProgressStore>
}

/** The library: what is shown on the "grid" view. */
export function gridMain(deps: GridMainDeps) {
  return <LibraryPage deps={deps} />
}
