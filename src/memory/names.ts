export const memoryContextName = 'orchestrator:memory-context'
export const legacyMemoryContextName = 'hippocampus:memory'
export const memoryReadToolName = 'hippocampus_read'
export const memoryReadTitle = '正在回忆'
export const memorySkillName = 'hippocampus-memory'
export const evolvedSkillProvider = 'orchestrator-hippocampus'
export const memoryWrites = ['write', 'edit'] as const
export const legacyMemoryPackage = '@cmjt/dsh-hippocampus'
export const legacyDaydreamPreset = 'may-orchestrator-daydream'

export const isMemoryWrite = (name: string) => memoryWrites.some(tool => tool === name)
