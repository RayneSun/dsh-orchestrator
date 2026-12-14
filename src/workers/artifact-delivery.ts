import { createHash } from 'node:crypto'
import { constants, open, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ArtifactDelivery } from '../types.ts'

export async function inspectWorkerArtifact(workspace: string, path: string, signal?: AbortSignal) {
  const root = await realpath(workspace)
  const canonicalPath = await realpath(resolve(root, path))
  const child = relative(root, canonicalPath)
  if (!child || isAbsolute(child) || child === '..' || child.startsWith('..' + sep)) {
    throw new Error('制品必须位于 Worker 工作区内')
  }
  const file = await open(canonicalPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await file.stat()
    if (!before.isFile()) throw new Error('制品必须为普通文件')
    const digest = createHash('sha256')
    for await (const chunk of file.createReadStream({ autoClose: false, signal })) digest.update(chunk)
    const after = await stat(canonicalPath)
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error('读取期间制品发生变更')
    return { canonicalPath, sha256: digest.digest('hex') }
  } finally {
    await file.close()
  }
}

export type Presented = Extract<SessionEvent, { type: 'deliverables/presented' }>
export function noticeIdsForPresentation(history: readonly SessionEvent[], event: Presented): Set<string> {
  const ids = new Set<string>()
  for (const entry of history) {
    if (entry.seq >= event.seq) break
    if (entry.type === 'turn/start' || entry.type === 'turn/end') ids.clear()
    if (entry.type === 'user/message' && entry.data.source.kind === 'orchestrator' && entry.data.source.form === 'notice') ids.add(String(entry.data.id))
  }
  return ids
}

export async function presentedArtifactIndex(artifact: ArtifactDelivery, workspace: string, files: Presented['data']['files']): Promise<number> {
  try {
    const current = await inspectWorkerArtifact(workspace, artifact.path)
    if (current.canonicalPath !== artifact.canonicalPath || current.sha256 !== artifact.sha256) return -1
    const paths = await Promise.all(files.map(async ({ path }) =>
      isAbsolute(path) ? await realpath(path).catch(() => undefined) : undefined))
    return paths.lastIndexOf(current.canonicalPath)
  } catch { return -1 }
}
