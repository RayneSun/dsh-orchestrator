import type { ComponentType } from 'react'

type Entry = {
  module: string
  locale?: string
  children?: unknown
  options: { id?: string; key?: string; priority?: number }
  component: ComponentType<any>
  inject?: (...args: any[]) => any
}

// 相关槽位成组接管或释放，避免来源行消失但过程行未接管。
export function shadowNative(slots: any, name: string, owner: string, cell: { id?: string; keys?: string[] },
  wrap: (entry: Entry) => ComponentType<any> | undefined) {
  return slots.inject(name, () => {
    let releases: (() => void)[] = []
    let native: Entry[] = []
    function release() {
      for (const dispose of releases.splice(0)) dispose()
    }
    function sync() {
      const entries: Entry[] = slots.entries(name).filter((e: Entry) =>
        e.options.id === cell.id && e.module !== '@cmjt/dsh-orchestrator')
      const next: Entry[] = []
      for (const key of cell.keys ?? [undefined]) {
        const matches = entries.filter(e => e.options.key === key)
        if (matches.length !== 1 || matches[0].module !== owner || matches[0].options.priority) {
          next.length = 0
          break
        }
        next.push(matches[0])
      }
      if (next.length === native.length && next.every((entry, i) => entry === native[i])) return
      native = next
      release()
      const components = next.map(wrap)
      if (components.some(component => !component)) return
      releases = next.map((entry, i) => {
        const component = components[i]!
        if (!entry.children && !cell.id) return slots.register({
          name, ...entry.options, locale: entry.locale, inject: entry.inject, priority: -1,
        }, component)
        // RC3 列表会渲染所有同 ID 项，子槽位也只能声明一次。这两类原位替换组件。
        const original = entry.component
        entry.component = component
        return () => { if (entry.component === component) entry.component = original }
      })
    }
    sync()
    const off = slots.subscribe(name, sync)
    return () => { off(); release() }
  })
}
