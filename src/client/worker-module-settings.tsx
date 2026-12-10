import React from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { workerModulesSchema, type WorkerModules } from '../workers/modules.ts'

export const WORKER_MODULES_FIELD = 'workerModules'
export type CheckWorkerTools = (tools: string[]) => Promise<string[]>

interface ModuleDraft {
  id: string
  description: string
  enabled: boolean
  tools: string
  skills: string
}

const names = (input: string) => [...new Set(input.split(/[\s,，]+/u).filter(Boolean))]
const readDrafts = (text?: string): ModuleDraft[] => JSON.parse(text || '[]')
function validateDrafts(drafts: ModuleDraft[]) {
  return workerModulesSchema.safeParse(drafts.map(module => ({
    ...module, id: module.id.trim(), tools: names(module.tools), skills: names(module.skills),
  })))
}

export const workerModulesField = {
  field: WORKER_MODULES_FIELD,
  format(value?: WorkerModules) {
    return JSON.stringify(Object.entries(value ?? {}).map(([id, module]) => ({
      ...module, id, tools: module.tools.join('\n'), skills: module.skills.join('\n'),
    })))
  },
  parse(text?: string) {
    const result = validateDrafts(readDrafts(text))
    return result.success
      ? { kind: 'set', value: Object.fromEntries(result.data.map(({ id, ...capabilities }) => [id, capabilities])) }
      : undefined
  },
}

export function workerToolsToCheck(text: string | undefined, saved: WorkerModules = {}): string[] {
  const draft = workerModulesField.parse(text)
  return [...new Set(Object.entries(draft?.value ?? {}).flatMap(([id, module]) => {
    const previous = Object.hasOwn(saved, id) ? saved[id] : undefined
    if (!module.enabled) return []
    return previous?.enabled ? module.tools.filter(tool => !previous.tools.includes(tool)) : module.tools
  }))]
}

export const missingToolMessage = (missing: string[]) => `这些工具暂无法加入通用执行：${missing.join('、')}`

interface Props {
  text?: string
  disabled: boolean
  dirty: boolean
  invalid: boolean
  saving: boolean
  saved: boolean
  error?: string
  checkTools: CheckWorkerTools
  onSave(): void
  onChange(text: string): void
}

export function WorkerModuleSettings({ text, disabled, dirty, invalid, saving, saved, error, checkTools, onSave, onChange }: Props): React.ReactElement {
  const modules = readDrafts(text)
  const [editor, setEditor] = React.useState<number>()
  const [checking, setChecking] = React.useState<number>()
  const [feedback, setFeedback] = React.useState<{ index: number; text: string }>()
  const pending = React.useRef<object>()
  const currentText = React.useRef(text)
  currentText.current = text
  React.useEffect(() => () => { pending.current = undefined }, [])
  const save = (next: ModuleDraft[]) => {
    setFeedback(undefined)
    onChange(JSON.stringify(next))
  }
  const update = (index: number, delta: Partial<ModuleDraft>) =>
    save(modules.map((module, row) => row === index ? { ...module, ...delta } : module))
  const validation = validateDrafts(modules)
  const locked = disabled || checking !== undefined
  async function toggle(index: number, enabled: boolean) {
    if (!enabled) return update(index, { enabled })
    const parsed = validateDrafts([modules[index]])
    if (!parsed.success) {
      setFeedback({ index, text: parsed.error.issues[0].message })
      setEditor(index)
      return
    }
    if (pending.current) return
    const token = {}
    pending.current = token
    setChecking(index)
    setFeedback(undefined)
    try {
      const tools = parsed.data[0].tools
      const missing = tools.length ? await checkTools(tools) : []
      if (pending.current !== token || currentText.current !== text) return
      if (missing.length) setFeedback({ index, text: missingToolMessage(missing) })
      else update(index, { enabled })
    } catch {
      if (pending.current === token && currentText.current === text) {
        setFeedback({ index, text: '暂时无法检查工具，请重试。' })
      }
    } finally {
      if (pending.current === token) {
        pending.current = undefined
        setChecking(undefined)
      }
    }
  }

  return (
    <fieldset className="dsho-settings-section" disabled={locked}>
      <div className="dsho-settings-heading">
        <div>
          <h3>通用执行能力模块</h3>
          <p>填写标准模式或宿主中可共享的工具和 Skill，启用后加入通用执行。</p>
        </div>
        <div className="dsho-settings-actions">
          <button type="button" className="dsho-settings-button" onClick={() => {
            setEditor(modules.length)
            save([...modules, { id: '', description: '', tools: '', skills: '', enabled: false }])
          }}>添加模块</button>
          <button type="button" className="dsho-settings-button dsho-settings-save" disabled={!dirty || invalid || locked} onClick={onSave}>
            {saving ? '保存中…' : '保存模块'}
          </button>
        </div>
      </div>
      {modules.map((module, index) => (
        <div className="dsho-module" key={index}>
          <div className="dsho-module-row">
            <div className="dsho-module-name">
              <strong>{module.id || '新模块'}</strong>
              {module.description && <p>{module.description}</p>}
            </div>
            <span className="dsho-module-count">{names(module.tools).length} 个工具 · {names(module.skills).length} 项 Skill</span>
            <div className="dsho-module-actions">
              <button type="button" className="dsho-settings-button" aria-expanded={editor === index}
                onClick={() => setEditor(editor === index ? undefined : index)}>{editor === index ? '收起' : '编辑'}</button>
              <Switch checked={module.enabled} disabled={locked} label={`启用 ${module.id || '新模块'}`}
                onChange={(checked: boolean) => { void toggle(index, checked) }} />
            </div>
          </div>
          {checking === index && <p className="dsho-module-feedback" role="status">正在检查工具…</p>}
          {feedback?.index === index && <p className="dsho-module-feedback dsho-settings-error" role="alert">{feedback.text}</p>}
          {editor === index && <div className="dsho-module-editor">
            <div className="dsho-settings-grid">
              <label>模块 ID
                <input value={module.id} placeholder="ppt-workflow" onChange={event => update(index, { id: event.target.value })} />
              </label>
              <label>描述 <small>可选</small>
                <input value={module.description} onChange={event => update(index, { description: event.target.value })} />
              </label>
              <label>工具白名单
                <textarea rows={3} spellCheck={false} value={module.tools} placeholder="每行一个工具名，如 image_generate"
                  onChange={event => update(index, { tools: event.target.value })} />
              </label>
              <label>Skill 白名单
                <textarea rows={3} spellCheck={false} value={module.skills} placeholder="每行一个 Skill 名"
                  onChange={event => update(index, { skills: event.target.value })} />
              </label>
            </div>
            <button type="button" className="dsho-settings-button dsho-settings-error" onClick={() => {
              setEditor(undefined)
              save(modules.filter((_, row) => row !== index))
            }}>删除模块</button>
          </div>}
        </div>
      ))}
      {!modules.length && <p className="dsho-module-empty">暂无扩展模块，当前使用内置能力。</p>}
      {!validation.success && <p className="dsho-settings-error" role="status">{validation.error.issues[0].message}</p>}
      {error && <p className="dsho-settings-error" role="alert">{error}</p>}
      {saved && <p role="status">模块已保存</p>}
    </fieldset>
  )
}
