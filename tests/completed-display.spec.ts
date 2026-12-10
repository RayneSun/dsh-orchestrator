import { describe, expect, it } from 'vitest'
import { normalizeCompletedDisplay } from '../src/workers/completed-display.ts'
import type { UiRef } from '../src/types.ts'

const card: UiRef = 'ui_12345678-1234-4234-8234-123456789abc'
const anotherCard: UiRef = 'ui_12345678-90ab-cdef-1234-567890abcdef'
const code = '```'
const embed = (reference: string, newline = '\n') => [code + 'dsh-ui', reference, code].join(newline)

describe('normalizeCompletedDisplay', () => {
  it('promotes the canonical display fence and preserves the result and artifacts', () => {
    const input = { result: `已整理步骤。\n\n${embed(card)}`, artifacts: ['steps.md'], header: '已完成' }
    expect(normalizeCompletedDisplay(input)).toEqual({ ...input, result: '已整理步骤。', uiRef: card })
  })

  it('deduplicates repeated references and keeps one reference when explicitly provided', () => {
    const result = `${embed(card)}\n\n${embed(card)}`
    for (const uiRef of [undefined, card]) {
      expect(normalizeCompletedDisplay({ result, uiRef })).toEqual({ result: '已生成展示卡片。', uiRef: card })
    }
  })

  it('handles Windows-style lines and retains the original line endings in the prose', () => {
    const result = `第一点\r\n第二点\r\n\r\n${embed(card, '\r\n')}`
    expect(normalizeCompletedDisplay({ result })).toEqual({ result: '第一点\r\n第二点', uiRef: card })
  })

  it.each([
    { result: embed(card), uiRef: anotherCard },
    { result: `${embed(card)}\n\n${embed(anotherCard)}` },
  ])('asks the worker to choose one if the result refers to multiple displays', (input) => {
    expect(() => normalizeCompletedDisplay(input)).toThrow('请选择一张并通过 uiRef 提交')
  })

  it.each([
    `卡片编号 ${card}`,
    `[[dsh-ui:${card}]]`,
    embed('ui_invalid'),
    embed('{"items":[]}'),
    `${code}dsh-ui\n${card}`,
    [code + 'markdown', '示例', embed(card), code].join('\n'),
    [code + '`markdown', '示例', embed(card), code + '`'].join('\n'),
    ['~~~markdown', embed(card), '~~~'].join('\n'),
    embed(`${card}\n额外内容`),
  ])('leaves noncanonical and nested example syntax untouched', (result) => {
    const input = { result }
    expect(normalizeCompletedDisplay(input)).toBe(input)
  })
})
