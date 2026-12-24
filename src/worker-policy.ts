/** 工具门控与模块配置共用前缀，匹配名称本身和下划线分隔的子项。 */
export const workerForbiddenPatterns = ['workflow', 'ralph', 'orchestrator', 'render_ui', 'validate_dsh_ui']
export const workerQuestionPatterns = ['ask_user', 'ask-user']

/** 同时识别模型看到的 write 和内部的 tool:write 名称。 */
function canonicalToolName(name: string): string {
  return name.replace(/^tool:/, '')
}

function matchesAny(name: string, patterns: readonly string[]): boolean {
  const canonical = canonicalToolName(name)
  return patterns.some(pattern => canonical === pattern || canonical.startsWith(`${pattern}_`))
}

/** 仅检查编排和旧交互入口，预设和模块的工具白名单另行校验。 */
export function isWorkerToolForbidden(toolName: string): string | undefined {
  if (matchesAny(toolName, workerQuestionPatterns)) {
    return '请使用 Core 的 request_user_input 提问'
  }
  if (matchesAny(toolName, workerForbiddenPatterns)) {
    return `执行 Worker 禁止使用编排/派生工具 ${canonicalToolName(toolName)}`
  }
  return undefined
}
