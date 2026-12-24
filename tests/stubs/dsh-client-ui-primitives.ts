// 测试桩：前端 ModuleLoader 运行时提供的 external 包，单测不触碰真实实现。
import { createElement } from 'react'

export class SettingsFormModel {
  shell() { return { available: true, writable: true } }
  field() { return undefined }
  bind() { return { subscribe: () => () => undefined } }
  dispose() {}
}
export const SettingsForm = () => null
export const SettingsValueField = () => null
export const Switch = () => null
export const FileTypeIcon = ({ path, size }: { path: string; size: number }) =>
  createElement('svg', { 'data-file-type-path': path, width: size, height: size })
export const IconDownloadOutlineRegular = () => null
export const fileExtension = (path: string) => /\.([^./\\]*)$/.exec(path)?.[1] ?? ''
