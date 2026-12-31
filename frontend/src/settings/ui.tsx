import { For, Show, createSignal, createUniqueId, onCleanup, onMount, splitProps } from 'solid-js'
import type { JSX } from 'solid-js'
import { Portal } from 'solid-js/web'
import { Icon } from '../components/Icon'
import { ToggleSwitch } from '../components/ToggleSwitch'
import { useI18n } from '../i18n/index'
import { markDirty } from '../utils/unsavedChanges'
import './ui.css'

// What every settings tab is made of. The themes arrange these parts in the
// stylesheet, so a tab only says what it holds.

/** One subject: title and hint, then its controls. `wide` puts a table below the title. */
export function Section(props: { title: string; hint?: JSX.Element; wide?: boolean; id?: string; children: JSX.Element }) {
  return (
    <section id={props.id} class="md-section" classList={{ wide: props.wide }}>
      <header><h2 class="md-h3">{props.title}</h2><Show when={props.hint}><p>{props.hint}</p></Show></header>
      <div class="md-section-body">{props.children}</div>
    </section>
  )
}

interface FieldProps extends JSX.InputHTMLAttributes<HTMLInputElement> {
  label: string
  hint?: JSX.Element
  /** Shown inside the field, behind the value. */
  unit?: string
  /** A field for a few digits does not need the whole row. */
  short?: boolean
  invalid?: boolean
  code?: boolean
  /** Adds the eye. A signal from outside lets two fields share one. */
  secret?: [() => boolean, (visible: boolean) => void]
  /** Any other control in place of the input; gets the id its label points at. */
  control?: (id: string) => JSX.Element
}

export function Field(props: FieldProps) {
  const { translate } = useI18n()
  const [own, input] = splitProps(props, ['label', 'hint', 'unit', 'short', 'invalid', 'code', 'secret', 'control', 'type'])
  const id = createUniqueId()
  const visible = () => own.secret?.[0]() ?? false
  return (
    <div class="md-settings-field" classList={{ short: own.short }}>
      <label class="md-label" for={id}>{own.label}</label>
      <Show when={!own.control} fallback={own.control!(id)}>
        <div class="md-field-box" classList={{ unit: !!own.unit, secret: !!own.secret }}>
          <input {...input} id={id} class="md-input" classList={{ code: own.code }} type={own.secret ? (visible() ? 'text' : 'password') : own.type ?? 'text'}
            aria-invalid={own.invalid || undefined} aria-describedby={own.hint ? `${id}-hint` : undefined} />
          <Show when={own.unit}><span>{own.unit}</span></Show>
          <Show when={own.secret}>
            <button type="button" aria-label={translate(visible() ? 'set_hide_secret' : 'set_show_secret')} aria-pressed={visible()}
              onClick={() => own.secret![1](!visible())}><Icon name={visible() ? 'eyeOff' : 'eye'} /></button>
          </Show>
        </div>
      </Show>
      <Show when={own.hint}><p class="md-hint" id={`${id}-hint`}>{own.hint}</p></Show>
    </div>
  )
}

/** Fields side by side, one below the other on a phone. */
export function Fields(props: { columns?: string; children: JSX.Element }) {
  return <div class="md-fields" style={props.columns ? { '--fields': props.columns } : undefined}>{props.children}</div>
}

