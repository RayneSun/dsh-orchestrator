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
export function workerNoticeIds(turnEvents: readonly SessionEvent[]): Set<string> {
  return new Set(turnEvents.flatMap(event => event.type === 'user/message'
    && event.data.source.kind === 'orchestrator' && event.data.source.form === 'notice' ? [String(event.data.id)] : []))
}

export async function presentedPaths(files: Presented['data']['files']): Promise<Map<string, number>> {
  const paths = await Promise.all(files.map(({ path }) => isAbsolute(path) ? realpath(path).catch(() => undefined) : undefined))
  const indices = new Map<string, number>()
  paths.forEach((path, index) => { if (path !== undefined) indices.set(path, index) })
  return indices
}

export async function matchesWorkerArtifact(artifact: ArtifactDelivery, workspace: string): Promise<boolean> {
  try {
    const current = await inspectWorkerArtifact(workspace, artifact.path)
    return current.canonicalPath === artifact.canonicalPath && current.sha256 === artifact.sha256
  } catch { return false }
}
