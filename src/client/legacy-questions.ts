import type { QuestionAnswer, QuestionItem } from '../types.ts'

type Media = NonNullable<QuestionItem['media']>[number]
type TextItem = { type: 'text'; content: string; size: 'h3' | 'body' | 'muted' }

const mediaTypes: Record<Media['kind'], string> = { image: '图片', audio: '音频', video: '视频', file: '文件' }
const maxGenuiNodes = 200

function mediaItem(media: Media): TextItem {
  const caption = media.caption ?? media.source.split('/').at(-1)
  const poster = media.poster ? `（封面 ${media.poster.split('/').at(-1)}）` : ''
  return { type: 'text', size: 'muted', content: `历史素材 · ${mediaTypes[media.kind]} ${caption}${poster}` }
}

function answerItems(answer: QuestionAnswer, question?: QuestionItem): TextItem[] {
  const chosen = answer.selected.map(value => question?.options?.find(option => option.id === value)?.label ?? value)
  const label = question ? '回答' : `回答 · [${answer.id}]`
  const summary = chosen.length ? `${label} · ${chosen.join('；')}` : answer.custom ? label : `${label} · 未作答`
  const items: TextItem[] = [{ type: 'text', size: 'body', content: summary }]
  // A stored free-text answer can already reach GenUI's string limit.
  if (answer.custom) items.push({ type: 'text', size: 'body', content: answer.custom })
  return items
}

/** Render stored questions with Core's read-only GenUI renderer. Old paths are labels, never media URLs. */
export function legacyQuestionCards(questions: readonly QuestionItem[] = [], answers: readonly QuestionAnswer[] = []) {
  const items: TextItem[] = []
  const ids = new Set<string>()
  for (const question of questions) {
    ids.add(question.id)
    if (question.header) items.push({ type: 'text', size: 'muted', content: question.header })
    items.push({ type: 'text', size: 'h3', content: question.question })
    if (question.detail) items.push({ type: 'text', size: 'body', content: question.detail })
    for (const media of question.media ?? []) items.push(mediaItem(media))
    for (const option of question.options ?? []) {
      const content = option.description ? `${option.label} · ${option.description}` : option.label
      items.push({ type: 'text', size: 'body', content })
      if (option.preview) items.push(mediaItem(option.preview))
    }
    const responses = answers.filter(answer => answer.id === question.id)
    if (responses.length === 0) items.push({ type: 'text', size: 'body', content: '未作答' })
    for (const answer of responses) items.push(...answerItems(answer, question))
  }
  for (const answer of answers) {
    if (!ids.has(answer.id)) items.push(...answerItems(answer))
  }
  const cards = []
  for (let start = 0; start < items.length; start += maxGenuiNodes) {
    cards.push({ title: start === 0 ? '历史问答' : '历史问答（续）', items: items.slice(start, start + maxGenuiNodes) })
  }
  return cards
}
