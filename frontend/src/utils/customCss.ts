/** The id of the style element the account's own stylesheet lives in. */
const STYLE_ELEMENT_ID = 'meshdepot-custom-css'

/**
 * Puts the account's stylesheet into the document, replacing whatever was there.
 *
 * It used to be written only when the appearance form was saved, which meant it
 * was gone after the next reload while the text was still sitting in the form -
 * the setting looked kept and behaved as if it were not. It now comes with the
 * session user, so the same call runs on login and on every page load.
 *
 * Note for anyone writing one: the theme variables have no weight of their own, so
 * a plain :root { --accent: ... } wins. Only an accent picked in the appearance
 * settings sits inline on <html> and takes !important to beat.
 */
export function applyCustomCss(css: string) {
  let element = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null
  if (!css) {
    element?.remove()
    return
  }
  if (!element) {
    element = document.createElement('style')
    element.id = STYLE_ELEMENT_ID
    document.head.appendChild(element)
  }
  element.textContent = css
}
