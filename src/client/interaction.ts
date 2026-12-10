import type { ComponentType, ReactNode } from 'react'

interface RequestState {
  status: string
}

/** Client service supplied by the Interaction Core plugin in this profile. */
export interface BoardInteractionClient {
  RequestView: ComponentType<{
    sessionId: string
    requestId: string
    showReceipt?: boolean
    onRequestChange?: (request: RequestState | null) => void
  }>
  CardDialog: ComponentType<{ title: string; children: ReactNode; open?: boolean; onClose: () => void }>
  DisplayView: ComponentType<{ sessionId: string; uiRef: `ui_${string}` }>
  LegacyCardView: ComponentType<{ spec: unknown }>
}
