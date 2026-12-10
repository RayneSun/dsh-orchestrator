import React from 'react'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import * as clientStore from '@deepseek-ai/dsh-client-store'
import { WORKER_MODULES_FIELD, WorkerModuleSettings, missingToolMessage, workerModulesField, workerToolsToCheck, type CheckWorkerTools } from './worker-module-settings.tsx'
import type { WorkerModules } from '../workers/modules.ts'

/**
 * 插件页的任务编排设置，使用 SettingsFormModel 暂存并保存编辑。
 * runtime external：primitives/store 由前端 ModuleLoader 提供（dsh.client.external）。
 */

/** Host 设置命名空间（cordis.patch.yml 的 loader 行 id）。 */
const HOST_NAMESPACE = 'may-dsh-orchestrator'
const SETTINGS_ID = '@cmjt/dsh-orchestrator/settings'

const SUMMARY = '配置通用执行能力、Worker 默认模型和终态消息投递。'
const MODEL_HINT = '默认模型只用于新建 Worker；留空则继承主会话。已有 Worker 保持原模型，失效时才按此顺序重选。'
const DELIVERY_HINT = '选择哪些结果需要通知主会话。静默任务仅在看板显示。'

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
  private readonly modules: any
  private readonly store: any
  private readonly unsubscribe: Array<() => void>
  private savingModules = false
  private modulesSaved = false
  private moduleError = ''

  constructor(
    private readonly scope: { getSnapshot(): { value?: { workerModules?: WorkerModules } } },
    private readonly loadModelCatalog: () => Promise<any>,
    private readonly checkTools: CheckWorkerTools,
  ) {
    this.section = new primitives.SettingsFormModel(scope, [
      ...STATUS_FIELDS.map(({ field }) => boolField(field)),
      ...MODEL_FIELDS.map(field => textField(field)),
    ])
    this.modules = new primitives.SettingsFormModel(scope, [workerModulesField])
    this.store = clientStore.createSnapshotStore(this.projection())
    const publish = () => this.publish()
    this.unsubscribe = [this.section, this.modules].map(form => form.bind(() => this.projection()).subscribe(publish))
  }

  private projection(): Record<string, unknown> {
    const shell = this.section.shell()
    const modules = this.modules.shell()
    const fields: Record<string, unknown> = {}
    for (const field of [...STATUS_FIELDS.map(item => item.field), ...MODEL_FIELDS]) fields[field] = this.section.field(field)
    return {
      available: shell.available,
      writable: shell.writable,
      dirty: shell.dirty,
      invalid: shell.invalid,
      saving: shell.saving || this.savingModules,
      failed: shell.failed,
      modules: {
        text: this.modules.field(WORKER_MODULES_FIELD)?.text,
        disabled: !modules.writable || shell.saving || this.savingModules || modules.saving,
        dirty: modules.dirty,
        invalid: modules.invalid,
        saving: this.savingModules || modules.saving,
        saved: this.modulesSaved && !modules.dirty && !modules.failed,
        error: this.moduleError || (modules.failed ? FORM_LABELS.saveFailed : ''),
      },
      ...fields,
    }
  }

  private publish(): void {
    this.store.set(this.projection())
  }

  private async saveModules(): Promise<void> {
    const state = this.modules.shell()
    if (!state.available || !state.writable || state.invalid || state.saving || !state.dirty
      || this.savingModules || this.section.shell().saving) return
    const current = this.modules.field(WORKER_MODULES_FIELD).text
    this.savingModules = true
    this.modulesSaved = false
    this.moduleError = ''
    this.publish()
    try {
      const tools = workerToolsToCheck(current, this.scope.getSnapshot().value?.workerModules)
      const missing = tools.length ? await this.checkTools(tools) : []
      if (missing.length) {
        this.moduleError = missingToolMessage(missing)
        return
      }
      if (this.modules.field(WORKER_MODULES_FIELD).text !== current) return
      await this.modules.save()
      const saved = this.modules.shell()
      this.modulesSaved = !saved.dirty && !saved.failed
    } catch {
      this.moduleError = '模块暂时无法保存，已保留你的修改。'
    } finally {
      this.savingModules = false
      this.publish()
    }
  }

  dispose(): void {
    for (const off of this.unsubscribe) off()
    this.section.dispose()
    this.modules.dispose()
  }

  inject(): Record<string, unknown> {
    return {
      hooks: { settingsCard: this.store },
      edit: (field: string, text: string) => this.section.actions().edit(field, text),
      editModules: (text: string) => {
        this.modulesSaved = false
        this.moduleError = ''
        this.modules.actions().edit(WORKER_MODULES_FIELD, text)
      },
      save: () => { if (!this.savingModules) return this.section.save() },
      saveModules: () => this.saveModules(),
      discard: () => this.section.actions().discard(),
      loadModelCatalog: this.loadModelCatalog,
      checkTools: this.checkTools,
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
      <WorkerModuleSettings {...state.modules} checkTools={props.checkTools} onSave={props.saveModules} onChange={props.editModules} />
      <primitives.SettingsForm labels={FORM_LABELS} state={state} onSave={props.save} onDiscard={props.discard}>
        <div className="dsho-settings-general">
          <ModelSelectionFields {...props} state={state} disabled={disabled} />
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
      const result = await ctx.remote.session.modelCatalog()
      if (!result?.ok) throw new Error(result?.error?.message ?? '模型目录请求失败')
      return result.value
    },
    async tools => {
      const result = await ctx.remote.orchestrator.checkWorkerTools({ tools })
      if (!result?.ok) throw new Error(result?.error?.message ?? '工具检查失败')
      return result.value.missing
    },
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
        label: () => '任务编排',
        inject: () => controller.inject(),
      }, SettingsCard),
    )),
    'orchestrator: settings slot',
  )
}
