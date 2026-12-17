import React from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CapabilityCatalog } from '../remote.ts'
import { configuredModules, declaredModuleRoles, moduleRoles, parseModuleYaml, withBundleModules, type ConfiguredModule, type ModuleRole } from '../workers/modules.ts'
import { moduleDraft, names, parseModuleDraft, type ModuleConfig, type ModuleDraft, type ModuleEdit } from './capability-module-config.ts'

const labels: Record<ModuleRole, string> = { lead: 'Lead', worker: '通用执行' }
const emptyTarget = { tools: '', skills: '', context: '' }
const newModule: ModuleDraft = { name: '', description: '', targets: { worker: emptyTarget }, enabled: [] }

export const missingToolMessage = (role: ModuleRole, missing: string[]) => `${labels[role]}暂不能使用这些工具：${missing.join('、')}`

interface Props {
  config?: ModuleConfig
  disabled: boolean
  loadCatalog(): Promise<CapabilityCatalog>
  subscribeCatalog?(refresh: () => void): (() => void) | undefined
  onApply(edit: ModuleEdit): Promise<string | undefined>
}

type CatalogField = 'tools' | 'skills'

function CapabilityPicker({ field, value, available, expanded, onExpand, onChange }: {
  field: CatalogField
  value: string
  available?: readonly string[]
  expanded: boolean
  onExpand(expanded: boolean): void
  onChange(value: string): void
}) {
  const id = React.useId()
  const picker = React.useRef<HTMLDivElement>(null)
  const trigger = React.useRef<HTMLButtonElement>(null)
  const whitelist = React.useRef<HTMLTextAreaElement>(null)
  const [query, setQuery] = React.useState('')
  const [checked, setChecked] = React.useState<string[]>([])
  const label = field === 'tools' ? '工具' : 'Skill'
  const title = field === 'tools' ? '工具白名单' : 'Skill 白名单'
  const current = names(value)
  const options = available?.filter(name => !current.includes(name)) ?? []
  const selected = checked.filter(name => options.includes(name))
  const filter = query.trim().toLowerCase()
  const visible = options.filter(name => name.toLowerCase().includes(filter))

  React.useEffect(() => {
    if (!expanded) return
    const element = picker.current
    const handleOutside = (event: PointerEvent) => {
      if (element && event.target instanceof Node && !element.contains(event.target)) onExpand(false)
    }
    document.addEventListener('pointerdown', handleOutside)
    return () => document.removeEventListener('pointerdown', handleOutside)
  }, [expanded, onExpand])

  function close() {
    trigger.current?.focus({ preventScroll: true })
    onExpand(false)
  }

  return <div className="dsho-module-picker" ref={picker} onBlur={event => {
    if (expanded && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) onExpand(false)
  }} onKeyDown={event => {
    if (!expanded || event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close()
  }}>
    <div className="dsho-module-field-head">
      <label htmlFor={id}>{title}</label>
      <button type="button" className="dsho-settings-button dsho-module-picker-trigger dsho-module-disclosure" ref={trigger}
        aria-label={`从 Standard 添加${label}`} aria-expanded={expanded} aria-controls={`${id}-options`}
        disabled={!options.length} onClick={() => {
          setQuery('')
          setChecked([])
          onExpand(!expanded)
        }}>{available && !options.length ? '暂无可添加项' : '从 Standard 添加'}</button>
    </div>
    <div className="dsho-module-picker-panel" id={`${id}-options`} hidden={!expanded}
      role="group" aria-label={`从 Standard 添加${label}`}>
      {expanded && <>
        <input type="search" autoFocus aria-label={`搜索${label}`} placeholder={`搜索${label}`}
          value={query} onChange={event => setQuery(event.target.value)} />
        <div className="dsho-module-picker-list">
          {visible.map(name => <label key={name}>
            <input type="checkbox" checked={checked.includes(name)} onChange={event => {
              const active = event.currentTarget.checked
              setChecked(items => active ? [...items, name] : items.filter(item => item !== name))
            }} />
            {name}
          </label>)}
          {!visible.length && <p role="status">没有匹配的选项</p>}
        </div>
        <div className="dsho-module-picker-footer">
          <p role="status">已选 {selected.length} 项</p>
          <div className="dsho-settings-actions">
            <button type="button" className="dsho-settings-button dsho-module-quiet" onClick={close}>取消</button>
            <button type="button" className="dsho-settings-button dsho-settings-save" disabled={!selected.length} onClick={() => {
              whitelist.current?.focus({ preventScroll: true })
              onChange([...current, ...selected].join('\n'))
              onExpand(false)
            }}>添加所选</button>
          </div>
        </div>
      </>}
    </div>
    <textarea id={id} ref={whitelist} rows={2} spellCheck={false} value={value}
      onChange={event => onChange(event.target.value)} />
  </div>
}

function TargetEditor({ target, catalog, onChange }: {
  target: typeof emptyTarget
  catalog?: CapabilityCatalog
  onChange(target: typeof emptyTarget): void
}) {
  const [picker, setPicker] = React.useState<CatalogField>()
  function edit(field: keyof typeof target, value: string) { onChange({ ...target, [field]: value }) }
  return <div className="dsho-settings-grid dsho-module-fields">
    {(['tools', 'skills'] as const).map(field => <CapabilityPicker key={field} field={field}
      value={target[field]} available={catalog?.[field]} expanded={picker === field}
      onExpand={expanded => setPicker(current => expanded ? field : current === field ? undefined : current)}
      onChange={value => edit(field, value)} />)}
    <label className="dsho-module-context">配套提示词
      <textarea rows={2} spellCheck={false} value={target.context} onChange={event => edit('context', event.target.value)} />
    </label>
  </div>
}

function ModuleCard({ saved, template, initial, catalog, bundleAvailable, onApply, onRemove }: {
  saved?: ConfiguredModule
  template?: ConfiguredModule
  initial: ModuleDraft
  catalog?: CapabilityCatalog
  bundleAvailable?: boolean
  onApply: Props['onApply']
  onRemove?(): void
}) {
  const id = React.useId()
  const [draft, setDraft] = React.useState<{ value: ModuleDraft; baseline?: ConfiguredModule; fromBundleDefault: boolean }>()
  const [open, setOpen] = React.useState(!saved && !initial.source)
  const [role, setRole] = React.useState<ModuleRole>(initial.targets.worker ? 'worker' : 'lead')
  const [confirm, setConfirm] = React.useState(false)
  const [pending, setPending] = React.useState<'save' | 'delete' | 'toggle'>()
  const [message, setMessage] = React.useState('')
  const deleteButton = React.useRef<HTMLButtonElement>(null)
  const value = draft?.value ?? initial
  const target = value.targets[role]
  const dirty = !saved && !initial.source || !!draft && JSON.stringify(value) !== JSON.stringify(initial)
  const current = saved ?? template
  const baseline = draft ? draft.baseline : current
  const fromBundleDefault = draft?.fromBundleDefault ?? !!template

  function update(patch: Partial<ModuleDraft>) {
    setMessage('')
    setDraft(before => ({
      baseline: current,
      fromBundleDefault: !!template,
      ...before,
      value: { ...(before?.value ?? initial), ...patch },
    }))
  }

  function toggleEditor() {
    if (open) setConfirm(false)
    setOpen(!open)
  }

  async function save(next: ConfiguredModule) {
    if (fromBundleDefault && !saved && JSON.stringify(baseline) !== JSON.stringify(template)) {
      return '插件模板已更新，请重新打开设置后再试。'
    }
    return onApply({ previous: baseline, next, fromBundleDefault })
  }

  async function toggleRole(item: ModuleRole, enabled: boolean) {
    const setRoleEnabled = (roles: readonly ModuleRole[]) =>
      moduleRoles.filter(role => role === item ? enabled : roles.includes(role))
    if (!baseline?.module.targets[item]) {
      if (current?.module.targets[item]) {
        setMessage('该配套已在其他地方修改，请重新打开设置后再试。')
        return
      }
      update({ enabled: setRoleEnabled(value.enabled) })
      return
    }
    setMessage('')
    setPending('toggle')
    try {
      const next = { ...baseline, enabled: setRoleEnabled(baseline.enabled) }
      const error = await save(next)
      if (error) { setMessage(error); return }
      setDraft(before => before && {
        value: before.value.targets[item] ? { ...before.value, enabled: setRoleEnabled(before.value.enabled) } : before.value,
        baseline: next,
        fromBundleDefault: false,
      })
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '本次修改未保存，请重试。')
    } finally {
      setPending(undefined)
    }
  }

  async function apply(removing: boolean) {
    if (removing && !saved) { onRemove?.(); return }
    setMessage('')
    setPending(removing ? 'delete' : 'save')
    try {
      const error = removing
        ? baseline && !fromBundleDefault ? await onApply({ previous: baseline }) : '该模块已在其他地方保存，请重新打开设置后再试。'
        : await save(parseModuleDraft(value))
      if (error) { setMessage(error); return }
      setDraft(undefined)
      setConfirm(false)
      if (!saved) onRemove?.()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '请检查模块配置。')
    } finally {
      setPending(undefined)
    }
  }

  return <fieldset className="dsho-module" aria-label={value.name || '新模块'} disabled={!!pending}>
    <header className="dsho-module-row">
      <div className="dsho-module-name">
        <strong>{value.name || '新模块'}</strong>
        <div className="dsho-module-meta">
          {value.description && <p>{value.description}</p>}
          {value.source && <p>{bundleAvailable === false ? '插件未启用或不可用' : '来自插件'}</p>}
          <span className="dsho-module-status" role="status">{pending === 'toggle' ? '保存中…' : dirty ? '未保存' : ''}</span>
        </div>
      </div>
      <div className="dsho-module-actions" role="group" aria-label="启用配套">
        {moduleRoles.map(item => {
          const applied = current?.module.targets[item] ? current : undefined
          return <div className="dsho-module-toggle" key={item}>
            <Switch checked={(applied?.enabled ?? value.enabled).includes(item) && bundleAvailable !== false}
              disabled={(!applied && !value.targets[item]) || !!pending || !!value.source && bundleAvailable !== true}
              label={`启用 ${labels[item]} 配套`} onChange={(enabled: boolean) => { void toggleRole(item, enabled) }} />
            <span aria-hidden="true">{labels[item]}</span>
          </div>
        })}
        <button type="button" className="dsho-settings-button dsho-module-quiet dsho-module-disclosure" aria-expanded={open}
          aria-controls={`${id}-editor`} onClick={toggleEditor}>{open ? '收起' : '展开'}</button>
      </div>
    </header>
    <div className="dsho-module-editor" id={`${id}-editor`} hidden={!open}>{open && <>
      <details className="dsho-module-details" open={!saved && !value.source || undefined}>
        <summary>模块信息</summary>
        <div className="dsho-settings-grid">
          <label>模块名称<input value={value.name} readOnly={!!value.source} placeholder="@cmjt/dsh-ppt-workflow"
            onChange={event => update({ name: event.target.value })} /></label>
          <label>描述 <small>可选</small><input value={value.description}
            onChange={event => update({ description: event.target.value })} /></label>
        </div>
      </details>
      <div className="dsho-module-target">
        <div className="dsho-module-target-bar">
          <div className="dsho-module-tabs" role="tablist" aria-label="配套预设">
            {moduleRoles.map((item, index) => <button type="button" key={item} role="tab"
              className="dsho-settings-button" aria-selected={role === item} id={`${id}-${item}`}
              aria-controls={`${id}-target`} tabIndex={role === item ? 0 : -1}
              onClick={() => setRole(item)} onKeyDown={event => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                const next = moduleRoles[1 - index]
                setRole(next)
                document.getElementById(`${id}-${next}`)?.focus()
              }}>{labels[item]}</button>)}
          </div>
          {target && <button type="button" className="dsho-settings-button dsho-module-quiet"
            aria-label={`移除 ${labels[role]} 配套`} onClick={() => {
              const targets = { ...value.targets }
              delete targets[role]
              update({ targets, enabled: value.enabled.filter(item => item !== role) })
            }}>移除配套</button>}
        </div>
        <div role="tabpanel" id={`${id}-target`} aria-labelledby={`${id}-${role}`}>
          {target ? <TargetEditor key={role} target={target} catalog={catalog}
            onChange={next => update({ targets: { ...value.targets, [role]: next } })} />
            : <button type="button" className="dsho-settings-button"
                onClick={() => update({ targets: { ...value.targets, [role]: emptyTarget } })}>添加 {labels[role]} 配套</button>}
        </div>
      </div>
      <footer className="dsho-settings-actions dsho-module-footer">
        {confirm ? <>
          <span className="dsho-module-confirm">{bundleAvailable ? '删除本地配置并恢复插件模板？' : '删除这个模块？'}</span>
          <button type="button" className="dsho-settings-button" autoFocus onClick={() => {
            setConfirm(false)
            requestAnimationFrame(() => deleteButton.current?.focus())
          }}>取消</button>
          <button type="button" className="dsho-settings-button dsho-settings-error" onClick={() => { void apply(true) }}>
            {pending === 'delete' ? '删除中…' : '确认删除'}
          </button>
        </> : <>
          {(saved || onRemove) && <button type="button" className="dsho-settings-button dsho-module-quiet dsho-settings-error"
            ref={deleteButton} aria-label="删除模块" onClick={() => setConfirm(true)}>删除</button>}
          <button type="button" className="dsho-settings-button dsho-settings-save" disabled={!dirty || !value.name.trim()}
            onClick={() => { void apply(false) }}>{pending === 'save' ? '保存中…' : '保存模块'}</button>
        </>}
      </footer>
    </>}</div>
    {message && <p className="dsho-settings-error dsho-module-feedback" role="alert">{message}</p>}
  </fieldset>
}

