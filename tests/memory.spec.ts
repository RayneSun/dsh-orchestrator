import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import { afterEach, describe, expect, it } from 'vitest'
import { memoryContext } from '../src/memory/context.ts'
import { installMemoryHistory } from '../src/memory/history.ts'
import { memoryContextName } from '../src/memory/names.ts'
import { LEAD_PROMPT, LEAD_PROMPT_WITH_MEMORY, hasLeadMemoryCapability, readPrompt } from '../src/messages.ts'
import { prepareMemoryRoot } from '../src/memory/migration.ts'
import { isPathInWritableDirectory } from '../src/memory/runtime.ts'
import { HippocampusSkills } from '../src/memory/skills.ts'
import { MemoryStore } from '../src/memory/store.ts'
import { createMemoryReadTool } from '../src/memory/tools.ts'
import { LEAD_PRESET } from '../src/workers/catalog.ts'
import { agentSurface } from './helpers/agent-surface.ts'

const fixtures: string[] = []
async function profile() {
  const directory = await mkdtemp(join(tmpdir(), 'orchestrator-memory-'))
  fixtures.push(directory)
  return directory
}
async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}
const note = (description: string) => `---\nname: 文件格式\ndescription: ${description}\nwhenToUse: 撰写报告时\n---\n\n相关正文 [参考](work/references/example.md)。\n`

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('Markdown memory', () => {
  it('首次读取短画像与 personal，只有查询时读取正文和引用', async () => {
    const root = await prepareMemoryRoot(await profile())
    const store = new MemoryStore(root)
    const path = join(root, 'memory/areas/work.md')
    await put(join(root, 'profile.md'), '# 旧画像\r\n\r\n随请求加载，无需补标记。')
    await put(join(root, 'persona.md'), '# 个人约定\n\n## 沟通\n重要约定。')
    await put(path, note('文档格式'))
    await put(join(root, 'memory/areas/work/references/example.md'), '参考正文')
    const first = memoryContext(store)
    expect(first.match(/^#+ (?:长期记忆|助理设定|用户画像|条目索引)$/gmu))
      .toEqual(['# 长期记忆', '## 助理设定', '## 用户画像', '## 条目索引'])
    expect(first).toContain('## 助理设定\n\n<persona.md>\n## 沟通\n重要约定。\n</persona.md>')
    expect(first).toContain('## 用户画像\n\n<profile.md>\n随请求加载，无需补标记。\n</profile.md>')
    expect(store.readSummary('profile')?.text).toContain('# 旧画像')
    for (const text of ['areas/work', '文档格式', '撰写报告时']) expect(first).toContain(text)
    expect(first).not.toMatch(/参考正文|example\.md/)
    expect(store.readEntry('areas/work')).toMatchObject({ path, text: expect.stringContaining('相关正文') })
    expect(store.readEntry('areas/work', 'example.md')?.text).toBe('参考正文')
    expect(() => store.readEntry('areas/work', '../work.md')).toThrow()
    await put(path, note('新文档格式'))
    expect(memoryContext(store)).toContain('新文档格式')
  })

  it('空目录提供共享维护规则和助理设定，主控写入规则仅位于启用时的能力清单', async () => {
    const root = await prepareMemoryRoot(await profile())
    const store = new MemoryStore(root)
    const context = memoryContext(store)
    expect(context).not.toMatch(/## 主控助理|## 通用执行|事项一旦派发/u)
    expect(context).toContain('遗漏了关键用途时，校正该条目的索引')
    expect(context).toContain('加载 `hippocampus-memory`')
    expect(context).toContain(`## 助理设定\n\n<persona.md>\n${readPrompt('personal.default')}\n</persona.md>`)
    expect(hasLeadMemoryCapability(LEAD_PROMPT)).toBe(false)
    expect(hasLeadMemoryCapability(LEAD_PROMPT_WITH_MEMORY)).toBe(true)
    const capabilities = LEAD_PROMPT_WITH_MEMORY.split('# 你能做什么\n')[1].split('## 决策与派发')[0]
    expect(capabilities).toContain('由你用 `write` / `edit` 完成简单记录')
    expect(capabilities).toContain('事项一旦派发，相关记忆由接手的子会话维护')
  })

  it('索引直接位于记忆根目录的条目，保持旧条目 ID 和引用可用', async () => {
    const root = await prepareMemoryRoot(await profile())
    const store = new MemoryStore(root)
    const current = join(root, 'areas/work.md')
    const previous = join(root, 'memory/areas/work.md')
    await put(current, note('根目录条目'))
    await put(previous, note('原有条目'))
    await put(join(root, 'memory/areas/work/union/benefits.md'), note('多级领域'))
    await put(join(root, 'memory/saved`note.md'), note('反引号文件名').replace('name: 文件格式', 'name: 资料 [旧]'))
    await put(join(root, 'areas/work/references/example.md'), note('引用保持按需读取'))
    await put(join(root, 'areas/.hidden/note.md'), note('隐藏条目'))
    await put(join(root, 'areas/invalid.md'), '---\nname: 缺少描述\n---\n')
    await put(join(root, 'skills/sample/SKILL.md'), note('原生技能'))
    await put(join(root, 'profile.md'), note('画像保持单独注入'))

    const index = [...store.catalog()]
    expect(index.map(entry => entry.id).sort()).toEqual(['./areas/work', 'areas/work', 'areas/work/union/benefits', 'saved`note'])
    const context = memoryContext(store)
    expect(context).toContain('- `./areas/work`: [文件格式] 根目录条目（撰写报告时）')
    expect(context).toContain('- `areas/work/union/benefits`: [文件格式] 多级领域（撰写报告时）')
    expect(context).toContain('- `` saved`note ``: [资料 \\[旧\\]] 反引号文件名（撰写报告时）')
    expect(store.readEntry('./areas/work')?.path).toBe(current)
    expect(store.readEntry('areas/work')?.path).toBe(previous)
    expect(store.readEntry('./areas/work', 'example.md')?.text).toContain('相关正文')
    expect(store.readEntry('./profile')).toBeUndefined()
    expect(() => store.readEntry('./../work')).toThrow()
  })

  it('全量展开索引，长画像和条目正文可按需读取', async () => {
    const root = await prepareMemoryRoot(await profile())
    const store = new MemoryStore(root)
    await put(join(root, 'profile.md'), '画像条目'.repeat(300))
    await put(join(root, 'personal.md'), '常用称呼')
    await Promise.all(Array.from({ length: 30 }, (_, i) =>
      put(join(root, 'memory', `note-${i}.md`), note('按需查阅'.repeat(35)))))
    const context = memoryContext(store)
    expect(context).toContain('<personal.md>\n常用称呼\n</personal.md>')
    expect(context).toContain('{"profile":true}')
    expect(context).toContain(`记忆目录 \`${root}\``)
    expect(context.match(/^- `note-\d+`: /gmu)).toHaveLength(30)
    expect(context).not.toMatch(/hippocampus_catalog|画像条目|相关正文/u)
    expect(store.readSummary('profile')?.text).toContain('画像条目')
    const tool = createMemoryReadTool(() => store)
    expect(tool.name).toBe('hippocampus_read')
    expect(tool.presentCall?.({})).toMatchObject({ title: '正在回忆' })
  })
})

it.each([false, true])('已缓存的旧主控身份会撤下，记忆开启状态为 %s', async enabled => {
  const f = await agentSurface()
  const stop = installMemoryHistory(f.ctx, () => enabled ? LEAD_PRESET : undefined, () => '/memory')
  try {
    const session = await f.createSession('lead-persona-history')
    Object.assign(f.agent, { session })
    const prompt = '你是用户的主控助理。' + (enabled ? '\n- 记忆查询和维护：旧说明' : '')
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('system/message', { turn: 1, step: 1, message: createMessage({
      role: 'system', content: [{ type: 'text', text: prompt }],
      source: { kind: 'system-prompt', sections: [{ name: PERSONA_PREFIX_SECTION, order: 0, state: 'active', contentIndex: 0 }] },
    }) }, { surfaceOp: 'append' })
    session.append('step/end', { turn: 1, step: 1 })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const propose = (turn: number) => f.agent.ctx.waterfall('agent/pre-step', {
      agent: f.agent, turn, step: 1, signal: AbortSignal.timeout(5000), messages: [],
      modelSelection: { provider: 'test', model: 'test' },
    }, async () => ({ kind: 'enter' as const, messages: [] }))
    session.append('turn/start', { turn: 2 })
    expect(await propose(2)).toHaveProperty('startsRequestSeries', true)
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 3 })
    expect(await propose(3)).toHaveProperty('startsRequestSeries', true)
    session.append('step/start', { turn: 3, step: 1 })
    session.append('step/end', { turn: 3, step: 1 })
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    await Promise.resolve()
    expect(session.snapshotEvents().at(-1)?.type).toBe('turn/end')
    session.append('turn/start', { turn: 4 })
    expect(await propose(4)).toHaveProperty('startsRequestSeries', true)
    expect(JSON.stringify(session.deriveMessages())).toContain('你是用户的主控助理')
    session.append('step/start', { turn: 4, step: 1 })
    await Promise.resolve()
    expect(JSON.stringify(session.deriveMessages())).not.toContain('你是用户的主控助理')
    session.append('step/end', { turn: 4, step: 1 })
    session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
  } finally {
    stop()
    await f.dispose()
  }
})

it('Standard 旧会话升级或关闭记忆时撤下旧插件的快照并保留工作目录', async () => {
  const f = await agentSurface()
  let enabled = true
  const stop = installMemoryHistory(f.ctx, () => enabled ? 'standard' : undefined, () => '/memory')
  try {
    const session = await f.createSession('standard-memory-history')
    Object.assign(f.agent, { session })
    const sections = [
      { name: 'working-directory:current', text: 'Current working directory: /tmp', order: 100, required: true },
      { name: 'hippocampus:memory', text: '旧插件画像', order: 90, required: true },
      { name: memoryContextName, text: '内置记忆快照', order: 90, required: true },
    ]
    session.append('user/message', createUserMessage({
      source: { kind: 'runtime-context', form: 'snapshot', sections } as unknown as Parameters<typeof createUserMessage>[0]['source'],
      content: [{ type: 'text', text: sections.map(section => section.text).join('\n') }],
    }), { surfaceOp: 'append' })
    const step = (turn: number) => f.agent.ctx.waterfall('agent/pre-step', {
      agent: f.agent, turn, step: 1, signal: AbortSignal.timeout(5000), messages: [],
      modelSelection: { provider: 'test', model: 'test' },
    }, async () => ({ kind: 'enter' as const, messages: [] }))
    const modelSurface = () => JSON.stringify(session.deriveMessages())

    await step(1)
    expect(modelSurface()).not.toContain('旧插件画像')
    expect(modelSurface()).toContain('内置记忆快照')
    enabled = false
    await step(2)
    expect(modelSurface()).not.toMatch(/旧插件画像|内置记忆快照/)
    expect(modelSurface()).toContain('Current working directory: /tmp')
  } finally {
    stop()
    await f.dispose()
  }
})

describe('memory directory', () => {
  it('迁移保持根文件、条目及引用，保留来源，且不会反复覆盖或复活已遗忘条目', async () => {
    const dir = await profile()
    const old = join(dir, 'data/dsh-hippocampus')
    for (const path of ['profile.md', 'personal.md', 'memory/work.md', 'memory/work/references/example.md']) {
      await put(join(old, path), path)
    }
    const next = await prepareMemoryRoot(dir)
    expect(next).toMatch(/\/data\/dsh-orchestrator\/hippocampus$/u)
    expect(await readFile(join(next, 'memory/work/references/example.md'), 'utf8')).toBe('memory/work/references/example.md')
    expect(await readFile(join(next, 'persona.md'), 'utf8')).toBe('personal.md')
    await rm(join(next, 'memory/work.md'))
    expect(await prepareMemoryRoot(dir)).toBe(next)
    await expect(readFile(join(next, 'memory/work.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(old, 'memory/work.md'), 'utf8')).toBe('memory/work.md')
  })

  it('先核对已有数据，冲突不导入其他条目，修正后可重试或指定自定义路径', async () => {
    const dir = await profile()
    const target = await prepareMemoryRoot(dir)
    const source = join(dir, 'data/dsh-hippocampus')
    await put(join(source, 'memory/note.md'), note('来源'))
    await put(join(source, 'profile.md'), '原画像')
    await put(join(target, 'profile.md'), '目标画像')
    await expect(prepareMemoryRoot(dir)).rejects.toThrow('profile.md')
    await expect(readFile(join(target, 'memory/note.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    await put(join(target, 'profile.md'), '原画像')
    expect(await prepareMemoryRoot(dir)).toBe(target)
    expect(await readFile(join(target, 'memory/note.md'), 'utf8')).toBe(note('来源'))
    const custom = join(dir, 'custom')
    expect(await prepareMemoryRoot(dir, custom)).toBe(await realpath(custom))
    await expect(readFile(join(custom, 'profile.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('从当前内置目录升级，保留条目 ID 和来源', async () => {
    const dir = await profile()
    const previous = join(dir, 'data/dsh-orchestrator/memory')
    await put(join(previous, 'personal.md'), '现行助理设定')
    await put(join(previous, 'areas/work.md'), note('现行条目'))
    await put(join(dir, 'data/dsh-hippocampus/profile.md'), '旧独立画像')
    const root = await prepareMemoryRoot(dir)
    const store = new MemoryStore(root)
    expect(store.readSummary('personal')).toMatchObject({ path: join(root, 'persona.md'), text: '现行助理设定' })
    expect([...store.catalog()].map(entry => entry.id)).toEqual(['./areas/work'])
    expect(store.readSummary('profile')).toBeUndefined()
    expect(await readFile(join(previous, 'personal.md'), 'utf8')).toBe('现行助理设定')
  })

  it('写入按记忆目录范围准入，支持任意文件布局并拒绝越界链接', async () => {
    const dir = await profile()
    const root = await prepareMemoryRoot(dir)
    const outside = join(dirname(root), 'workspace')
    await mkdir(outside)
    await symlink(outside, join(root, 'memory/outside'))
    await symlink(join(root, 'memory'), join(root, 'inside'))
    await symlink(join(outside, 'missing.md'), join(root, 'broken.md'))
    expect(isPathInWritableDirectory(root, join(root, 'personal.md'))).toBe(true)
    expect(isPathInWritableDirectory(root, join(root, 'areas/work.md'))).toBe(true)
    expect(isPathInWritableDirectory(root, join(root, '.support/config.json'))).toBe(true)
    expect(isPathInWritableDirectory(root, join(root, 'inside/new/note.md'))).toBe(true)
    expect(isPathInWritableDirectory(root, join(root, 'memory/outside/note.md'))).toBe(false)
    expect(isPathInWritableDirectory(root, join(root, 'broken.md'))).toBe(false)
    expect(isPathInWritableDirectory(root, join(outside, 'note.md'))).toBe(false)
  })
})

describe('Hippocampus skills', () => {
  it('发现自进化 Skill、按需读取最新正文，并随长期记忆开关撤回', async () => {
    const root = await prepareMemoryRoot(await profile())
    const directory = join(root, 'skills', 'prepare-report')
    const path = join(directory, 'SKILL.md')
    const content = (body: string, name = 'prepare-report') => `---\nname: ${name}\ndescription: 整理报告\n---\n\n${body}`
    let enabled = true
    const skills = new HippocampusSkills(() => enabled ? root : undefined)
    expect((await skills.snapshot()).skills).toEqual([])
    await put(path, content('原步骤'))
    await put(join(root, 'skills', 'wrong-name', 'SKILL.md'), content('目录名称不符'))
    await put(join(root, 'skills', 'genui', 'SKILL.md'), content('内置技能同名', 'genui'))
    const snapshot = (await skills.snapshot()).skills
    expect(snapshot).toEqual([expect.objectContaining({ name: 'prepare-report', provider: 'orchestrator-hippocampus' })])
    expect(snapshot[0]).not.toHaveProperty('content')
    expect(await skills.get('prepare-report')).toMatchObject({ content: '原步骤', resourceBase: { kind: 'directory', path: directory } })
    await put(path, content('新步骤'))
    expect(await skills.get('prepare-report')).toMatchObject({ content: '新步骤' })
    enabled = false
    expect((await skills.snapshot()).skills).toEqual([])
    expect(await skills.get('prepare-report')).toBeUndefined()
    enabled = true
    await rm(path)
    expect((await skills.snapshot()).skills).toEqual([])
  })
})