/** A setting that is on or off, with its switch at the end of the row. */
export function SwitchRow(props: { label: string; hint?: JSX.Element; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return (
    <div class="md-toggle-row" classList={{ disabled: props.disabled }}>
      <div onClick={() => { if (!props.disabled) props.onChange(!props.checked) }}>
        <b>{props.label}</b><Show when={props.hint}><p class="md-hint">{props.hint}</p></Show>
      </div>
      <ToggleSwitch label={props.label} checked={props.checked} disabled={props.disabled} onChange={props.onChange} />
    </div>
  )
}

/**
 * The same as part of a form with a button. A click is no input event, so the
 * unsaved-changes guard is told from here.
 */
export function ToggleRow(props: Parameters<typeof SwitchRow>[0]) {
  return <SwitchRow {...props} onChange={value => { props.onChange(value); markDirty() }} />
}

export function Actions(props: { children: JSX.Element }) {
  return <div class="md-actions">{props.children}</div>
}

/** The button of a form. Disabled while its request runs. */
export function SaveButton(props: { onClick: () => void; saving: boolean; label: string; disabled?: boolean }) {
  const { translate } = useI18n()
  return (
    <button class="md-btn primary" disabled={props.saving || props.disabled} onClick={props.onClick}>
      {props.saving ? translate('btn_saving') : props.label}
    </button>
  )
}

/** A message in a box of its own: something failed, worked, or has no effect. */
export function Notice(props: { kind?: 'bad' | 'ok' | 'info'; children: JSX.Element }) {
  return <Show when={props.children}>
    <div class={`md-notice ${props.kind ?? 'bad'}`} role={props.kind === 'ok' || props.kind === 'info' ? 'status' : 'alert'}>{props.children}</div>
  </Show>
}

export function Loading() {
  const { translate } = useI18n()
  return <div class="md-settings-loading" role="status" aria-label={translate('label_loading')}><div class="md-spinner" /></div>
}

/** A state in one word, with a dot in its colour. */
export function Status(props: { kind?: 'ok' | 'warn' | 'bad' | ''; title?: string; children: JSX.Element }) {
  return <span class={`md-status ${props.kind ?? ''}`} title={props.title}>{props.children}</span>
}

/**
 * Rows in columns. On a phone the head goes and every cell brings its own label;
 * `keep` leaves the columns alone where they are narrow enough.
 */
export function Table(props: { columns: string; head: string[]; keep?: boolean; children: JSX.Element }) {
  return (
    <div class="md-table" classList={{ keep: props.keep }} role="table" style={{ '--columns': props.columns }}>
      <div class="md-tr head" role="row"><For each={props.head}>{name => <span role="columnheader">{name}</span>}</For></div>
      {props.children}
    </div>
  )
}
export function Row(props: { children: JSX.Element }) {
  return <div class="md-tr" role="row">{props.children}</div>
}
export function Cell(props: { label?: string; actions?: boolean; children: JSX.Element }) {
  return <div role="cell" class="md-td" classList={{ actions: props.actions }} data-label={props.label}>{props.children}</div>
}

/** The few numbers a page starts with. */
export function Figures(props: { items: { label: string; value: JSX.Element; hint?: string }[] }) {
  return (
    <dl class="md-figures">
      <For each={props.items}>{item => <div><dt>{item.label}</dt><dd>{item.value}</dd><dd class="sub">{item.hint}</dd></div>}</For>
    </dl>
  )
}

/** Amounts to compare, one bar each. `percent` is what the bar shows. */
export function Bars(props: { items: { label: string; percent: number; value: string; hint?: string; tight?: boolean }[] }) {
  return (
    <div class="md-bars">
      <For each={props.items}>{item =>
        <div classList={{ tight: item.tight }}>
          <span class="md-ellipsis" title={item.label}>{item.label}</span>
          <div class="md-bar"><i style={{ width: `${Math.min(100, item.percent)}%` }} /></div>
          <b>{item.value}<Show when={item.hint}><small>{item.hint}</small></Show></b>
        </div>
      }</For>
    </div>
  )
}

/** An amount against its limit, which warns when little is left. `plain` for mere progress. */
export function Meter(props: { percent: number; label: string; plain?: boolean; children: JSX.Element }) {
  const level = () => props.plain ? '' : props.percent > 90 ? 'full' : props.percent > 75 ? 'tight' : ''
  return (
    <>
      <div class={`md-bar md-meter ${level()}`} role="progressbar" aria-label={props.label} aria-valuenow={Math.round(props.percent)} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: `${Math.min(100, props.percent)}%` }} />
      </div>
      <p class="md-hint">{props.children}</p>
    </>
  )
}

/** Names and their values, to look something up. */
export function Facts(props: { items: [string, JSX.Element][] }) {
  return <dl class="md-facts"><For each={props.items}>{([name, value]) => <><dt>{name}</dt><dd>{value}</dd></>}</For></dl>
}

