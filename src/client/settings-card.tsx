import { DEFAULT_FORGET_DAY } from '../types.ts'
import { NAVI_ENGLISH_NAME, NAVI_NAME } from '../identity.ts'
import React from 'react'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import * as clientStore from '@deepseek-ai/dsh-client-store'
import { CapabilityModuleSettings, missingToolMessage } from './capability-module-settings.tsx'
import { applyModuleEdit, toolsToCheck, type ModuleConfig, type ModuleEdit } from './capability-module-config.ts'
import { capabilityModulesKey, moduleRoles, type ModuleDocument, type ModuleRole } from '../workers/modules.ts'
import type { CapabilityCatalog } from '../remote.ts'

/**
 * 司南设置，使用 SettingsFormModel 暂存并保存编辑。
 * runtime external：primitives/store 由前端 ModuleLoader 提供（dsh.client.external）。
 */

/** Host 设置命名空间（cordis.patch.yml 的 loader 行 id）。 */
const HOST_NAMESPACE = 'may-dsh-orchestrator'
const SETTINGS_ID = '@cmjt/dsh-orchestrator/settings'

const SUMMARY = '配置长期记忆、能力模块、通用执行默认模型、会话归档和结果通知。'
const MODEL_HINT = '默认模型只用于新建 Worker；留空则继承主会话。已有 Worker 保持原模型，失效时才按此顺序重选。'
const DELIVERY_HINT = '选择哪些结果需要通知主会话。静默任务仅在看板显示。'
const MEMORY_LABEL = '长期记忆'

const STATUS_FIELDS = [
  { field: 'deliverOnCompleted', label: '完成通知' },
  { field: 'deliverOnFailed', label: '失败通知' },
  { field: 'deliverOnInterrupted', label: '手动停止通知' },
] as const
const MODEL_FIELDS = ['workerProvider', 'workerModel', 'workerReasoningEffort'] as const

const FORM_LABELS = {
  unavailable: '该插件当前未加载，暂时无法配置。',
  readOnly: '本部署的设置为只读。',
  saveFailed: '本部署没有接受这些值，已保留供你修改。',
  save: '保存',
  saving: '保存中…',
}

/** 布尔配置作为 "true"/"false" 文本 spec（Switch 渲染）；空文本视为清除覆盖、回到默认。 */
function boolField(field: string): unknown {
  return {
    field,
    format: (value: unknown) => (value === false ? 'false' : 'true'),
    parse: (text?: string) => {
      const trimmed = (text ?? '').trim()
      return trimmed === '' ? { kind: 'clear' } : { kind: 'set', value: trimmed !== 'false' }
    },
  }
}

function textField(field: string): unknown {
  return {
    field,
    format: (value: unknown) => typeof value === 'string' ? value : '',
    parse: (text?: string) => {
      const trimmed = (text ?? '').trim()
      return trimmed === '' ? { kind: 'clear' } : { kind: 'set', value: trimmed }
    },
  }
}

/** 插件管理页插件命名空间上的暂存表单。 */
class SettingsCardController {
  private readonly section: any
  private readonly store: any
  private readonly unsubscribe: () => void
  private savingImmediate = false
  private memoryError = ''

  constructor(
    private readonly scope: {
      getSnapshot(): { value?: ModuleConfig & { memoryEnabled?: boolean }; revision?: number }
      mutate(ops: { op: 'set'; path: string[]; value: ModuleDocument[] | boolean }[], expectedRevision?: number): Promise<boolean>
    },
    private readonly loadModelCatalog: () => Promise<any>,
    private readonly checkTools: (target: ModuleRole, tools: readonly string[]) => Promise<string[]>,
    private readonly loadCatalog: () => Promise<CapabilityCatalog>,
    private readonly subscribeCatalog: (refresh: () => void) => (() => void) | undefined,
  ) {
    this.section = new primitives.SettingsFormModel(scope, [
      ...STATUS_FIELDS.map(({ field }) => boolField(field)),
      ...MODEL_FIELDS.map(field => textField(field)),
      {
        field: 'forgetDay',
        format: (value: unknown) => String(value ?? DEFAULT_FORGET_DAY),
        parse: (text = '') => {
          if (!text.trim()) return { kind: 'clear' }
          const value = Number(text)
          return Number.isSafeInteger(value) && value > 0 ? { kind: 'set', value } : undefined
        },
      },
    ])
    this.store = clientStore.createSnapshotStore(this.projection())
    this.unsubscribe = this.section.bind(() => this.projection()).subscribe(() => this.publish())
  }

  private projection(): Record<string, unknown> {
    const shell = this.section.shell()
    const config = this.scope.getSnapshot().value
    const fields: Record<string, unknown> = {}
    for (const field of [...STATUS_FIELDS.map(item => item.field), ...MODEL_FIELDS, 'forgetDay']) fields[field] = this.section.field(field)
    return {
      available: shell.available,
      writable: shell.writable,
      dirty: shell.dirty,
      invalid: shell.invalid,
      saving: shell.saving || this.savingImmediate,
      failed: shell.failed,
      modules: {
        config,
        disabled: !shell.available || !shell.writable || shell.saving || this.savingImmediate,
      },
      memoryEnabled: config?.memoryEnabled !== false,
      memoryError: this.memoryError,
      ...fields,
    }
  }

