import { closeSync, constants, fstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseEntry, type EntryMetadata } from './frontmatter.ts'

const headerBytes = 4 * 1024
const documentBytes = 64 * 1024
const summaryBytes = { profile: 2 * 1024, personal: 4 * 1024 } as const
type MemorySummary = keyof typeof summaryBytes

export type MemoryEntry = EntryMetadata & { id: string }

export function ifPresent<T>(read: () => T, skipUnreadable = false): T | undefined {
  try { return read() }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (skipUnreadable && (code === 'EACCES' || code === 'EPERM')) return
    if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'ELOOP') throw error
  }
}

function validSegment(segment: string): boolean {
  return !!segment && !segment.startsWith('.') && !/[\\:\u0000-\u001f\u007f]|[. ]$/u.test(segment)
}

function memoryDirectory(segment: string): boolean {
  return validSegment(segment) && segment.toLowerCase() !== 'references'
}

export function canonicalChild(path: string): boolean {
  return ifPresent(() => realpathSync.native(path)) === path
}

export function readText(path: string, buffer: Buffer, truncate = false): string | undefined {
  if (!canonicalChild(path)) return
  return ifPresent(() => {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const file = fstatSync(fd)
      if (!file.isFile() || !canonicalChild(path)) return
      const current = statSync(path)
      if (file.dev !== current.dev || file.ino !== current.ino) return
      if (!truncate && file.size >= buffer.length) throw new Error('Markdown 超出读取上限，请通过宿主文件工具按需查看。')
      let length = 0
      while (length < buffer.length) {
        const read = readSync(fd, buffer, length, buffer.length - length, length)
        if (!read) break
        length += read
      }
      if (!truncate && length === buffer.length) throw new Error('Markdown 超出读取上限，请通过宿主文件工具按需查看。')
      return buffer.toString('utf8', 0, length)
    } finally { closeSync(fd) }
  })
}

function idSegments(id: string): string[] {
  const segments = id.split('/')
  if (!validSegment(segments.at(-1) ?? '') || !segments.slice(0, -1).every(memoryDirectory)) {
    throw new Error('无效的记忆 ID，请使用目录列出的条目 ID。')
  }
  return segments
}

function referenceSegments(reference: string): string[] {
  const segments = reference.split('/')
  if (!segments.every(validSegment) || !/\.(?:md|txt)$/u.test(segments.at(-1) ?? '')) {
    throw new Error('引用路径应指向该条目 references/ 下的 Markdown 或文本文件。')
  }
  return segments
}

export class MemoryStore {
  readonly root: string

  constructor(root: string) {
    this.root = root
  }

  private physicalRoot() {
    return canonicalChild(this.root) ? this.root : undefined
  }

  *catalog(signal?: AbortSignal): Generator<MemoryEntry> {
    const root = this.physicalRoot()
    if (!root) return
    const buffer = Buffer.alloc(headerBytes)

    function* walk(directory: string, segments: string[]): Generator<MemoryEntry> {
      const items = ifPresent(() => canonicalChild(directory) ? readdirSync(directory, { withFileTypes: true }) : [], true) ?? []
      for (const item of items.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
        signal?.throwIfAborted()
        if (segments.length === 0 && ['skills', 'profile.md', 'persona.md', 'personal.md'].includes(item.name)) continue
        const path = join(directory, item.name)
        if (item.isDirectory() && memoryDirectory(item.name)) yield* walk(path, [...segments, item.name])
        if (!item.isFile() || !item.name.endsWith('.md')) continue
        const name = item.name.slice(0, -3)
        if (!validSegment(name)) continue
        const metadata = ifPresent(() => parseEntry(readText(path, buffer, true) ?? '')?.metadata, true)
        if (!metadata) continue
        const parts = [...segments, name]
        const id = segments[0] === 'memory' ? parts.slice(1).join('/') : `./${parts.join('/')}`
        yield { id, ...metadata }
      }
    }

    yield* walk(root, [])
  }

  private summaryFile(name: MemorySummary): string {
    if (name === 'profile') return 'profile.md'
    const persona = join(this.root, 'persona.md')
    const legacy = join(this.root, 'personal.md')
    return !ifPresent(() => statSync(persona)) && canonicalChild(legacy) ? 'personal.md' : 'persona.md'
  }

  startupSummary(name: MemorySummary): { file: string; text: string } | undefined {
    const root = this.physicalRoot()
    if (!root) return
    const limit = summaryBytes[name]
    const file = this.summaryFile(name)
    const text = readText(join(root, file), Buffer.alloc(limit + 1), true)
    if (text === undefined) return
    const body = Buffer.byteLength(text) > limit ? '' : text.replace(/^<!-- dsh-(?:hippocampus|ciri):startup-context -->[ \t]*\r?\n?/gmu, '').trim()
    return { file, text: body }
  }

  readSummary(name: MemorySummary) {
    const root = this.physicalRoot()
    if (!root) return
    const path = join(root, this.summaryFile(name))
    const text = readText(path, Buffer.alloc(documentBytes + 1))
    if (text !== undefined) return { path, text: text.trim() }
  }

  readEntry(id: string, reference?: string) {
    const fromRoot = id.startsWith('./')
    const segments = idSegments(fromRoot ? id.slice(2) : id)
    if (fromRoot && (segments.length > 1 ? ['memory', 'skills'].includes(segments[0]) : ['profile', 'persona', 'personal'].includes(segments[0]))) return
    const referenceParts = reference === undefined ? undefined : referenceSegments(reference)
    const root = this.physicalRoot()
    if (!root) return
    const base = join(fromRoot ? root : join(root, 'memory'), ...segments)
    const path = `${base}.md`
    const buffer = Buffer.alloc(documentBytes + 1)
    const header = parseEntry(readText(path, buffer.subarray(0, headerBytes), true) ?? '')
    if (!header) return
    if (referenceParts) {
      const referencePath = join(base, 'references', ...referenceParts)
      const text = readText(referencePath, buffer)
      if (text !== undefined) return { path: referencePath, text: text.trim() }
      return
    }
    const entry = parseEntry(readText(path, buffer) ?? '')
    if (entry) return { path, text: entry.body }
  }
}
