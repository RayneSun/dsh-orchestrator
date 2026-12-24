// 前端 ModuleLoader 在运行时提供的 external 包（dsh.client.external），无 npm 类型。
declare module '@deepseek-ai/dsh-client-ui-primitives'
declare module '@deepseek-ai/dsh-client-store'
// DSH Web 的 ModuleLoader 按插件名注入其客户端入口。
declare module '@cmjt/dsh-interaction-core' {
  export { RequestView } from '@cmjt/dsh-interaction-core/client'
}

declare module '*.css' {
  const css: string
  export default css
}