  private publish(): void {
    this.store.set(this.projection())
  }

  private async updateModule(edit: ModuleEdit): Promise<string | undefined> {
    const state = this.section.shell()
    if (!state.available || !state.writable || state.saving || this.savingImmediate) return '设置当前无法保存，请稍后再试。'
    this.savingImmediate = true
    this.publish()
    try {
      const { value, revision } = this.scope.getSnapshot()
      const documents = applyModuleEdit(value, edit)
      const problems = await Promise.all(moduleRoles.map(async role => {
        const tools = toolsToCheck(edit, role)
        const missing = tools.length ? await this.checkTools(role, tools) : []
        return missing.length ? missingToolMessage(role, missing) : ''
      }))
      if (problems.some(Boolean)) return problems.filter(Boolean).join('。')
      const accepted = await this.scope.mutate([{ op: 'set', path: [capabilityModulesKey], value: documents }], revision)
      if (!accepted) return '本次修改未保存，请重试。'
    } catch (error) {
      return error instanceof Error ? error.message : '暂时无法修改模块，请重试。'
    } finally {
      this.savingImmediate = false
      this.publish()
    }
  }

  private async setMemory(enabled: boolean) {
    const state = this.section.shell()
    if (!state.available || !state.writable || state.saving || this.savingImmediate) return
    this.savingImmediate = true
    this.memoryError = ''
    this.publish()
    try {
      const { revision } = this.scope.getSnapshot()
      if (!await this.scope.mutate([{ op: 'set', path: ['memoryEnabled'], value: enabled }], revision)) {
        this.memoryError = '长期记忆设置未保存，请重试。'
      }
    } catch (error) {
      this.memoryError = error instanceof Error ? error.message : '长期记忆设置未保存，请重试。'
    } finally {
      this.savingImmediate = false
      this.publish()
    }
  }

  dispose(): void {
    this.unsubscribe()
    this.section.dispose()
  }

  inject(): Record<string, unknown> {
    return {
      hooks: { settingsCard: this.store },
      edit: (field: string, text: string) => this.section.actions().edit(field, text),
      save: () => { if (!this.savingImmediate) return this.section.save() },
      updateModule: (edit: ModuleEdit) => this.updateModule(edit),
      setMemory: (enabled: boolean) => this.setMemory(enabled),
      discard: () => this.section.actions().discard(),
      loadModelCatalog: this.loadModelCatalog,
      loadCatalog: this.loadCatalog,
      subscribeCatalog: this.subscribeCatalog,
    }
  }
}

function ModelSelectionFields(props: any): React.ReactElement {
  const [catalog, setCatalog] = React.useState<any>()
  const [error, setError] = React.useState('')
  const [revision, setRevision] = React.useState(0)
  React.useEffect(() => {
    let active = true
    props.loadModelCatalog().then((value: any) => {
      if (active) { setCatalog(value); setError('') }
    }).catch((reason: unknown) => {
      if (active) setError(String(reason instanceof Error ? reason.message : reason))
    })
    return () => { active = false }
  }, [props.loadModelCatalog, revision])

  const provider = props.state.workerProvider?.text ?? ''
  const model = props.state.workerModel?.text ?? ''
  const effort = props.state.workerReasoningEffort?.text ?? ''
  const selectedValue = provider && model ? JSON.stringify([provider, model]) : ''
  const selectedGroup = catalog?.groups?.find((group: any) => group.id === provider)
  const selectedModel = selectedGroup?.models?.find((item: any) => item.id === model)
  const known = !selectedValue || !catalog || selectedModel
  const efforts = selectedModel?.reasoning?.efforts ?? []
  return <fieldset className="dsho-settings-section" disabled={props.disabled}>
    <div className="dsho-settings-heading">
      <div><h3>默认模型</h3><p>{MODEL_HINT}</p></div>
    </div>
    <div className="dsho-settings-grid">
    <label>模型
    <select value={selectedValue} onChange={event => {
      const value = event.target.value
      if (!value) {
        props.edit('workerProvider', '')
        props.edit('workerModel', '')
      } else {
        const [nextProvider, nextModel] = JSON.parse(value)
        props.edit('workerProvider', nextProvider)
        props.edit('workerModel', nextModel)
      }
      props.edit('workerReasoningEffort', '')
    }}>
      <option value="">跟随主会话（默认）</option>
      {!known && <option value={selectedValue}>当前配置不可用：{provider}/{model}</option>}
      {catalog?.groups?.map((group: any) => <optgroup key={group.id} label={group.name}>
        {group.models.map((item: any) => {
          const value = JSON.stringify([group.id, item.id])
          return <option key={value} value={value}>{item.name}（{item.id}）</option>
        })}
      </optgroup>)}
    </select>
    </label>
    {selectedValue && <label>推理强度
      <select value={effort} disabled={efforts.length === 0} onChange={event => {
        props.edit('workerReasoningEffort', event.target.value)
      }}>
        <option value="">模型默认{selectedModel?.reasoning?.defaultEffort ? `（${selectedModel.reasoning.defaultEffort}）` : ''}</option>
        {effort && !efforts.some((item: any) => item.id === effort) && <option value={effort}>当前配置：{effort}</option>}
        {efforts.map((item: any) => <option key={item.id} value={item.id}>{item.name}（{item.id}）</option>)}
      </select></label>}
    </div>
    {error && <p className="dsho-settings-error">
      模型列表加载失败：{error} <button className="dsho-settings-button" type="button" onClick={() => setRevision(value => value + 1)}>重试</button>
    </p>}
  </fieldset>
}

