import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createSystemMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { scopeParentOf } from '@deepseek-ai/dsh-scope'
import { joinContextSections } from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { commonWorkerCoreTools, commonWorkerToolNames } from '../capabilities.ts'
import { capabilityModulesChanged, type ModuleTarget } from './modules.ts'
import { moduleContextName, skillLookup } from './module-context.ts'
import type { SkillRegistry } from './skills.ts'
import { isWorkerReportTool } from './tools.ts'

const ownCoreTools = new Set<string>(commonWorkerCoreTools)
const defaultTools = new Set(commonWorkerToolNames)
const contexts = new Set([
  'working-directory:current', 'sandbox:policy', 'approval:policy', 'subagent:delegation',
  'orchestrator:managed-worker-tools', moduleContextName,
])
const retiredSkillText = '该 Skill 在当前预设中已不可用。'

export function commonWorkerAllowlist(active: readonly ModuleTarget[] = []) {
  return {
    tools: new Set([...defaultTools, ...active.flatMap(module => module.tools)]),
    skills: new Set(active.flatMap(module => module.skills)),
  }
}

type Allowlist = ReturnType<typeof commonWorkerAllowlist>

export function permitsCommonWorkerTool(allowlist: Allowlist, name: string, definition?: ToolDefinition): boolean {
  return name.startsWith('task_') ? isWorkerReportTool(definition) : allowlist.tools.has(name)
}

export function installCommonWorkerPolicy(host: Context, agent: Agent, allowlist: () => Allowlist,
  registry: () => SkillRegistry | undefined, keep: (dispose: () => unknown) => void) {
  const scoped = agent.ctx
  const tools = scoped.tools
  const approvesContext = (name: string) => contexts.has(name)
  let release: (() => unknown) | undefined
  let signature = ''
  let refreshing = false
  const refresh = () => {
    if (refreshing) return
    const known = tools.definitions(scopeParentOf(agent))
    const allowed = allowlist().tools
    const allow = known.map(tool => tool.name).filter(name => !ownCoreTools.has(name) && allowed.has(name))
    const next = allow.sort().join(',')
    if (release && next === signature) return
    refreshing = true
    try {
      const replacement = tools.restrict({ allow })
      release?.()
      release = replacement
      signature = next
    } finally { refreshing = false }
  }
  refresh()
  const offTools = host.on('tools/change', refresh)
  keep(() => { offTools(); release?.() })
  keep(host.on('loader/volatile-update', paths => {
    if (capabilityModulesChanged(paths)) refresh()
  }))
  keep(host.on('orchestrator/bundle-modules-changed', refresh))

  keep(tools.guard(exec => exec.agent === agent
    && !permitsCommonWorkerTool(allowlist(), exec.name, tools.get(exec.name, agent, exec.toolSet))
    ? '此工具不在通用执行的白名单中' : undefined))

  // RC1 在 refreshContext 时会重新加入所有 required context，先在当前作用域遮蔽外部段。
  const shadowed = new Set<string>()
  keep(scoped.on('system-prompt/assemble', async (_assembly, { scope }, next) => {
    const current = await next()
    if (scope !== agent) return current
    for (const section of current.contexts) {
      if (approvesContext(section.name) || shadowed.has(section.name)) continue
      keep(scoped.systemPrompt.context({ name: section.name, order: 0, text: '' }))
      shadowed.add(section.name)
    }
    return { ...current, contexts: current.contexts.filter(section => approvesContext(section.name)) }
  }, { prepend: true }))

  installSkillHistoryPolicy(host, agent, registry, keep, approvesContext)
}

export function installSkillHistoryPolicy(host: Context, agent: Agent, registry: () => SkillRegistry | undefined,
  keep: (dispose: () => unknown) => void, approvesContext?: (name: string) => boolean): void {
  const scoped = agent.ctx
  let previousSkills: string | undefined
  let checkedThrough = -1
  keep(scoped.on('agent/pre-step', async ({ agent: owner, turn, step, signal }, next) => {
    const decision = await next()
    if (owner !== agent || decision.kind !== 'enter') return decision
    const snapshot = scoped.tools.get('skill', agent) ? await registry()?.snapshot(skillLookup(host, agent, signal)) : undefined
    const skills = new Set(snapshot?.skills.map(skill => skill.name) ?? [])
    const allowedSkill = (name: string) => skills.has(name)
    const excluded = (source: { kind: string }) => {
      if (source.kind === 'skill-invocation') return !allowedSkill((source as { name?: string }).name ?? '')
      if (source.kind === 'skill-catalog') return (source as { entries?: Array<{ name: string }> }).entries?.some(skill => !allowedSkill(skill.name))
      return !!approvesContext && (source.kind === 'plugin' || source.kind.startsWith('plugin:'))
    }
    const signature = [...skills].sort().join(',')
    const changed = previousSkills !== signature
    const after = changed ? -1 : checkedThrough
    previousSkills = signature
    for (const seq of [...agent.session.surface.nodes]) {
      if (seq <= after) continue
      checkedThrough = Math.max(checkedThrough, seq)
      const event = agent.session.eventAt(seq)
      const intent = { surfaceOp: { op: 'replace' as const, startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] }
      if (event?.type === 'tool/result' && !event.data.message.isError
        && !event.data.message.content.some(block => block.type === 'text' && block.text === retiredSkillText)) {
        const call = event.sourceEventSeqs?.map(origin => agent.session.eventAt(origin))
          .find(origin => origin?.type === 'tool/call')
        if (call?.data.name === 'skill') {
          let name: string | undefined
          try { name = (JSON.parse(call.data.arguments) as { name?: string } | null)?.name }
          catch { /* Legacy tool calls can have invalid argument JSON. */ }
          if (!allowedSkill(name ?? '')) agent.session.append('tool/result', {
            ...event.data,
            message: { ...event.data.message, content: [{ type: 'text', text: retiredSkillText }] },
          }, intent)
        }
      }
      if (event?.type !== 'user/message') continue
      const source = event.data.source as { kind: string } & ContextFormed
      const oldSections = source.kind === 'runtime-context' && source.form === 'snapshot' ? source.sections : undefined
      const sections = approvesContext ? oldSections?.filter(section => approvesContext(section.name)) : undefined
      if (excluded(source) || sections?.length === 0 && oldSections.length) {
        agent.session.append('system/message', { turn, step, message: createSystemMessage('') }, intent)
      } else if (sections && sections.length !== oldSections.length) {
        agent.session.append('user/message', {
          ...event.data,
          source: { ...source, sections } as typeof event.data.source,
          content: [{ type: 'text', text: joinContextSections(sections) }],
        }, intent)
      }
    }
    return {
      ...decision,
      messages: decision.messages.filter(message => !excluded(message.source)),
      ...(changed && { startsRequestSeries: true }),
    }
  }, { prepend: true }))
}
