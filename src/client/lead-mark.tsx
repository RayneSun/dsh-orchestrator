import React from 'react'
import { NAVI_NAME } from '../identity.ts'

export function LeadMark() {
  return <span className="dsho-mark" aria-hidden />
}

export function LeadAvatar() {
  return <span className="dsho-avatar" role="img" aria-label={NAVI_NAME}><LeadMark /></span>
}
