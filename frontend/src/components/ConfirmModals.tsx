import { Show, onCleanup, onMount } from 'solid-js'
import type { JSX } from 'solid-js'
import { Icon } from './Icon'
import { useI18n } from '../i18n/index'
import { cancelDiscard, confirmDiscard, pendingActionSignal, pendingMessageSignal } from '../utils/unsavedChanges'
import '../queue/messages.css'

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'

/**
 * The dialog every question and small form sits in. Escape and a click beside it
 * close it, focus moves in, stays in, and returns to where it came from.
 *
 * The element marked `data-first` gets the focus; without one the dialog itself
 * does, so that Enter does not trigger whatever button happens to come first.
 */
export function Dialog(props: { title: string; onClose: () => void; children: JSX.Element; class?: string; overlayClass?: string }) {
  const { translate } = useI18n()
  let dialog!: HTMLDivElement
  const cameFrom = document.activeElement as HTMLElement | null
  // A text selection dragged out of the dialog ends in a click on the overlay.
  // Only a press that also started there means "close".
  let pressedBeside = false

  onMount(() => (dialog.querySelector<HTMLElement>('[data-first]') ?? dialog).focus())
  onCleanup(() => { if (cameFrom?.isConnected) cameFrom.focus() })

  const onKeyDown = (event: KeyboardEvent) => {
    event.stopPropagation()
    if (event.key === 'Escape' && !event.defaultPrevented) { props.onClose(); return }
    if (event.key !== 'Tab') return
    const stops = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(element => element.getClientRects().length > 0)
    if (stops.length === 0) { event.preventDefault(); return }
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1]
    const outside = document.activeElement === dialog && event.shiftKey
    if (document.activeElement !== edge && !outside) return
    event.preventDefault()
    ;(event.shiftKey ? stops[stops.length - 1] : stops[0]).focus()
  }

  return (
    <div class={`md-overlay ${props.overlayClass ?? ''}`} onKeyDown={onKeyDown}
      onPointerDown={event => { pressedBeside = event.target === event.currentTarget }}
      onClick={event => { if (pressedBeside && event.target === event.currentTarget) props.onClose() }}>
      <div ref={dialog} class={`md-dialog md-msg-dialog ${props.class ?? ''}`} role="dialog" aria-modal="true" aria-label={props.title} tabindex="-1">
        <header class="md-msg-head">
          <h2 class="md-h2">{props.title}</h2>
          <button type="button" class="md-btn quiet icon" aria-label={translate('btn_close')} onClick={() => props.onClose()}><Icon name="close" /></button>
        </header>
        {props.children}
      </div>
    </div>
  )
}

export function ConfirmDiscardModal() {
  const { translate } = useI18n()
  return (
    <Show when={!!pendingActionSignal()}>
      {/* Above every other dialog: it is asked on the way out of one. */}
      <Dialog title={translate('confirm_discard_title')} onClose={cancelDiscard} overlayClass="md-msg-top">
        <p class="md-msg-text">{pendingMessageSignal()}</p>
        <div class="md-dialog-actions">
          <button type="button" class="md-btn" data-first onClick={cancelDiscard}>{translate('btn_cancel')}</button>
          <button type="button" class="md-btn md-msg-danger" onClick={confirmDiscard}>{translate('btn_discard')}</button>
        </div>
      </Dialog>
    </Show>
  )
}

/**
 * Styled confirmation dialog. Replaces the native, blocking `confirm()` that
 * the card-delete action used to call - the app now has exactly one look for
 * "are you sure?", and the text goes through i18n like everything else.
 */
export function ConfirmModal(props: { title: string; body: string; hint?: string; confirmLabel: string; danger?: boolean;
  /** Optional opt-out shown above the buttons, e.g. "also keep this out of the sync". */
  checkboxLabel?: string; checkboxChecked?: boolean; onCheckboxChange?: (value: boolean) => void;
  onClose: () => void; onConfirm: () => void }) {
  const { translate } = useI18n()
  return (
    <Dialog title={props.title} onClose={props.onClose}>
      <p class="md-msg-text">{props.body}</p>
      <Show when={props.hint}><p class="md-hint md-msg-hint">{props.hint}</p></Show>
      <Show when={props.checkboxLabel}>
        <label class="md-check md-msg-check">
          <input type="checkbox" checked={props.checkboxChecked ?? false} onChange={event => props.onCheckboxChange?.(event.currentTarget.checked)} />
          <span>{props.checkboxLabel}</span>
        </label>
      </Show>
      <div class="md-dialog-actions">
        <button type="button" class="md-btn" data-first onClick={() => props.onClose()}>{translate('btn_cancel')}</button>
        <button type="button" class={`md-btn ${props.danger ? 'md-msg-danger' : 'primary'}`} onClick={() => props.onConfirm()}>{props.confirmLabel}</button>
      </div>
    </Dialog>
  )
}
