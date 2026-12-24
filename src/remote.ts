import { z } from 'zod'
import type { Snapshot } from './types.ts'
import { snapshotResultSchema } from './types.ts'
import { capabilityModuleSchema, capabilityToolName, moduleRoles } from './workers/modules.ts'
export { snapshotResultSchema } from './types.ts'

const leadBindingRequestSchema = z.strictObject({})
const leadBindingResultSchema = z.strictObject({ sessionId: z.string().min(1).nullable() })
export type LeadBindingRequest = z.input<typeof leadBindingRequestSchema>

// 接受旧 Web 客户端携带的 workspaceId，绑定由 Host 独立决定。
const openLeadRequestSchema = z.strictObject({ workspaceId: z.string().min(1).optional() })
const openLeadResultSchema = z.strictObject({ sessionId: z.string().min(1) })
export type OpenLeadRequest = z.input<typeof openLeadRequestSchema>

export const snapshotRequestSchema = z.object({
  parentSessionId: z.string().min(1),
}).strict()

const archiveConversationRequestSchema = z.strictObject({
  parentSessionId: z.string().min(1),
  conversationId: z.string().min(1),
  revision: z.number().int().nonnegative(),
})
export type ArchiveConversationRequest = z.input<typeof archiveConversationRequestSchema>
const mutationResultSchema = z.strictObject({ ok: z.literal(true) })

export const setScheduleStatusRequestSchema = z.object({
  scheduleId: z.string().min(1),
  status: z.enum(['pending', 'done']),
}).strict()

export const checkWorkerToolsRequestSchema = z.object({
  tools: z.array(z.string().regex(capabilityToolName)),
  target: z.enum(moduleRoles).default('worker'),
}).strict()

const checkWorkerToolsResultSchema = z.object({ missing: z.array(z.string()) }).strict()
export const capabilityCatalogRequestSchema = z.strictObject({})
const capabilityCatalogSchema = z.strictObject({
  tools: z.array(z.string()),
  skills: z.array(z.string()),
  modules: z.array(capabilityModuleSchema),
})

export type SnapshotRequest = z.input<typeof snapshotRequestSchema>
export type SetScheduleStatusRequest = z.input<typeof setScheduleStatusRequestSchema>
export type CheckWorkerToolsRequest = z.input<typeof checkWorkerToolsRequestSchema>
export type CheckWorkerToolsResult = z.infer<typeof checkWorkerToolsResultSchema>
export type CapabilityCatalogRequest = z.input<typeof capabilityCatalogRequestSchema>
export type CapabilityCatalog = z.output<typeof capabilityCatalogSchema>

export interface OrchestratorClient {
  leadBinding(request: LeadBindingRequest): Promise<z.infer<typeof leadBindingResultSchema>>
  openLead(request: OpenLeadRequest): Promise<z.infer<typeof openLeadResultSchema>>
  snapshot(request: SnapshotRequest): Promise<Snapshot>
  archiveConversation(request: ArchiveConversationRequest): Promise<z.infer<typeof mutationResultSchema>>
  setScheduleStatus(request: SetScheduleStatusRequest): Promise<z.infer<typeof mutationResultSchema>>
  checkWorkerTools(request: CheckWorkerToolsRequest): Promise<CheckWorkerToolsResult>
  capabilityCatalog(request: CapabilityCatalogRequest): Promise<CapabilityCatalog>
}

const PACKAGE = '@cmjt/dsh-orchestrator'

/** 手写 typert descriptor 的公共骨架：方法之间只有 id/method 名与请求/结果 schema 不同。
 * id 必须保持完整字符串字面量（verify-packaging 在产物里检索它做 strict descriptor 校验）。 */
function buildDescriptor<Method extends string>(id: string, method: Method, requestType: string, requestSchema: z.ZodType, resultSchema: z.ZodType) {
  return {
    id,
    service: 'orchestrator',
    namespace: 'orchestrator',
    method,
    invocation: { kind: 'direct' as const },
    parameters: [{
      name: 'request',
      wire: 'request',
      source: 'json' as const,
      codec: {
        mode: 'strict' as const,
        typeSymbol: `${PACKAGE}/client#${requestType}`,
        create: () => requestSchema,
      },
    }],
    result: {
      mode: 'strict' as const,
      typeSymbol: `${PACKAGE}#orchestrator/${method}:result`,
      create: () => resultSchema,
    },
  }
}

export const TYPERT_REMOTE = {
  package: PACKAGE,
  descriptors: [
    buildDescriptor('@cmjt/dsh-orchestrator#orchestrator/leadBinding', 'leadBinding', 'LeadBindingRequest', leadBindingRequestSchema, leadBindingResultSchema),
    buildDescriptor('@cmjt/dsh-orchestrator#orchestrator/openLead', 'openLead', 'OpenLeadRequest', openLeadRequestSchema, openLeadResultSchema),
    buildDescriptor('@cmjt/dsh-orchestrator#orchestrator/snapshot', 'snapshot', 'SnapshotRequest', snapshotRequestSchema, snapshotResultSchema),
    buildDescriptor('@cmjt/dsh-orchestrator#orchestrator/archiveConversation', 'archiveConversation', 'ArchiveConversationRequest', archiveConversationRequestSchema, mutationResultSchema),
    buildDescriptor('@cmjt/dsh-orchestrator#orchestrator/setScheduleStatus', 'setScheduleStatus', 'SetScheduleStatusRequest', setScheduleStatusRequestSchema, mutationResultSchema),
    buildDescriptor('@cmjt/dsh-orchestrator#orchestrator/checkWorkerTools', 'checkWorkerTools', 'CheckWorkerToolsRequest', checkWorkerToolsRequestSchema, checkWorkerToolsResultSchema),
    buildDescriptor('@cmjt/dsh-orchestrator#orchestrator/capabilityCatalog', 'capabilityCatalog', 'CapabilityCatalogRequest', capabilityCatalogRequestSchema, capabilityCatalogSchema),
  ],
}

export default TYPERT_REMOTE
