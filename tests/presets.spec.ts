import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildPresetDefinitions, LEAD_PRESET, WORKER_PRESET } from '../src/presets.ts'

describe('Orchestrator agent presets', () => {
  const presets = buildPresetDefinitions()
  const byId = new Map(presets.map(preset => [preset.id, preset]))

  it('只注册主控和通用执行，白日梦通过主控预设运行', () => {
    expect(presets.map(preset => preset.id)).toEqual([LEAD_PRESET, WORKER_PRESET])
  })

  it('只有执行会话挂载 AGENTS，Lead 装载原生读写但不装载补丁工具', () => {
    const { name, plugins: lead } = byId.get(LEAD_PRESET)!
    expect(name).toBe('司南')
    expect(lead.find(row => row.id === 'persona')!.config).toMatchObject({
      includeRuntimeContext: false,
      prefix: expect.stringContaining('你是司南（Navi）'),
    })
    expect(lead.find(row => row.id === 'tool-fs')!.config).toMatchObject({ read: true, readImage: true, write: true, edit: true, applyPatch: false })
    for (const id of ['agent-instructions', 'tool-todo', 'skill-filesystem']) expect(lead.some(row => row.id === id)).toBe(false)
    const instructions = byId.get(WORKER_PRESET)!.plugins.filter(row => row.id === 'agent-instructions')
    expect(instructions).toHaveLength(1)
    expect(instructions[0].config).toMatchObject({ maxBytes: 65536 })
  })

  it('两种预设都通过隔离的 Skill 注册表加载 DSH 原生目录', () => {
    for (const [preset, role] of [[LEAD_PRESET, 'lead'], [WORKER_PRESET, 'worker']] as const) {
      const scope = byId.get(preset)!.plugins.find(row => row.id === `${role}-skill-scope`)
      expect(scope).toMatchObject({
        isolate: { skills: true },
        config: [
          { name: '@cmjt/dsh-orchestrator/worker-runtime', config: { role } },
          { name: '@deepseek-ai/dsh-tool-skill' },
        ],
      })
    }
  })

  it('压缩插件放在独立 isolate group 中', () => {
    for (const preset of presets) {
      const group = preset.plugins.find(row => row.id === 'compaction')
      expect(group).toMatchObject({
        name: 'cordis:group',
        group: true,
        isolate: { compaction: true, toolResultPruner: true },
      })
      expect(Array.isArray(group!.config)).toBe(true)
    }
  })

  it('统一 Worker 组合完整执行工具集，且不组合高层编排循环插件', () => {
    // 展开 cordis:group 的子行，delegation/compaction 组内的插件也计入
    const flatten = (rows: readonly any[]): Set<string> => new Set(rows.flatMap(row =>
      row.group ? [row.name, ...flatten(row.config as any[])] : [row.name]))
    const names = flatten(byId.get(WORKER_PRESET)!.plugins)
    for (const name of [
      '@deepseek-ai/dsh-tool-bash',
      '@deepseek-ai/dsh-tool-fs',
      '@deepseek-ai/dsh-tool-fs-search',
      '@deepseek-ai/dsh-tool-jobs',
      '@deepseek-ai/dsh-tool-skill',
      '@deepseek-ai/dsh-skill-filesystem',
      '@deepseek-ai/dsh-tool-todo',
      '@deepseek-ai/dsh-tool-web',
      '@deepseek-ai/dsh-tool-goal',
      '@deepseek-ai/dsh-command-goal',
      '@deepseek-ai/dsh-tool-present',
      '@deepseek-ai/dsh-plugin-manager/tools',
      '@deepseek-ai/dsh-persona',
      // 子智能体工具组（spawn/fork 与控制面）
      '@deepseek-ai/dsh-tool-subagent',
      '@deepseek-ai/dsh-tool-subagent-control',
    ]) {
      expect(names.has(name)).toBe(true)
    }
    for (const name of [
      // 原生提问由增强问题通道替代；高层编排循环不组合。
      '@deepseek-ai/dsh-tool-ask-user',
      // 禁止高层编排循环
      '@deepseek-ai/dsh-tool-workflow',
      '@deepseek-ai/dsh-tool-ralph',
      '@deepseek-ai/dsh-workflow-ptc',
    ]) {
      expect(names.has(name)).toBe(false)
    }
  })

  it('common persona 只提供通用执行约束', () => {
    const persona = byId.get(WORKER_PRESET)!.plugins.find(row => row.id === 'persona')
    const prefix = String((persona!.config as { prefix: string }).prefix)
    expect(prefix).not.toMatch(/task_(running|completed|failed|todo)/)
    expect(prefix).toContain('工作区')
    expect(prefix).toContain('用户个人文件和系统缓存绝不擅自删除')
    expect(prefix).not.toContain('request_user_input')
    expect(prefix).toContain('subagent')
    expect(prefix).not.toContain('禁止再派生')
  })

  it('Lead 只增加制品交付能力，不因此挂载 Worker 执行工具', () => {
    const names = new Set(byId.get(LEAD_PRESET)!.plugins.map(row => row.name))
    expect(names.has('@deepseek-ai/dsh-tool-present')).toBe(true)
    expect(names.has('@deepseek-ai/dsh-tool-bash')).toBe(false)
    expect(names.has('@deepseek-ai/dsh-tool-schedule')).toBe(false)
  })

  it('bundle patch 不把新建会话改成主控', () => {
    const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
    expect(patch).toContain('id: agent-preset-registry')
    expect(patch).not.toContain('selectedDefault: may-orchestrator-lead')
    expect(patch).toContain('default: standard')
  })
})
