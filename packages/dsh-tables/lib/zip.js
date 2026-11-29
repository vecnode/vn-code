/**
 * dsh-tables — the ZIP container for a `.docx`, hand-written.
 *
 * A `.docx` is an OPC package, which is a ZIP, and this package ships no
 * dependency, so the container is forty lines of little-endian fields around
 * `zlib.deflateRawSync`. Duplicated from `dsh-research/lib/docx/zip.js` on
 * purpose: bundles here do not import each other.
 *
 * The four rules that decide whether Word opens the file:
 *
 *   1. the CRC-32 is right, or Word says "corrupt" with no clue;
 *   2. the timestamp is FIXED (the DOS epoch), so two builds are byte-identical;
 *   3. the entry order is sorted by name, so the directory cannot move;
 *   4. an entry claims no feature it does not use - no ZIP64, no data descriptor.
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib'

const DOS_TIME = 0
const DOS_DATE = 0x0021
const METHOD_DEFLATE = 8
const LOCAL_SIGNATURE = 0x04034b50
const CENTRAL_SIGNATURE = 0x02014b50
const END_SIGNATURE = 0x06054b50
const UTF8_FLAG = 0x0800

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

/** The CRC-32 of a buffer, as the ZIP format defines it. */
export function crc32(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  let crc = 0xffffffff
  for (let index = 0; index < bytes.length; index += 1) crc = CRC_TABLE[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** A ZIP name: forward slashes, no leading slash. */
function entryName(name) {
  return String(name).replace(/\\/g, '/').replace(/^\/+/, '')
}

/**
 * Pack entries into a ZIP.
 *
 * @param entries - a Map of name to Buffer/string, or an array of `[name, content]`.
 * @returns the archive.
 */
export function packZip(entries) {
  const pairs = [...(entries instanceof Map ? entries.entries() : entries ?? [])].map(([name, content]) => [
    entryName(name),
    Buffer.isBuffer(content) ? content : Buffer.from(content ?? ''),
  ])
  pairs.sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))

  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of pairs) {
    const compressed = deflateRawSync(content, { level: 9 })
    const header = Buffer.alloc(30)
    header.writeUInt32LE(LOCAL_SIGNATURE, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(UTF8_FLAG, 6)
    header.writeUInt16LE(METHOD_DEFLATE, 8)
    header.writeUInt16LE(DOS_TIME, 10)
    header.writeUInt16LE(DOS_DATE, 12)
    header.writeUInt32LE(crc32(content), 14)
    header.writeUInt32LE(compressed.length, 18)
    header.writeUInt32LE(content.length, 22)
    header.writeUInt16LE(name.length, 26)
    header.writeUInt16LE(0, 28)
    locals.push(header, Buffer.from(name, 'utf8'), compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(CENTRAL_SIGNATURE, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(UTF8_FLAG, 8)
    central.writeUInt16LE(METHOD_DEFLATE, 10)
    central.writeUInt16LE(DOS_TIME, 12)
    central.writeUInt16LE(DOS_DATE, 14)
    central.writeUInt32LE(crc32(content), 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(content.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, Buffer.from(name, 'utf8'))

    offset += header.length + name.length + compressed.length
  }

  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(END_SIGNATURE, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(pairs.length, 8)
  end.writeUInt16LE(pairs.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, directory, end])
}

/**
 * Read a ZIP back into its parts, verifying every CRC.
 *
 * The check uses this, and so does `table_read` when it inspects a committed
 * `.docx`: a package that does not read back is a document nobody can open.
 */
export function unpackZip(buffer) {
  const archive = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? [])
  let end = -1
  for (let index = archive.length - 22; index >= Math.max(0, archive.length - 65557); index -= 1) {
    if (archive.readUInt32LE(index) === END_SIGNATURE) {
      end = index
      break
    }
  }
  if (end === -1) throw new Error('not a ZIP: no end-of-central-directory record')
  const count = archive.readUInt16LE(end + 10)
  let cursor = archive.readUInt32LE(end + 16)
  const files = new Map()
  for (let index = 0; index < count; index += 1) {
    if (archive.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) throw new Error('not a ZIP: entry ' + index + ' has no central header')
    const method = archive.readUInt16LE(cursor + 10)
    const crc = archive.readUInt32LE(cursor + 16)
    const compressedSize = archive.readUInt32LE(cursor + 20)
    const size = archive.readUInt32LE(cursor + 24)
    const nameLength = archive.readUInt16LE(cursor + 28)
    const extraLength = archive.readUInt16LE(cursor + 30)
    const commentLength = archive.readUInt16LE(cursor + 32)
    const localOffset = archive.readUInt32LE(cursor + 42)
    const name = archive.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8')
    const localNameLength = archive.readUInt16LE(localOffset + 26)
    const localExtraLength = archive.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + localNameLength + localExtraLength
    const raw = archive.subarray(start, start + compressedSize)
    const bytes = method === 0 ? Buffer.from(raw) : method === METHOD_DEFLATE ? inflateRawSync(raw) : null
    if (bytes === null) throw new Error('this ZIP uses compression method ' + method + ': ' + name)
    if (bytes.length !== size) throw new Error('ZIP entry ' + name + ' is ' + bytes.length + ' bytes, its directory says ' + size)
    if (crc32(bytes) !== crc) throw new Error('ZIP entry ' + name + ' fails its CRC-32')
    files.set(name, bytes)
    cursor += 46 + nameLength + extraLength + commentLength
  }
  return files
}
