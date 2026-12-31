export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(1) + ' GB'
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB'
  if (bytes >= 1024) return (bytes / 1024).toFixed(0) + ' KB'
  return bytes + ' B'
}

/** Shortest design update interval the backend accepts (scheduler.DesignUpdateMinDays). */
export const DESIGN_UPDATE_MIN_DAYS = 7
