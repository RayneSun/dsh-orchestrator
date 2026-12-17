import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { WorkerExecutions } from '../../src/workers/execution.ts'
import { interactionFixture } from './interaction.ts'

export function workerExecutionFixture(service: any, childSessionId = 'worker') {
  const { core, requests } = interactionFixture()
  const tracker = new WorkerExecutions(rootCallId => core.revokeExecution({ sessionId: childSessionId, rootCallId }))
  service.workerExecutions = new Map([[childSessionId, tracker]])
  service.hostCtx ??= {}
  const lookup = service.hostCtx.get?.bind(service.hostCtx)
  service.hostCtx.get = (name: string) => name === 'dshMasterInteraction' ? core : lookup?.(name)
  let reportCount = 0
  let turn = 0
  const event = (type: string, data: object = {}) =>
    service.onWorkerSessionEvent(childSessionId, { type, data: { turn, ...data } })
  function start(message: UserMessage, taskId?: string) {
    if (turn) event('turn/end')
    turn++
    event('turn/start')
    if (taskId) tracker.enqueue(message.id, taskId)
    tracker.claim(message, turn, new Date().toISOString())
    event('user/message', message)
    return tracker.active()!
  }
  const dispatch = (taskId: string) => start(createUserMessage({
    source: { kind: 'orchestrator', form: 'notice', summary: '任务' },
    content: [{ type: 'text', text: '执行任务' }],
  }), taskId)
  const schedule = (message: object) => start(createUserMessage(message as Parameters<typeof createUserMessage>[0]))
  const report = (status: string, args: unknown, signal?: AbortSignal) =>
    service.reportFromWorker(status, args, childSessionId, tracker.active(), { callId: `report-${++reportCount}`, signal: signal ?? new AbortController().signal })
  const end = async (reason?: unknown) => {
    event('turn/end', { reason })
    await service.chain
    turn = Math.max(turn, 1)
  }
  const call = (method: string, ...args: any[]) => {
    switch (method) {
      case 'reportFromWorker': return report(args[0], args[1], args[3])
      case 'todoFromWorker': return service.todoFromWorker(args[0], childSessionId, tracker.active())
      case 'onWorkerSessionEvent': return event(args[1].type, args[1].data)
      case 'bindScheduleCreateResult': return service.bindScheduleCreateResult(childSessionId, args[0].exec, args[0].result)
      default: return service[method](...args)
    }
  }
  const projectQuestions = () => service.syncWorkerQuestions(childSessionId, tracker)
  const question = (requestId: string, title: string, options: { status?: string, rootCallId?: string, sessionId?: string } = {}) => {
    const rootCallId = options.rootCallId ?? requestId
    if (options.rootCallId === undefined) tracker.rootCall(turn, rootCallId)
    const next = { requestId, status: options.status ?? 'pending', sessionId: options.sessionId ?? childSessionId,
      rootCallId, callId: rootCallId, card: { title } }
    const index = requests.findIndex(request => request.requestId === requestId)
    requests.splice(index < 0 ? requests.length : index, index < 0 ? 0 : 1, next)
    return projectQuestions()
  }
  return { call, dispatch, schedule, tracker, end, event, question, projectQuestions, core }
}
