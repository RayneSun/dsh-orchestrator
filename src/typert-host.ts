import { TYPERT_REMOTE } from './remote.ts'

const signatures = {
  leadBinding: 'leadBinding(request: LeadBindingRequest): Promise<LeadBindingResult>',
  openLead: 'openLead(request: OpenLeadRequest): Promise<OpenLeadResult>',
  snapshot: 'snapshot(request: SnapshotRequest): Promise<Snapshot>',
  archiveConversation: 'archiveConversation(request: ArchiveConversationRequest): Promise<ArchiveConversationResult>',
  setScheduleStatus: 'setScheduleStatus(request: SetScheduleStatusRequest): Promise<SetScheduleStatusResult>',
  checkWorkerTools: 'checkWorkerTools(request: CheckWorkerToolsRequest): Promise<CheckWorkerToolsResult>',
  capabilityCatalog: 'capabilityCatalog(request: CapabilityCatalogRequest): Promise<CapabilityCatalog>',
}

/** The loader validates the Host face and the shared strict RPC descriptors. */
export const TYPERT = {
  package: TYPERT_REMOTE.package,
  face: 'host' as const,
  schemas: [],
  model: {
    services: [{
      key: 'orchestrator',
      exportName: 'OrchestratorService',
      tags: [],
      members: Object.entries(signatures).map(([name, signature]) => ({
        kind: 'method' as const,
        name,
        signature,
        tags: [],
      })),
      types: [],
    }],
    events: [],
    objects: [],
  },
  invocations: TYPERT_REMOTE.descriptors,
}

export default TYPERT
