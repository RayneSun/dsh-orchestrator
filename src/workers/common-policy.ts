import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import { joinContextSections } from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import { commonWorkerToolNames } from '../capabilities.ts'
import type { ModuleTarget } from './modules.ts'
import { moduleContextName, skillLookup } from './module-context.ts'
import { legacyContexts, runtimeContexts } from './prompt-policy.ts'
import type { SkillRegistry } from './skills.ts'
import { isWorkerReportTool } from './tools.ts'
import { memoryReadToolName } from '../memory/names.ts'
import { retireHistoryNodes } from '../session-history.ts'

const defaultTools = new Set(commonWorkerToolNames)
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
  registry: () => SkillRegistry | undefined, keep: (dispose: () => unknown) => void, memoryEnabled = () => false) {
  const scoped = agent.ctx
  const tools = scoped.tools
  keep(tools.guard(exec => exec.agent === agent
    && !(exec.name === memoryReadToolName ? memoryEnabled() : permitsCommonWorkerTool(allowlist(), exec.name, exec.definition))
    ? '此工具不在通用执行的白名单中' : undefined))

  installSkillHistoryPolicy(host, agent, registry, keep, true)
}

/** Retire old user-role snapshots and removed skills in one pass over the model surface. */
export function installSkillHistoryPolicy(host: Context, agent: Agent, registry: (() => SkillRegistry | undefined) | undefined,
  keep: (dispose: () => unknown) => void, restrictContexts = false): void {
  const scoped = agent.ctx
  let previousSkills: string | undefined
  let checkedThrough = -1
  keep(scoped.on('agent/pre-step', async ({ agent: owner, turn, step, signal }, next) => {
    const decision = await next()
    if (owner !== agent || decision.kind !== 'enter') return decision
    const snapshot = registry && scoped.tools.get('skill', agent) ? await registry()?.snapshot(skillLookup(host, agent, signal)) : undefined
    const skills = new Set(snapshot?.skills.map(skill => skill.name) ?? [])
    const allowedSkill = (name: string) => skills.has(name)
    const excluded = (source: { kind: string }) => {
      if (registry && source.kind === 'skill-invocation') return !allowedSkill((source as { name?: string }).name ?? '')
      if (registry && source.kind === 'skill-catalog') return (source as { entries?: Array<{ name: string }> }).entries?.some(skill => !allowedSkill(skill.name))
      return restrictContexts && (source.kind === 'plugin' || source.kind.startsWith('plugin:'))
    }
    const signature = registry ? [...skills].sort().join(',') : undefined
    let changed = previousSkills !== signature
    const after = changed ? -1 : checkedThrough
    previousSkills = signature
    const retired = new Set<SessionSeq>()
    for (const seq of [...agent.session.surface.nodes]) {
      if (seq <= after) continue
      checkedThrough = Math.max(checkedThrough, seq)
      const event = agent.session.eventAt(seq)
      const intent = { surfaceOp: { op: 'replace' as const, startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] }
      if (event?.type === 'system/message') {
        const { message } = event.data
        const section = message.source.sections?.find(section => section.name === moduleContextName && section.state === 'active')
        const block = section && message.content[section.contentIndex]
        if (block?.type === 'text' && /^# 可用 Skill\n\n(?:- `|<available_skills>\n)/.test(block.text)) {
          // The unattributed placeholder asks DSH to rebuild effective system sections this step.
          retired.add(seq)
        }
      }
      if (registry && event?.type === 'tool/result' && !event.data.message.isError
        && !event.data.message.content.some(block => block.type === 'text' && block.text === retiredSkillText)) {
        const call = event.sourceEventSeqs?.map(origin => agent.session.eventAt(origin))
          .find(origin => origin?.type === 'tool/call')
        if (call?.data.name === 'skill') {
          let name: string | undefined
          try { name = (JSON.parse(call.data.arguments) as { name?: string } | null)?.name }
          catch { /* Legacy tool calls can have invalid argument JSON. */ }
          if (!allowedSkill(name ?? '')) {
            agent.session.append('tool/result', {
              ...event.data,
              message: { ...event.data.message, content: [{ type: 'text', text: retiredSkillText }] },
            }, intent)
            changed = true
          }
        }
      }
      if (event?.type !== 'user/message') continue
      const source = event.data.source as { kind: string } & ContextFormed
      const oldSections = source.kind === 'runtime-context' && source.form === 'snapshot' ? source.sections : []
      const sections = oldSections.filter(({ name }) => restrictContexts ? runtimeContexts.has(name) : !legacyContexts.has(name))
      if (excluded(source) || !sections.length && oldSections.length) {
        retired.add(seq)
      } else if (sections.length !== oldSections.length) {
        agent.session.append('user/message', {
          ...event.data,
          source: { ...source, sections } as typeof event.data.source,
          content: [{ type: 'text', text: joinContextSections(sections) }],
        }, intent)
      } else continue
      changed = true
    }
    retireHistoryNodes(scoped, agent, turn, step, signal, retired)
    for (const seq of retired) checkedThrough = Math.min(checkedThrough, seq - 1)
    return {
      ...decision,
      messages: decision.messages.filter(message => !excluded(message.source)),
      ...((changed || retired.size > 0) && { startsRequestSeries: true }),
    }
  }, { prepend: true }))
}
