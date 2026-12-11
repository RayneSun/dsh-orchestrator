import { taskCompletedInputSchema, type TaskCompletedInput, type UiRef } from '../types.ts'

/** Promote a Core display copied into the result to the field used for delivery authorization. */
export function normalizeCompletedDisplay(input: TaskCompletedInput): TaskCompletedInput {
  const lines = input.result.match(/[^\n]*\n|[^\n]+$/g) ?? []
  let open: { marker: string; start: number; display: boolean } | undefined
  let uiRef = input.uiRef
  let remainingFrom = 0
  const result: string[] = []

  for (const [index, line] of lines.entries()) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.replace(/\r?\n$/, ''))
    if (!fence) continue
    const [, marker, info] = fence
    if (!open) {
      if (marker[0] === '`' && info.includes('`')) continue
      open = { marker, start: index, display: marker === '```' && info.trim() === 'dsh-ui' }
      continue
    }
    if (marker[0] !== open.marker[0] || marker.length < open.marker.length || info.trim()) continue
    const reference = open.display ? displayReference(lines.slice(open.start + 1, index).join('').trim()) : undefined
    if (reference) {
      if (uiRef && uiRef !== reference) throw new Error('任务结果包含不同的展示引用，请选择一张并通过 uiRef 提交。')
      uiRef = reference
      result.push(lines.slice(remainingFrom, open.start).join(''))
      remainingFrom = index + 1
    }
    open = undefined
  }

  if (remainingFrom === 0) return input
  result.push(lines.slice(remainingFrom).join(''))
  return { ...input, uiRef, result: result.join('').trim() || '已生成展示卡片。' }
}

function displayReference(value: string): UiRef | undefined {
  const parsed = taskCompletedInputSchema.shape.uiRef.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
