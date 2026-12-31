/**
 * Reads the details of a package made by another MeshDepot (.meshdepot.zip)
 * without unpacking it: design.json, the title picture, and the directory of the
 * ZIP for the number of files. Everything is checked again on the server; this is
 * only what is shown before importing.
 */

export interface PackageInfo {
  name: string
  author: string
  sourceUrl: string
  version: string
  fileCount: number
  sizeBytes: number
  imageCount: number
  hasDescription: boolean
  hasLicense: boolean
  /** The title picture, if there is one. */
  cover?: Blob
}

interface Entry { name: string; method: number; packed: number; size: number; offset: number }

/** design.json holds the description, but no more than text. */
const MAX_DETAILS = 4 * 1024 * 1024
const MAX_COVER = 32 * 1024 * 1024
/** The end of a ZIP: 22 bytes, and a comment of up to 65535. */
const MAX_END = 22 + 65535

const viewOf = async (blob: Blob) => new DataView(await blob.arrayBuffer())

/** The directory of the archive, or null when the file is no ZIP. */
async function readDirectory(file: File): Promise<Entry[] | null> {
  const end = await viewOf(file.slice(Math.max(0, file.size - MAX_END)))
  let at = end.byteLength - 22
  while (at >= 0 && end.getUint32(at, true) !== 0x06054b50) at--
  if (at < 0) return null
  const size = end.getUint32(at + 12, true)
  const start = end.getUint32(at + 16, true)
  const directory = await viewOf(file.slice(start, start + size))
  const entries: Entry[] = []
  for (let position = 0; position + 46 <= directory.byteLength && directory.getUint32(position, true) === 0x02014b50;) {
    const nameLength = directory.getUint16(position + 28, true)
    entries.push({
      name: new TextDecoder().decode(new Uint8Array(directory.buffer, position + 46, Math.min(nameLength, directory.byteLength - position - 46))),
      method: directory.getUint16(position + 10, true),
      packed: directory.getUint32(position + 20, true),
      size: directory.getUint32(position + 24, true),
      offset: directory.getUint32(position + 42, true),
    })
    position += 46 + nameLength + directory.getUint16(position + 30, true) + directory.getUint16(position + 32, true)
  }
  return entries
}

async function readEntry(file: File, entry: Entry, limit: number): Promise<Blob | null> {
  if (entry.size > limit || entry.packed > limit) return null
  // The local header has name and extra fields of its own length.
  const header = await viewOf(file.slice(entry.offset, entry.offset + 30))
  if (header.byteLength < 30) return null
  const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true)
  const content = file.slice(start, start + entry.packed)
  if (entry.method === 0) return content
  if (entry.method !== 8) return null
  return new Response(content.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob()
}

const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''

/** The details of a package, or null for any other file. */
export async function readPackage(file: File): Promise<PackageInfo | null> {
  if (!/\.zip$/i.test(file.name)) return null
  try {
    const entries = await readDirectory(file)
    // Packing an unpacked package again puts one folder around everything.
    const details = entries?.find(entry => /^([^/]+\/)?design\.json$/.test(entry.name))
    if (!entries || !details) return null
    const folder = details.name.slice(0, -'design.json'.length)
    const content = await (await readEntry(file, details, MAX_DETAILS))?.text()
    const manifest = JSON.parse(content ?? 'null')
    if (typeof manifest?.format !== 'number') return null
    const files = entries.filter(entry => entry.name.startsWith(`${folder}files/`) && !entry.name.endsWith('/'))
    const images: unknown[] = Array.isArray(manifest.images) ? manifest.images : []
    const coverName = text(manifest.cover) || text(images[0])
    const cover = coverName ? entries.find(entry => entry.name === folder + coverName) : undefined
    return {
      name: text(manifest.name) || file.name,
      author: text(manifest.author),
      sourceUrl: text(manifest.source_url),
      version: text(manifest.version),
      fileCount: files.length,
      sizeBytes: files.reduce((sum, entry) => sum + entry.size, 0),
      imageCount: images.length,
      hasDescription: !!text(manifest.description),
      hasLicense: !!text(manifest.license),
      cover: cover && await readEntry(file, cover, MAX_COVER) || undefined,
    }
  } catch {
    // Damaged, or something else that happens to end in .zip.
    return null
  }
}
