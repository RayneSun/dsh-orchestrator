import { readPrompt } from '../messages.ts'
import type { MemoryEntry, MemoryStore } from './store.ts'

const memoryPrompt = readPrompt('memory')
const defaultPersonal = readPrompt('personal.default')

function summarySection(file: string, label: string, text: string): string {
  const body = text.replace(/^ {0,3}#(?:[ \t]+[^\r\n]*)?(?:\r?\n|$)/u, '').trimStart()
  return `## ${label}\n\n<${file}>\n${body}\n</${file}>`
}

function indexLine({ id, name, description, whenToUse }: MemoryEntry): string {
  const fenceLength = 1 + Math.max(0, ...Array.from(id.matchAll(/`+/gu), ([run]) => run.length))
  const fence = '`'.repeat(fenceLength)
  const code = fenceLength === 1 ? `\`${id}\`` : `${fence} ${id} ${fence}`
  const label = name.replace(/[\\[\]]/gu, '\\$&')
  return `- ${code}: [${label}] ${description}${whenToUse ? `（${whenToUse}）` : ''}`
}

export function memoryContext(store: MemoryStore, signal?: AbortSignal): string {
  const sections = [memoryPrompt]
  for (const [name, label] of [['personal', '助理设定'], ['profile', '用户画像']] as const) {
    const summary = store.startupSummary(name)
    if (summary?.text) sections.push(summarySection(summary.file, label, summary.text))
    else if (summary) sections.push(`## ${label}\n\n需要时用 \`hippocampus_read\` 传入 \`{"${name}":true}\`。`)
    else if (name === 'personal') sections.push(summarySection('persona.md', label, defaultPersonal))
  }

  const index = Array.from(store.catalog(signal), indexLine).join('\n')
  const entries = index ? `需要详情时，调用 \`hippocampus_read\`，将行首的 ID 传入 \`id\`。\n\n${index}` : '暂无条目。'
  sections.push(`## 条目索引\n\n记忆目录 \`${store.root}\`\n\n${entries}`)
  return sections.join('\n\n')
}
