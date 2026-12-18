import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { OrchestratorService } from '../src/service.ts'
import { createConversation, createTask, type ArtifactDelivery, type TaskRecord } from '../src/types.ts'
import { inspectWorkerArtifact, resolveWorkerArtifactFiles } from '../src/workers/artifact-delivery.ts'
import { interactionFixture } from './helpers/interaction.ts'

it('制品提交按真实文件去重，并拒绝缺失文件、目录和越界链接', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsho-artifact-paths-'))
  try {
    const workspace = join(root, 'worker')
    await mkdir(workspace)
    const report = join(workspace, 'report.md')
    const outside = join(root, 'outside.md')
    await Promise.all([writeFile(report, 'report'), writeFile(outside, 'outside'), mkdir(join(workspace, 'folder'))])
    await symlink(outside, join(workspace, 'escape.md'))
    await expect(resolveWorkerArtifactFiles(workspace, ['report.md', './report.md', 'report.md']))
      .resolves.toEqual(new Map([[await realpath(report), 'report.md']]))
    await expect(resolveWorkerArtifactFiles(workspace, ['missing.md'])).rejects.toThrow('无法交付制品 missing.md')
    await expect(resolveWorkerArtifactFiles(workspace, ['folder'])).rejects.toThrow('普通文件')
    await expect(resolveWorkerArtifactFiles(workspace, ['escape.md'])).rejects.toThrow('工作区内')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('按当前任务的通知轮次和制品摘要确认新坐标，拒绝旧回执、其他会话及同路径覆盖', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'dsho-artifact-'))
  const outside = await mkdtemp(join(tmpdir(), 'dsho-outside-'))
  try {
    const path = join(workspace, 'slides.pptx')
    await writeFile(path, 'export revision 1')
    await writeFile(join(outside, 'external.pptx'), 'external')
    await symlink(join(outside, 'external.pptx'), join(workspace, 'escape.pptx'))
    await expect(inspectWorkerArtifact(workspace, 'escape.pptx')).rejects.toThrow('工作区内')
    const artifact: ArtifactDelivery = {
      ...await inspectWorkerArtifact(workspace, 'slides.pptx'),
      path: 'slides.pptx', sourceSessionId: 'worker', deliveryId: 'ppt-1', callId: 'export', rootCallId: 'export',
    }
    const task: TaskRecord = {
      ...createTask({ id: 'task-a', parentSessionId: 'lead', conversationId: 'workflow', predecessorTaskId: null, subject: '制品', prompt: '导出' }),
      status: 'completed', artifacts: [artifact.path],
      delivery: { state: 'delivered', deliveredAt: '2026-12-14T08:00:00Z', messageId: 'notice-1' },
      settlement: { executionId: 'execution-1', fingerprint: 'report', conversationRevision: 1, artifacts: [artifact] },
    }
    let current = task
    let conv = {
      ...createConversation({ id: 'workflow', title: '制品', childSessionId: 'worker', parentSessionId: 'lead', workspaceDir: workspace }),
      lastTaskId: task.id,
    }
    const confirmDelivery = vi.fn((_source: string, _id: string, _target: { artifactId: string }) => true)
    const { core } = interactionFixture()
    const service = Object.assign(Object.create(OrchestratorService.prototype), {
      chain: Promise.resolve(), acceptedDeliveries: new Map(),
      tasks: () => ({
        entries: () => [[task.id, current]],
        put: async (_id: string, value: TaskRecord) => { current = value },
      }),
      conversationById: () => conv, taskById: () => current,
      hostCtx: { get: () => ({ ...core, confirmDelivery }) },
    })
    let notice = 'wrong'
    const readEvents = async () => [
      { type: 'turn/start', seq: 1 },
      { type: 'user/message', seq: 2, data: { id: notice, source: { kind: 'orchestrator', form: 'notice' } } },
    ]
    const emit = (seq: number, sessionId = 'lead') => service.confirmWorkerPresentation(
      { id: sessionId, readEvents },
      { type: 'deliverables/presented', seq, data: { turn: 1, callId: `present-${seq}`, files: [{ path }] } },
      1,
    )
    await emit(3)
    expect(confirmDelivery).not.toHaveBeenCalled()
    notice = 'notice-1'
    await emit(4, 'different-session')
    expect(confirmDelivery).not.toHaveBeenCalled()
    await emit(5)
    await emit(7)
    await emit(6)
    expect(confirmDelivery).toHaveBeenCalledTimes(2)
    expect(confirmDelivery).toHaveBeenLastCalledWith('worker', 'ppt-1', {
      presentationSessionId: 'lead', callId: 'present-7', fileIndex: 0, artifactId: expect.any(String),
    })
    expect(confirmDelivery.mock.calls[0][2]).toMatchObject({ artifactId: confirmDelivery.mock.calls[1][2].artifactId })
    expect(current.settlement?.artifacts?.[0].presentation?.seq).toBe(7)
    await writeFile(path, 'overwrite revision 2')
    await emit(8)
    await writeFile(path, 'export revision 1')
    conv = { ...conv, activeTaskId: 'new-generation' }
    await emit(9)
    expect(confirmDelivery).toHaveBeenCalledTimes(2)
  } finally {
    await Promise.all([rm(workspace, { recursive: true, force: true }), rm(outside, { recursive: true, force: true })])
  }
})
