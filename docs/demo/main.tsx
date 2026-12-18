import { useState, useSyncExternalStore, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { ReferenceChip } from '@deepseek-ai/dsh-client-ui-primitives'
import { CardActionBar, CardDialog, ImageTile, type CustomViewProps } from '@demo-core/src/client/index.ts'
import { RequestView } from '@demo-core/src/dsh-client/RequestView.tsx'
import { LegacyCardView } from '@demo-core/src/dsh-client/LegacyCardView.tsx'
import { DisplayReference } from '@demo-core/src/dsh-client/Surface.tsx'
import { DECISION_RENDERER } from '@demo-ppt/lib/interaction.mjs'
import { createInteractionIcons } from '@demo-ppt/client/interaction-icons.jsx'
import { PptDecision } from '@demo-ppt/client/ppt-decision.jsx'
import { OutlineMarkdown } from '@demo-ppt/client/outline-rendering.jsx'
import { OutlineEditor, flushOutline } from '@demo-ppt/client/outline-editor.jsx'
import { installThemeStyles } from '@demo-theme/styles.ts'
import { Board } from '../../src/client/Board.tsx'
import type { BoardInteractionClient } from '../../src/client/interaction.ts'
import { childId, coreClient, demo, leadId, notesId, orchestrator } from './session.ts'
import '@fullcalendar/react/skeleton.css'
import '@fullcalendar/react/themes/breezy/palettes/indigo.css'
import '@fullcalendar/react/themes/breezy/theme.css'
import '@demo-core/src/dsh-client/surface.css'
import '@demo-ppt/client/cards.css'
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
  RequestView: props => <RequestView {...props} client={coreClient} />,
  DisplayView: props => <section className="dsh-interaction-surface"><DisplayReference {...props} client={coreClient} /></section>,
}
const remoteEvents = {
  $on(event: string, listener: () => void) {
    return event === 'commands/change' ? demo.subscribe(listener) : () => {}
  },
}
const uiWorkspace = {
  openSession(sessionId: string) {
    if (sessionId !== childId && sessionId !== notesId) throw new Error('找不到历史会话')
    location.hash = '/history/' + sessionId
  },
}
function subscribeRoute(listener: () => void) {
  window.addEventListener('hashchange', listener)
  return () => window.removeEventListener('hashchange', listener)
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
  const state = useSyncExternalStore(demo.subscribe, demo.getSnapshot)
  const route = useSyncExternalStore(subscribeRoute, () => location.hash)
  const child = route === '#/history/' + childId
  const notes = route === '#/history/' + notesId
  const history = child || notes
  const restart = () => { demo.restart(); location.hash = '/main' }

  return <main className="demo-page">
    <header className="demo-header">
      <div><h1>Orchestrator 任务看板</h1><small>v{ORCHESTRATOR_DEMO_VERSION} · 示例会话</small></div>
      <div className="demo-controls">
        {history && <a href="#/main">返回主会话</a>}
        <button type="button" onClick={restart}>重新演示</button>
        {state.task.status === 'running' && <button type="button" onClick={demo.complete}>模拟任务完成</button>}
      </div>
    </header>
    <section className="demo-workspace" aria-label={history ? '历史会话' : '主会话'}>
      <header className="demo-session-header">
        <h2>{child ? state.conv.title : notes ? '整理会议纪要' : '季度经营分析会'}</h2>
        {history && <a href="#/main" target="_blank" rel="noopener">在新窗口查看主会话 ↗</a>}
      </header>
      <div className="demo-stage">
        {child ? <History key={state.runId} state={state} /> : notes ? <div className="demo-thread">
          <div className="demo-message">提取会议决议与负责人。</div><p>整理了 3 项待办。</p>
        </div> : <div className="demo-thread">
          <div className="demo-message">{state.task.prompt}</div>
          <p>{state.task.result ?? '好，我先整理数据和汇报大纲。'}</p>
        </div>}
        <aside className="demo-panel demo-board" aria-label="主会话任务看板" hidden={history}>
          <Board key={state.runId} sessionId={leadId} orchestrator={orchestrator} remoteEvents={remoteEvents}
            uiWorkspace={uiWorkspace} interaction={interaction} />
        </aside>
      </div>
    </section>
  </main>
}

createRoot(document.getElementById('root')!).render(<App />)
