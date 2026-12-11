import { expect, it } from 'vitest'
import { legacyQuestionCards } from '../src/client/legacy-questions.ts'

it('回看旧题干、选项及答复，媒体只保留历史名称', () => {
  const [card] = legacyQuestionCards([{
    id: 'q1', header: '封面', question: '选哪张？', detail: '比较两版配色',
    media: [{ kind: 'video', source: 'previews/motion.mp4', caption: '转场', poster: 'previews/cover.png' }],
    options: [
      { id: 'blue', label: '蓝色', description: '高对比', preview: { kind: 'image', source: 'previews/blue.png' } },
      { id: 'red', label: '红色' },
    ],
  }, { id: 'q2', question: '还要调整什么？' }], [
    { id: 'q1', selected: ['blue', '红色', '旧标签'], custom: '保留字体' },
  ])
  expect(card?.items.map(item => item.content)).toEqual([
    '封面', '选哪张？', '比较两版配色', '历史素材 · 视频 转场（封面 cover.png）',
    '蓝色 · 高对比', '历史素材 · 图片 blue.png', '红色', '回答 · 蓝色；红色；旧标签', '保留字体',
    '还要调整什么？', '未作答',
  ])
  expect(card?.items.every(item => item.type === 'text')).toBe(true)
})

it('保留缺少对应题干的早期答复', () => {
  const [card] = legacyQuestionCards([], [{ id: 'q1', selected: ['旧标签'], custom: '补充' }])
  expect(card.items.map(item => item.content)).toEqual(['回答 · [q1] · 旧标签', '补充'])
  expect(legacyQuestionCards()).toEqual([])
})

it('大批旧题目拆为多个 Core 卡片，保留完整的长答案', () => {
  const preview = { kind: 'image' as const, source: 'cover.png' }
  const questions = Array.from({ length: 10 }, (_, index) => ({
    id: `q${index}`, question: `问题 ${index}`,
    media: Array.from({ length: 12 }, () => preview),
    options: Array.from({ length: 10 }, (_, option) => ({ id: `o${option}`, label: `选项 ${option}`, preview })),
  }))
  const custom = '答'.repeat(2000)
  const cards = legacyQuestionCards(questions, [{ id: 'q9', selected: [], custom }])
  expect(cards).toHaveLength(2)
  expect(cards.every(card => card.items.length <= 200)).toBe(true)
  expect(cards.flatMap(card => card.items).at(-1)?.content).toBe(custom)
})
