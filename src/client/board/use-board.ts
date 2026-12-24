import { useEffect, useRef, useState } from 'react'
import { subscribeBoardSnapshot } from '../task-attention.ts'
import { indexSnapshot } from './projection.ts'

export type Feed = {
  sessionId: string
  orchestrator: Parameters<typeof subscribeBoardSnapshot>[0]
  remoteEvents: Parameters<typeof subscribeBoardSnapshot>[1]
}

export function useBoard({ sessionId, orchestrator, remoteEvents }: Feed) {
  const [data, setData] = useState<ReturnType<typeof indexSnapshot>>()
  const [error, setError] = useState<string>()
  const refresh = useRef<() => Promise<void>>(undefined)
  useEffect(() => {
    setData(undefined)
    setError(undefined)
    const feed = subscribeBoardSnapshot(orchestrator, remoteEvents, sessionId, result => {
      if (result.ok === true) {
        setData(indexSnapshot(result.value, sessionId))
        setError(undefined)
      } else setError(result.error?.message ?? '读取任务看板失败')
    })
    refresh.current = feed.refresh
    return () => { refresh.current = undefined; feed.dispose() }
  }, [sessionId, orchestrator, remoteEvents])
  return { data: data?.lead === sessionId ? data : undefined, error, refresh }
}
