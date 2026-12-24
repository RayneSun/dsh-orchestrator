import React, { useState } from 'react'
import { fileAddressFor, fileMediaUrl } from '@deepseek-ai/dsh-util-workspace-path'
import { relativePathSchema, type TaskSnapshot } from '../../types.ts'
import type { Navigation } from '../navigation.ts'
import type { Conversation } from './projection.ts'

export const DISPLAY_KIND = 'orchestratorDisplay'
export type FileAction = 'preview' | 'download'
export type Resources = {
  file(conv: Conversation, path: string, action: FileAction): Promise<string | void>
  display(conv: Conversation, task: TaskSnapshot): void
}

async function downloadFile(ctx: any, owner: string, path: string, absolute: string, check?: () => void) {
  const files = ctx.remote.workspaceFiles
  const result = await ctx.fileActions.save({
    url: fileMediaUrl(document.baseURI, absolute) ?? absolute,
    name: path.split(/[\\/]/).at(-1),
    async read(signal: AbortSignal) {
      const bytes = await files.readBytes(owner, path, {}, signal)
      check?.()
      if (!bytes.ok) throw Error(bytes.error?.message ?? '无法读取文件，请检查文件大小和访问权限')
      return new Blob([new Uint8Array(bytes.value.data)])
    },
  }, 'download')
  if (result.status !== 'cancelled') return result.status === 'requested' ? '已开始下载' : '已保存'
}

type PresentedFile = { seq: number; index: number; path: string }
type Turns = ReadonlyMap<unknown, { data: { get(key: 'deliverables'): { presented?: PresentedFile[] } | undefined } }>
const presentedPaths = new WeakMap<Turns, Map<string, string>>()

// 每份时间线快照只索引一次，避免每张文件卡在流式回复时分别遍历历史。
function presentedPath(turns: Turns, sessionId: string, actionUrl: string) {
  const args = new URLSearchParams(actionUrl.split('?')[1])
  if (args.get('sessionId') !== sessionId) return
  let paths = presentedPaths.get(turns)
  if (!paths) {
    paths = new Map()
    for (const turn of turns.values()) {
      for (const file of turn.data.get('deliverables')?.presented ?? []) {
        paths.set(file.seq + '/' + file.index, file.path)
      }
    }
    presentedPaths.set(turns, paths)
  }
  return paths.get(args.get('seq') + '/' + args.get('index'))
}

// 只取原生 present 事件声明的路径，坐标与宿主文件卡保持一致。
export function PresentedDownload({ ctx, sessionId, actionUrl, useChat }: any) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const path = useChat(({ timeline }: any) => presentedPath(timeline.turns, sessionId, actionUrl))
  if (!path) return null
  return <>
    <button className="dsho-download" type="button" disabled={busy} aria-label={'下载 ' + path.split(/[\\/]/).at(-1)}
      title="下载" onClick={async event => {
        event.stopPropagation()
        setBusy(true)
        setError('')
        try {
          const stat = await ctx.remote.workspaceFiles.stat(sessionId, path)
          if (!stat.ok || !stat.value.absolutePath) throw Error('文件不存在或无权访问')
          await downloadFile(ctx, sessionId, path, stat.value.absolutePath)
        } catch (e) { setError(e instanceof Error ? e.message : '下载失败') }
        finally { setBusy(false) }
      }}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M12 3v12m-5-5 5 5 5-5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4"/>
      </svg>
    </button>
    {error && <small role="alert">{error}</small>}
  </>
}

export function createResources(ctx: any, navigation: Navigation, lead: string): Resources {
  function check(conv: Conversation) {
    if (lead !== conv.parentSessionId || !conv.childSessionId || !navigation.ready(lead)) {
      throw Error('来源会话已变化，请返回看板重试')
    }
  }
  return {
    async file(conv, path, action) {
      check(conv)
      if (!relativePathSchema.safeParse(path).success || /^[\\/]|^[a-z]:|[\x00-\x1f]/i.test(path)) throw Error('文件路径无效')
      const owner = conv.childSessionId
      const stat = await ctx.remote.workspaceFiles.stat(owner, path)
      check(conv)
      if (!stat.ok || !stat.value.absolutePath) throw Error(stat.error?.message ?? '文件不存在或无权访问，请在子会话中检查')
      const absolute = stat.value.absolutePath
      if (action === 'preview') {
        ctx.sidebarRight.openResource(fileAddressFor(owner, conv.workspaceDir, absolute), { destination: 'sidebar' })
        return
      }
      return downloadFile(ctx, owner, path, absolute, () => check(conv))
    },
    display(conv, task) {
      check(conv)
      if (task.parentSessionId !== lead || task.conversationId !== conv.id) throw Error('展示来源无效')
      const params = { lead, conversationId: conv.id, taskId: task.id, ref: task.uiRef ?? 'legacy' }
      ctx.sidebarRight.openContent(DISPLAY_KIND, params, { key: JSON.stringify(params), destination: 'sidebar' })
    },
  }
}

export function ArtifactCard({ path, label, run }: {
  path: string; label?: string; run: (action: FileAction) => Promise<void>
}) {
  const [busy, setBusy] = useState<FileAction>()
  const name = path.split(/[\\/]/).at(-1) ?? path
  const ext = name.includes('.') ? name.split('.').at(-1)?.toUpperCase() : '文件'
  const action = (type: FileAction) => (event: React.MouseEvent) => {
    event.stopPropagation()
    setBusy(type)
    void run(type).finally(() => setBusy(undefined))
  }
  return <span className="dsho-file">
    <button type="button" disabled={!!busy} onClick={action('preview')} title={path}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8m-8 4h5"/></svg>
      <span><strong>{label || name}</strong><small>{busy === 'preview' ? '正在打开…' : ext}</small></span>
    </button>
    <button type="button" disabled={!!busy} onClick={action('download')} aria-label={`下载 ${name}`} title="下载">
      {busy === 'download' ? '…' : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></svg>}
    </button>
  </span>
}
