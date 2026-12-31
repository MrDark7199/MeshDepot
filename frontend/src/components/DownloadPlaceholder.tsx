import { Show } from 'solid-js'
import type { JSX } from 'solid-js'
import { platformLabel } from '../constants/platforms'
import { useI18n } from '../i18n/index'
import type { DownloadJob } from '../types'
import { isAuthErrorMessage, makeTranslateError } from '../utils/authError'
import { queueLabel } from '../utils/queueStatus'
import { CardStatusBar } from './CardStatusBar'
import { Icon } from './Icon'

/**
 * A download in the place its design will take: what it is doing, or why it
 * failed and what can be done about it. `row` is the shape it has in the list.
 */
export function DownloadPlaceholder(props: {
  job: DownloadJob; row?: boolean; style?: JSX.CSSProperties
  onCancel: () => void; onRetry: () => void; onDismiss: () => void; onOpenSettings: () => void
}) {
  const { translate } = useI18n()
  const translateError = makeTranslateError(translate)
  const isFailed = () => props.job.status === 'failed'
  const isActive = () => props.job.status === 'running'
  const stepLabel = () => {
    if (!isActive()) return queueLabel(props.job, translate)
    const step = props.job.current_step
    if (!step) return translate('download_status_downloading')
    const label = translate(`download_step_${step}`)
    return props.job.step_current != null && props.job.step_total ? `${label} (${props.job.step_current}/${props.job.step_total})` : label
  }
  const address = () => props.job.source_url?.replace(/^https?:\/\/(www\.)?/, '')
  const reason = () => isFailed() && props.job.error_msg ? translateError(props.job.error_msg) : ''
  const status = () => <CardStatusBar inline={props.row} kind={isFailed() ? 'error' : isActive() ? 'active' : 'queued'}
    label={isFailed() ? translate('download_status_failed') : stepLabel()} />

  return (
    <div class={props.row ? 'md-lib-job row' : 'md-lib-job md-lib-card'} classList={{ failed: isFailed() }} style={props.style}>
      <div class="md-lib-cover">
        <span class="md-lib-nocover"><Icon name={isFailed() ? 'alert' : 'download'} size={props.row ? 20 : 32} /></span>
        <Show when={!props.row}>{status()}</Show>
      </div>
      <div class="md-lib-card-text">
        <b class="md-lib-name">{props.job.design_name || platformLabel(props.job.platform || 'manual', translate)}</b>
        <Show when={props.row}>{status()}</Show>
        <Show when={props.job.source_url}>
          <a class="address md-ellipsis" href={props.job.source_url} target="_blank" rel="noopener noreferrer" title={address()}>{address()}</a>
        </Show>
        <Show when={reason()}><p class="reason" title={reason()}>{reason()}</p></Show>
      </div>
      <div class="md-lib-job-acts">
        <Show when={isFailed()} fallback={
          <button class="md-btn small" onClick={props.onCancel}>{translate('download_cancel')}</button>
        }>
          <Show when={isAuthErrorMessage(props.job.error_msg)}>
            <button class="md-btn small" onClick={props.onOpenSettings}>{translate('credentials_open_settings')}</button>
          </Show>
          <button class="md-btn small" onClick={props.onRetry}>{translate('download_retry')}</button>
          <button class="md-btn small quiet" onClick={props.onDismiss}>{translate('download_dismiss')}</button>
        </Show>
      </div>
    </div>
  )
}
