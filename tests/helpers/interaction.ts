import { defineTool } from '@deepseek-ai/dsh-tools'
import { vi } from 'vitest'
import type { InteractionCore } from '../../src/interaction.ts'

export function interactionFixture() {
  const tool = (name: string) => defineTool({
    name, description: name, parameters: {},
    output: { schema: { type: 'json' }, render: () => [{ type: 'text', text: name }] },
    execute: async () => ({}),
  })
  const requests: ReturnType<InteractionCore['read']>['requests'] = []
  const core: InteractionCore = {
    version: '0.1.5', createRequestUserInput: vi.fn(() => tool('request_user_input')),
    createUi: tool('create_ui'),
    genui: { name: 'genui', description: '生成 UI', content: '介绍', source: 'runtime', invocation: { modelInvocable: true, userInvocable: true } },
    genuiContext: { name: 'interaction:genui', text: '# 生成式 UI\n\n先加载 genui，再调用 create_ui。' },
    read: vi.fn(() => ({ requests })),
    subscribe: vi.fn(() => () => {}),
    bind: vi.fn(() => ({ push: async () => ({ status: 'accepted' as const, eventId: 'status:1' }) })),
    registerStatus: vi.fn(() => () => {}),
    revokeExecution: vi.fn(() => true),
    resolveDisplay: vi.fn(() => null),
    grantDisplay: vi.fn(() => true),
  }
  return { core, requests }
}
