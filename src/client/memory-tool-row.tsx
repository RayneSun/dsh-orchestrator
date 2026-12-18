import React from 'react'
import { DisclosureRow, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { memoryReadTitle, memoryReadToolName } from '../memory/names.ts'

const slot = 'tool.call.toolview'

interface MemoryToolRowProps {
  phase: string
  block: {
    content?: ReadonlyArray<{ type: string; text?: string }>
    isError?: boolean
    error?: { code?: string }
  }
  useDisclosure(): { expanded: boolean; toggle(): void }
  inspect?: () => void
}

function MemoryToolRow({ phase, block, useDisclosure, inspect }: MemoryToolRowProps) {
  const { expanded, toggle } = useDisclosure()
  const done = phase === 'result'
  const text = done ? block.content?.filter(part => part.type === 'text').map(part => part.text).join('\n') : ''
  return <DisclosureRow title={memoryReadTitle} icon={<IconSearchOutlineRegular size={14} />}
    open={expanded} expandable={!!text} onToggle={toggle} running={!done} expandOnRowClick
    collapsedContent={done && block.isError ? block.error?.code === 'interrupted' ? '已停止' : '读取失败' : undefined}
    headerAccessory={expanded && inspect ? <button type="button" onClick={inspect}>查看调用</button> : undefined}>
    {expanded && text ? <pre className="dsho-memory-result">{text}</pre> : null}
  </DisclosureRow>
}

export function registerMemoryToolRow(ctx: any): void {
  ctx.effect(() => ctx.slots.inject(slot, () =>
    ctx.slots.register({ name: slot, key: memoryReadToolName }, MemoryToolRow)))
}
