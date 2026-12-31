import { onMount } from 'solid-js'
import type { createDownloadQueueStore } from '../hooks/useDownloadQueue'
import { useI18n } from '../i18n/index'
import { AddDesigns } from '../queue/AddDesigns'
import { QueueList } from '../queue/QueueList'
import { useTheme } from '../ThemeContext'
import type { DesignID, DownloadJob } from '../types'
import '../queue/queue.css'

export interface QueuePageProps {
  downloads: ReturnType<typeof createDownloadQueueStore>
  showToast: (message: string, variant?: string) => void
  onOpenSettings: (tab?: string) => void
  onOpenDesign: (id: DesignID) => void
  /** A design was created by hand; its id, when it should be opened for editing. */
  onSaved: (designId?: DesignID) => void
}

/** Adding designs, and what became of the ones being fetched. */
export function QueuePage(props: QueuePageProps) {
  const { translate } = useI18n()
  const { layout } = useTheme()
  onMount(() => props.downloads.refresh())

  const queued = (links: { url: string; platform: string }[]) => {
    props.showToast(links.length > 1 ? translate('q_queued_many', { count: links.length }) : translate('toast_download_queued'))
    props.downloads.startPolling(links.map((link, index) =>
      ({ id: -Date.now() - index, status: 'pending', source_url: link.url, platform: link.platform }) as DownloadJob))
    props.downloads.refresh()
  }
  const heading = () => layout() === 'refined' ? 'q_add_title' : layout() === 'gallery' ? 'q_add_title_one' : 'q_title'

  return (
    <main class="md-q">
      <h1 class="md-h1">{translate(heading())}</h1>
      <AddDesigns showToast={props.showToast} onOpenSettings={props.onOpenSettings} onOpenDesign={props.onOpenDesign}
        onSaved={props.onSaved} onQueued={queued}
        onImported={() => { props.onSaved(); props.downloads.refresh() }} />
      <QueueList downloads={props.downloads} onOpenSettings={props.onOpenSettings} onOpenDesign={props.onOpenDesign} />
    </main>
  )
}
