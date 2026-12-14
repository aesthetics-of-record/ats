import type { ApprovalRecord } from './approvals.ts'
import type { ChatActivity, ChatMessage, ChatTool } from './desktop.ts'

export type ActivityBlock =
  | { id: string; type: 'text'; text: string }
  | {
      id: string
      type: 'work'
      tools: ChatTool[]
      approvals: ApprovalRecord[]
      events: ChatActivity[]
      legacy: boolean
    }

// Old history stored one concatenated answer and cannot recover the original chunk order.
export function activityBlocks(message: ChatMessage): ActivityBlock[] {
  const legacy = message.activity === undefined
  const events: ChatActivity[] = message.activity ?? [
    ...(message.approvals ?? [])
      .filter((approval) => !message.tools?.some((tool) => tool.id === approval.toolCallId))
      .map((item) => ({ type: 'approval' as const, id: item.id })),
    ...(message.tools ?? []).flatMap((tool) => [
      ...(message.approvals ?? [])
        .filter((approval) => approval.toolCallId === tool.id)
        .map((item) => ({ type: 'approval' as const, id: item.id })),
      { type: 'tool' as const, id: tool.id },
    ]),
    { type: 'text', text: message.text },
  ]
  const blocks: ActivityBlock[] = []
  const seen = new Set<string>()
  for (const event of events) {
    if (event.type === 'text') {
      if (!event.text) continue
      const last = blocks.at(-1)
      if (last?.type === 'text') last.text += event.text
      else blocks.push({ ...event, id: `text:${blocks.length}` })
      continue
    }
    const key = `${event.type}:${event.id}`
    if (seen.has(key)) continue
    seen.add(key)
    const tool =
      event.type === 'tool' ? message.tools?.find((item) => item.id === event.id) : undefined
    const approval =
      event.type === 'approval'
        ? message.approvals?.find((item) => item.id === event.id)
        : undefined
    if (!tool && !approval) continue
    let block = blocks.at(-1)
    if (block?.type !== 'work') {
      block = {
        id: `work:${blocks.length}`,
        type: 'work',
        tools: [],
        approvals: [],
        events: [],
        legacy,
      }
      blocks.push(block)
    }
    if (tool) block.tools.push(tool)
    if (approval) block.approvals.push(approval)
    block.events.push(event)
  }
  return blocks
}

export interface ToolGroup {
  id: string
  title: string
  attempts: ChatTool[]
}
export function groupToolAttempts(tools: ChatTool[]): ToolGroup[] {
  const groups = new Map<string, ToolGroup>()
  for (const tool of tools) {
    const input = tool.input as { command?: unknown; cwd?: unknown } | undefined
    // Only merge identical commands in the same working directory. Generic labels are not identities.
    const key =
      input && typeof input === 'object' && typeof input.command === 'string'
        ? JSON.stringify(input)
        : !input && tool.title.startsWith('ats ')
          ? `legacy:${tool.title}`
          : tool.id
    const group = groups.get(key)
    if (group) group.attempts.push(tool)
    else groups.set(key, { id: tool.id, title: tool.title, attempts: [tool] })
  }
  return [...groups.values()]
}
