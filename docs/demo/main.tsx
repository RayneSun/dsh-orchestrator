import { useState, useSyncExternalStore, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { ReferenceChip } from '@deepseek-ai/dsh-client-ui-primitives'
import { CardActionBar, CardDialog, DisplayReferenceView, ImageTile, type CustomViewProps } from '@demo-core/src/client/index.ts'
import { RequestView } from '@demo-core/src/dsh-client/RequestView.tsx'
import { LegacyCardView } from '@demo-core/src/dsh-client/LegacyCardView.tsx'
import { DECISION_RENDERER } from '@demo-ppt/lib/interaction.mjs'
import { createInteractionIcons } from '@demo-ppt/client/interaction-icons.jsx'
import { PptDecision } from '@demo-ppt/client/ppt-decision.jsx'
import { OutlineMarkdown } from '@demo-ppt/client/outline-rendering.jsx'
import { OutlineEditor, flushOutline } from '@demo-ppt/client/outline-editor.jsx'
import { installThemeStyles } from '@demo-theme/styles.ts'
import { createBoardView } from '../../src/client/navigation.ts'
import { NAVI_ENGLISH_NAME, NAVI_NAME } from '../../src/identity.ts'
import { Board } from '../../src/client/Board.tsx'
import type { BoardInteractionClient } from '../../src/client/interaction.ts'
import type { UiRef } from '../../src/types.ts'
import { canAdvanceProgress, childId, coreClient, demo, leadId, notesId, orchestrator, resolveDisplay } from './session.ts'
import '@fullcalendar/react/skeleton.css'
import '@fullcalendar/react/themes/breezy/palettes/indigo.css'
import '@fullcalendar/react/themes/breezy/theme.css'
import '@demo-core/src/dsh-client/surface.css'
import '@demo-ppt/client/cards.css'
import { LeadAvatar } from '../../src/client/lead-mark.tsx'
import '../../src/client/brand.css'
import '../../src/client/lead-chat.css'
import '../../src/client/styles.css'
import './shell.css'

declare const ORCHESTRATOR_DEMO_VERSION: string
installThemeStyles({ effect: (attach: () => void) => attach() })
coreClient.registerCard(DECISION_RENDERER, {
  Expanded: (props: CustomViewProps) =>
    <PptDecision {...props} CardActionBar={CardActionBar} ImageTile={ImageTile} Markdown={OutlineMarkdown} />,
})
for (const [name, icon] of Object.entries(createInteractionIcons())) coreClient.registerIcon(name, icon)

const interaction: BoardInteractionClient = {
  CardDialog, LegacyCardView,
  RequestView, client: coreClient,
  DisplayView: ({ uiRef }) => <section className="dsh-interaction-surface"><DisplayReferenceView uiRef={uiRef}
    resolveDisplay={resolveDisplay} media={demoMedia} /></section>,
}
const demoMedia = { resolve: () => undefined }
const remoteEvents = {
  $on(event: string, listener: () => void) {
    return event === 'commands/change' ? demo.subscribe(listener) : () => {}
  },
}
function openDemoSession(sessionId: string) {
  if (sessionId !== childId && sessionId !== notesId) throw new Error('找不到历史会话')
  location.hash = '/history/' + sessionId
}
function subscribeRoute(listener: () => void) {
  window.addEventListener('hashchange', listener)
  return () => window.removeEventListener('hashchange', listener)
}

type Preview = { kind: 'file'; name: string; text: string } | { kind: 'display'; uiRef: UiRef }

function downloadMarkdown(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function History({ state }: { state: ReturnType<typeof demo.getSnapshot> }) {
  const { outline, reply, runId, task } = state
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const editing = task.status === 'paused'
  const requestId = demo.requestId()

  async function send(event: FormEvent) {
    event.preventDefault()
    if (sending) return
    setSending(true)
    try {
      if (await flushOutline(childId) === false) throw new Error('大纲尚未保存，请重试')
      if (!demo.getSnapshot().outline.markdown.trim()) throw new Error('大纲不能为空')
      demo.resume(message.trim() || '已修改大纲，请继续。')
      setMessage('')
      setError('')
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setSending(false)
    }
  }

  return <>
    <div className="demo-thread">
      <div className="demo-message">{task.prompt}</div>
      {requestId && <RequestView sessionId={childId} requestId={requestId} client={coreClient.conversation} />}
      {reply && <div className="demo-message">{reply}</div>}
      {task.result && <p>{task.result}</p>}
      {editing && <form className="demo-composer" onSubmit={send}>
        <ReferenceChip appearance="file" label="修改后大纲" title={outline.file} />
        <label className="demo-input">
          <span>补充说明</span>
          <textarea value={message} onChange={event => setMessage(event.currentTarget.value)} rows={2} />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="demo-actions"><small>发送后继续原任务</small>
          <button className="demo-primary" type="submit" disabled={sending}>发送</button>
        </div>
      </form>}
    </div>
    <aside className="demo-panel dsh-ppt-outline-pane" aria-label="大纲">
      <h2>大纲</h2>
      <OutlineEditor key={runId} sessionId={childId} outline={{ ...outline, locked: !editing, confirmed: false }}
        save={(markdown: string, revision: number) => demo.saveOutline(markdown, revision, runId)}
        onSaved={() => {}} />
    </aside>
  </>
}

function App() {
  const [board, setBoard] = useState(createBoardView)
  const [view, setView] = useState<'board' | 'sched' | 'preview'>('board')
  const [preview, setPreview] = useState<Preview>()
  const state = useSyncExternalStore(demo.subscribe, demo.getSnapshot)
  const route = useSyncExternalStore(subscribeRoute, () => location.hash)
  const child = route === '#/history/' + childId && demo.hasSession(childId)
  const notes = route === '#/history/' + notesId && demo.hasSession(notesId)
  const history = child || notes
  const reply = state.task.result ?? (state.task.status === 'interrupted' ? '季度经营汇报已归档。' : '好，我先整理数据和汇报大纲。')
  const previewTitle = preview?.kind === 'file' ? preview.name : '可视化'
  const openPreview = (resource: Preview) => { setPreview(resource); setView('preview') }
  function restart(scenario: Parameters<typeof demo.restart>[0]) {
    setBoard(createBoardView())
    setView('board')
    setPreview(undefined)
    demo.restart(scenario)
    location.hash = '/main'
  }

  return <main className="demo-page">
    <header className="demo-header">
      <div className="demo-brand"><div><h1>{NAVI_ENGLISH_NAME} 任务看板</h1><small>v{ORCHESTRATOR_DEMO_VERSION} · 示例会话</small></div></div>
      <div className="demo-controls">
        <button type="button" onClick={() => restart('progress')}>演示任务进度</button>
        <button type="button" onClick={() => restart('outline')}>演示大纲交接</button>
        {!history && canAdvanceProgress(state.task) &&
          <button type="button" onClick={demo.advanceProgress}>推送下一条进度</button>}
        {state.task.status === 'running' && <button type="button" onClick={demo.complete}>模拟任务完成</button>}
      </div>
    </header>
    <section className="demo-workspace" aria-label={history ? '历史会话' : '主会话'}>
      <header className="demo-session-header">
        <div className="demo-session-title">
          {history && <a href="#/main">‹ 返回{NAVI_NAME}</a>}
          <h2>{child ? state.conv.title : notes ? '整理会议纪要' : NAVI_NAME}</h2>
        </div>
        {!history && <div className="dsho-controls">
          <button className="dsho-headerButton" aria-pressed={view === 'board'} onClick={() => setView('board')}>子会话</button>
          <button className="dsho-headerButton" aria-pressed={view === 'sched'} onClick={() => setView('sched')}>日程</button>
          {preview && <button className="dsho-headerButton" aria-pressed={view === 'preview'} onClick={() => setView('preview')}>{previewTitle}</button>}
        </div>}
        {history && <a href="#/main" target="_blank" rel="noopener">在新窗口查看主会话 ↗</a>}
      </header>
      <div className="demo-stage">
        {child ? <History key={state.runId} state={state} /> : notes ? <div className="demo-thread">
          <div className="demo-message">提取会议决议与负责人。</div><p>整理了 3 项待办。</p>
        </div> : <div className="demo-thread">
          <div className="demo-message">{state.task.prompt}</div>
          <p className="demo-lead-reply"><LeadAvatar />{reply}</p>
        </div>}
        <aside className="demo-panel demo-board" aria-label="主会话任务看板" hidden={history || view === 'preview'}>
          <Board view={view === 'sched' ? 'sched' : 'board'} visible={!history && view !== 'preview'}
            key={state.runId} sessionId={leadId} orchestrator={orchestrator} remoteEvents={remoteEvents}
            state={board} enterChild={async conv => openDemoSession(conv.childSessionId)} interaction={interaction}
            resources={{
              async file(conv, path, action) {
                if (conv.childSessionId !== childId || path !== state.outline.file) throw Error('找不到示例文件')
                if (action === 'download') return downloadMarkdown(path, state.outline.markdown)
                openPreview({ kind: 'file', name: path, text: state.outline.markdown })
              },
              display(conv, task) {
                if (conv.childSessionId !== childId || !task.uiRef) throw Error('找不到示例结果')
                openPreview({ kind: 'display', uiRef: task.uiRef })
              },
            }} />
        </aside>
        {!history && view === 'preview' && preview && <aside className="demo-panel demo-preview" aria-label={previewTitle}>
          {preview.kind === 'file'
            ? <><h2>{preview.name}</h2><pre>{preview.text}</pre></>
            : <interaction.DisplayView sessionId={childId} uiRef={preview.uiRef} />}
        </aside>}
      </div>
    </section>
  </main>
}

createRoot(document.getElementById('root')!).render(<App />)
