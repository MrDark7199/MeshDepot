import { createSignal } from 'solid-js'

/** A media query as a signal, with one listener for the whole app. */
function watch(media: string) {
  const query = window.matchMedia(media)
  const [matches, setMatches] = createSignal(query.matches)
  query.addEventListener('change', event => setMatches(event.matches))
  return matches
}

// The same widths the stylesheets switch at.
/** True on a phone-sized window, for what a stylesheet alone cannot decide. */
export const isNarrow = watch('(max-width: 760px)')
/** True while the bar on top shows its sections as icons. */
export const isCompact = watch('(max-width: 1040px)')
