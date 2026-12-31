/** "3 h 20 m"; empty when nothing is known, so a card can leave the line out. */
export function printTime(minutes?: number | null): string {
  if (!minutes) return ''
  const hours = Math.floor(minutes / 60)
  const rest = Math.round(minutes % 60)
  if (!hours) return `${rest} m`
  return rest ? `${hours} h ${String(rest).padStart(2, '0')} m` : `${hours} h`
}

/** The words of a description, which is stored as HTML. */
export function plainText(html: string): string {
  const parsed = new DOMParser().parseFromString(html.replace(/<\/(p|li|h\d|div)>|<br\s*\/?>/gi, '$& '), 'text/html')
  return (parsed.body.textContent ?? '').replace(/\s+/g, ' ').trim()
}
