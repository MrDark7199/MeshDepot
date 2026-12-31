import { Show } from 'solid-js'
import { Icon } from '../components/Icon'
import { makeTranslateError } from '../utils/authError'
import type { DesignPageProps } from '../components/DesignPage'
import type { Design } from '../types'

export interface DesignSyncBannerDeps {
  props: DesignPageProps
  design: () => Design | null
  translate: (key: any, params?: any) => string
}

/** The note that reports a running or finished update check. */
export function designSyncBanner(deps: DesignSyncBannerDeps) {
  const { props, translate } = deps
  const translateSyncError = makeTranslateError(translate)
  const running = () => props.syncStatus === 'queued' || props.syncStatus === 'syncing'
  const progress = () => {
    const step = props.syncStep
    if (step?.step) {
      const label = translate(`sync_step_${step.step}`)
      return step.tot > 0 ? `${label} (${step.cur}/${step.tot})` : label
    }
    return props.syncProgress && props.syncProgress > 0 ? `${translate('dsgn_updating')}, ${props.syncProgress} %` : translate('dsgn_updating')
  }
  const missing = (): string[] => {
    try { return JSON.parse(deps.design()?.missing_files || '[]') } catch { return [] }
  }
  const missingText = () => {
    const names = missing()
    const listed = names.slice(0, 5).join(', ')
    return translate(names.length === 1 ? 'dsgn_missing_file' : 'dsgn_missing_files', { count: names.length })
      + ' ' + (names.length > 5 ? translate('dsgn_missing_more', { names: listed, count: names.length - 5 }) : listed)
  }
  return <>
    <Show when={running() || props.syncStatus === 'updated' || props.syncStatus === 'error'}>
      <div class="md-design-note" classList={{ bad: props.syncStatus === 'error' }} role="status">
        <Show when={running()} fallback={<Icon name={props.syncStatus === 'error' ? 'alert' : 'check'} />}><span class="md-spinner" /></Show>
        <span>
          {props.syncStatus === 'queued' && translate('sync_status_queued')}
          {props.syncStatus === 'syncing' && progress()}
          {props.syncStatus === 'updated' && translate('sync_status_updated')}
          {props.syncStatus === 'error' && (translateSyncError(props.syncError) || translate('sync_status_error'))}
        </span>
      </div>
    </Show>
    <Show when={!running() && missing().length > 0}>
      <div class="md-design-note bad" role="status"><Icon name="alert" /><span class="md-design-missing">{missingText()}</span></div>
    </Show>
  </>
}
