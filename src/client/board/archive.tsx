import React, { useId, useLayoutEffect, useRef, useState } from 'react'
import type { Conversation } from './projection.ts'

export function ArchiveButton({ onClick }: { onClick: () => void }) {
  const [tip, setTip] = useState<DOMRect>()
  return <button type="button" className="dsho-archive" aria-label="归档会话"
    onMouseEnter={e => setTip(e.currentTarget.getBoundingClientRect())} onMouseLeave={() => setTip(undefined)}
    onFocus={e => setTip(e.currentTarget.getBoundingClientRect())} onBlur={() => setTip(undefined)}
    onClick={() => { setTip(undefined); onClick() }}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="2" y="3" width="20" height="5" rx="1.5" />
      <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4" />
    </svg>
    {tip && <span aria-hidden style={{ top: tip.top - 36, left: Math.min(tip.left - 24, window.innerWidth - 84) }}>归档会话</span>}
  </button>
}

export function ArchiveDialog({ conv, onClose, onConfirm }: {
  conv: Conversation; onClose: () => void; onConfirm: () => Promise<void>
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const title = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const stop = !!conv.activeTaskId || conv.hasActiveSchedule
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  async function confirm() {
    if (busy) return
    setBusy(true)
    try { await onConfirm() }
    catch (e) {
      setError(e instanceof Error ? e.message : '归档失败，请重试')
      setBusy(false)
    }
  }
  return <dialog ref={ref} className="dsho-archiveDialog" aria-labelledby={title}
    onCancel={e => { e.preventDefault(); if (!busy) onClose() }}>
    <h3 id={title}>{stop ? '停止并归档' : '归档'}「{conv.title}」？</h3>
    <p>{conv.activeTaskId && '当前任务将立即停止。'}{conv.hasActiveSchedule && '关联的定时任务将停止。'}
      此会话将从子会话列表中移除，归档后无法恢复。{!stop && '已交付的文件仍可下载。'}</p>
    {error && <p role="alert" className="dsho-error">{error}</p>}
    <footer>
      <button type="button" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" disabled={busy} onClick={confirm}>{busy ? '归档中…' : stop ? '停止并归档' : '确认归档'}</button>
    </footer>
  </dialog>
}
