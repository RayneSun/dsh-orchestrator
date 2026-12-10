// 测试桩：前端 ModuleLoader 运行时提供的 external 包，单测不触碰真实实现。
export class SettingsFormModel {
  shell() { return { available: true, writable: true } }
  field() { return undefined }
  bind() { return { subscribe: () => () => undefined } }
  dispose() {}
}
export const SettingsForm = () => null
export const SettingsValueField = () => null
export const Switch = () => null