function SettingsCard(props: any): React.ReactElement {
  const state = props.useSettingsCard((snapshot: any) => snapshot)
  if (props.view === 'summary') return <>{SUMMARY}</>
  const disabled = !state.writable || state.saving
  return (
    <div className="dsho-settings">
      <fieldset className="dsho-settings-section" disabled={disabled || !state.available}>
        <div className="dsho-settings-heading">
          <div><h3>{MEMORY_LABEL}</h3><p>{NAVI_NAME}、通用执行和标准模式共享。切换从下一轮生效。</p></div>
          <primitives.Switch checked={state.memoryEnabled} disabled={disabled || !state.available}
            label={MEMORY_LABEL} onChange={props.setMemory} />
        </div>
        {state.memoryError && <p className="dsho-settings-error" role="alert">{state.memoryError}</p>}
      </fieldset>
      <CapabilityModuleSettings {...state.modules} loadCatalog={props.loadCatalog} subscribeCatalog={props.subscribeCatalog} onApply={props.updateModule} />
      <primitives.SettingsForm labels={FORM_LABELS} state={state} onSave={props.save} onDiscard={props.discard}>
        <div className="dsho-settings-general">
          <ModelSelectionFields {...props} state={state} disabled={disabled} />
          <fieldset className="dsho-settings-section" disabled={disabled}>
            <div className="dsho-settings-heading"><div>
              <h3>会话归档</h3>
              <p>「断舍离」每周审阅最后一次任务结束超过指定天数的子会话，按内容判断是否归档。归档后无法恢复。</p>
            </div></div>
            <div className="dsho-settings-grid">
              <label>候选天数<small>默认 {DEFAULT_FORGET_DAY} 天</small>
                <input type="number" min="1" step="1" placeholder={String(DEFAULT_FORGET_DAY)}
                  value={state.forgetDay.text} aria-invalid={state.forgetDay.invalid}
                  onChange={e => props.edit('forgetDay', e.currentTarget.value)} />
              </label>
            </div>
            {state.forgetDay.invalid && <p className="dsho-settings-error" role="alert">请输入正整数。</p>}
          </fieldset>
          <fieldset className="dsho-settings-section" disabled={disabled}>
            <div className="dsho-settings-heading"><div><h3>结果通知</h3><p>{DELIVERY_HINT}</p></div></div>
            <div className="dsho-settings-notifications">
              {STATUS_FIELDS.map(({ field, label }) => (
                <div key={field}>
                  <span>{label}</span>
                  <primitives.Switch checked={state[field]?.text !== 'false'} disabled={disabled} label={label}
                    onChange={(checked: boolean) => props.edit(field, String(checked))} />
                </div>
              ))}
            </div>
          </fieldset>
        </div>
      </primitives.SettingsForm>
    </div>
  )
}

/** Host 提供该命名空间时，在插件页展示独立的设置入口。 */
export function registerSettingsCard(ctx: any): void {
  const controller = new SettingsCardController(
    ctx.configForms.get(HOST_NAMESPACE),
    async () => {
      const result = await ctx.remote.models.catalog()
      if (!result?.ok) throw new Error(result?.error?.message ?? '模型目录请求失败')
      return result.value
    },
    async (target, tools) => {
      const result = await ctx.remote.orchestrator.checkWorkerTools({ target, tools })
      if (!result?.ok) throw new Error(result?.error?.message ?? '工具检查失败')
      return result.value.missing
    },
    async () => {
      const result = await ctx.remote.orchestrator.capabilityCatalog({})
      if (!result?.ok) throw new Error(result?.error?.message ?? '能力目录请求失败')
      return result.value
    },
    refresh => ctx.remote.$on?.('commands/change', refresh),
  )
  ctx.effect(() => () => {
    controller.dispose()
  }, 'orchestrator: settings form')
  ctx.effect(
    () => ctx.configForms.whileServed([HOST_NAMESPACE], () => ctx.slots.inject(
      'plugins.item',
      () => ctx.slots.register({
        name: 'plugins.item',
        id: SETTINGS_ID,
        order: 26,
        label: () => `${NAVI_NAME}(${NAVI_ENGLISH_NAME})`,
        inject: () => controller.inject(),
      }, SettingsCard),
    )),
    'orchestrator: settings slot',
  )
}