/**
 * For controls that take effect at once. The page around the tabs takes every
 * input for an unsaved change and would ask on the way out; nothing in here
 * waits to be saved.
 */
export function AppliesAtOnce(props: { children: JSX.Element }) {
  return <div onInput={event => event.stopPropagation()} onChange={event => event.stopPropagation()}>{props.children}</div>
}

/**
 * The frame of every dialog in the settings. It renders outside the page: the
 * glass panels would otherwise be what a fixed overlay is measured against.
 * Without `onClose` it can only be left by doing what it asks for.
 */
export function Dialog(props: { title: string; onClose?: () => void; alert?: boolean; children: JSX.Element }) {
  const id = createUniqueId()
  let box!: HTMLDivElement
  const before = document.activeElement as HTMLElement | null
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && props.onClose) { event.stopPropagation(); props.onClose(); return }
    if (event.key !== 'Tab') return
    const stops = [...box.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]')].filter(item => !item.hasAttribute('disabled'))
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1]
    if (document.activeElement === edge || !box.contains(document.activeElement)) {
      event.preventDefault()
      ;(event.shiftKey ? stops[stops.length - 1] : stops[0])?.focus()
    }
  }
  onMount(() => {
    document.addEventListener('keydown', onKey, true)
    ;(box.querySelector<HTMLElement>('input, select') ?? box.querySelector<HTMLElement>('button'))?.focus()
  })
  onCleanup(() => { document.removeEventListener('keydown', onKey, true); before?.focus?.() })
  return (
    <Portal mount={document.getElementById('root') ?? document.body}>
      {/* Its fields have their own button, so typing here is no unsaved change of
          the page behind it. */}
      <div class="md-overlay" onClick={event => { if (event.target === event.currentTarget) props.onClose?.() }}
        onInput={event => event.stopPropagation()} onChange={event => event.stopPropagation()}>
        <div ref={box} class="md-dialog md-settings-dialog" role={props.alert ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby={id}>
          <h2 class="md-h2" id={id}>{props.title}</h2>
          {props.children}
        </div>
      </div>
    </Portal>
  )
}

/** A yes/no question before something that costs or cannot be undone. Children, such as a tick, go below the text. */
export function ConfirmDialog(props: { title: string; body: string; confirmLabel: string; danger?: boolean; busy?: boolean; onCancel: () => void; onConfirm: () => void; children?: JSX.Element }) {
  const { translate } = useI18n()
  return (
    <Dialog alert title={props.title} onClose={props.onCancel}>
      <p class="md-settings-dialog-text">{props.body}</p>
      {props.children}
      <div class="md-dialog-actions">
        <button class="md-btn" onClick={props.onCancel}>{translate('btn_cancel')}</button>
        <button class={`md-btn ${props.danger ? 'danger' : 'primary'}`} disabled={props.busy} onClick={props.onConfirm}>{props.confirmLabel}</button>
      </div>
    </Dialog>
  )
}

/** Further actions of a table row, behind three dots. */
export function RowMenu(props: { label: string; items: { label: string; danger?: boolean; run: () => void }[] }) {
  const [open, setOpen] = createSignal(false)
  let box!: HTMLDivElement
  const onPointer = (event: Event) => { if (!box.contains(event.target as Node)) setOpen(false) }
  const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && open()) { setOpen(false); box.querySelector('button')?.focus() } }
  document.addEventListener('pointerdown', onPointer)
  onCleanup(() => document.removeEventListener('pointerdown', onPointer))
  return (
    <div class="md-row-menu" ref={box} onKeyDown={onKey}>
      <button class="md-btn small quiet icon" aria-label={props.label} aria-expanded={open()} onClick={() => setOpen(value => !value)}><Icon name="more" /></button>
      <Show when={open()}>
        <div class="md-pop">
          <For each={props.items}>{item => <button classList={{ danger: item.danger }} onClick={() => { setOpen(false); item.run() }}>{item.label}</button>}</For>
        </div>
      </Show>
    </div>
  )
}
