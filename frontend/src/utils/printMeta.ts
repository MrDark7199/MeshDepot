import { lowerExt } from '../constants/fileFormats'
import type { DesignFileEntry, GcodeMeta } from '../types'

/**
 * The settings that stand for a whole version: those of a file that can be
 * printed as it is, else of a sliced 3MF project, else of any project.
 */
export function leadingPrintMeta(entries: DesignFileEntry[]): GcodeMeta | undefined {
  const known = entries.filter(entry => entry.gcode_meta)
  return (known.find(entry => lowerExt(entry.filename) !== '3mf')
    ?? known.find(entry => entry.gcode_meta!.print_time)
    ?? known[0])?.gcode_meta
}