export function CapabilityModuleSettings({ config, disabled, loadCatalog, subscribeCatalog, onApply }: Props) {
  const saved = React.useMemo(() => configuredModules(config?.capabilityModules, config?.workerModules), [config])
  const [additions, setAdditions] = React.useState<{ id: number; initial: ModuleDraft }[]>([])
  const [catalog, setCatalog] = React.useState<CapabilityCatalog>()
  const [catalogError, setCatalogError] = React.useState(false)
  const [catalogRequest, setCatalogRequest] = React.useState(0)
  const [message, setMessage] = React.useState('')
  const [importing, setImporting] = React.useState(false)
  const fileInput = React.useRef<HTMLInputElement>(null)
  const nextId = React.useRef(0)
  const reloadCatalog = React.useCallback(() => setCatalogRequest(value => value + 1), [])
  React.useEffect(() => subscribeCatalog?.(reloadCatalog), [subscribeCatalog, reloadCatalog])
  React.useEffect(() => {
    let active = true
    setCatalogError(false)
    void loadCatalog().then(value => { if (active) setCatalog(value) }, () => { if (active) setCatalogError(true) })
    return () => { active = false }
  }, [loadCatalog, catalogRequest])

  function append(initial: ModuleDraft) {
    const id = nextId.current++
    setAdditions(rows => [...rows, { id, initial }])
    setMessage('')
  }

  async function importFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setImporting(true)
    try {
      const module = parseModuleYaml(await file.text())
      if (savedByName.has(module.name) || bundledNames.has(module.name)) throw new Error(`模块已在列表中：${module.name}`)
      append(moduleDraft({ module, enabled: declaredModuleRoles(module) }))
    } catch (error) { setMessage(error instanceof Error ? error.message : 'YAML 导入失败') }
    finally { setImporting(false) }
  }

  const savedByName = new Map(saved.map(item => [item.module.name, item]))
  const bundled = catalog?.modules ?? []
  const bundledNames = new Set(bundled.map(module => module.name))
  const rows = withBundleModules(saved, bundled)
  const card = { catalog, onApply }
  return <fieldset className="dsho-settings-section dsho-capability-modules" disabled={disabled || importing}>
    <div className="dsho-settings-heading">
      <h3>能力模块</h3>
      <div className="dsho-settings-actions">
        <input type="file" hidden ref={fileInput} accept=".yaml,.yml,application/yaml" onChange={event => { void importFile(event) }} />
        <button type="button" className="dsho-settings-button" onClick={() => fileInput.current?.click()}>导入 YAML</button>
        <button type="button" className="dsho-settings-button" onClick={() => append(newModule)}>添加模块</button>
      </div>
    </div>
    {rows.map(item => <ModuleCard key={item.module.name} saved={savedByName.get(item.module.name)}
      template={savedByName.has(item.module.name) ? undefined : item}
      initial={moduleDraft(item)} bundleAvailable={item.source && catalog ? bundledNames.has(item.module.name) : undefined} {...card} />)}
    {additions.map(({ id, initial }) => <ModuleCard key={id} initial={initial} {...card}
      onRemove={() => setAdditions(rows => rows.filter(row => row.id !== id))} />)}
    {catalogError && <p className="dsho-settings-error" role="status">
      能力目录加载失败 <button type="button" className="dsho-settings-button" onClick={reloadCatalog}>重试</button>
    </p>}
    {catalog && !rows.length && !additions.length && <p className="dsho-module-empty">暂无扩展模块，当前使用内置能力。</p>}
    {message && <p className="dsho-settings-error" role="alert">{message}</p>}
  </fieldset>
}
