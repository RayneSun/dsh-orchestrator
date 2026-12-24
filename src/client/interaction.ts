import type { ComponentType, ReactNode } from 'react'
import type { InteractionClient, RequestView } from '@cmjt/dsh-interaction-core/client'
import type { Question } from './board/projection.ts'

// 只包装本窗口弹框的提交；订阅回放和其他窗口的答复不能触发导航。
export function questionClient(client: InteractionClient, question: Question, begin: () => () => void): InteractionClient {
  return {
    ...client,
    async submit(sessionId, requestId, ...args) {
      const accepted = begin()
      const result = await client.submit(sessionId, requestId, ...args)
      if (result.status === 'answered' && sessionId === question.sessionId && requestId === question.requestId) accepted()
      return result
    },
  }
}

/** Client service supplied by the Interaction Core plugin in this profile. */
export interface BoardInteractionClient {
  client: InteractionClient
  RequestView: typeof RequestView
  CardDialog: ComponentType<{ title: string; children: ReactNode; open?: boolean; onClose: () => void }>
  DisplayView: ComponentType<{ sessionId: string; uiRef: `ui_${string}` }>
  LegacyCardView: ComponentType<{ spec: unknown }>
}
