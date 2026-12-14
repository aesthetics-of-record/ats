import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isAgentId } from '../shared/agents.ts'
import { type ApprovalMode, isApprovalMode, isApprovalRecord } from '../shared/approvals.ts'
import type { ChatMessage, ChatRoom } from '../shared/desktop.ts'

function isMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== 'object') return false
  const m = value as ChatMessage
  return (
    typeof m.id === 'string' &&
    ['user', 'assistant'].includes(m.role) &&
    typeof m.text === 'string' &&
    typeof m.createdAt === 'string' &&
    ['streaming', 'complete', 'cancelled', 'error'].includes(m.status) &&
    (m.error === undefined || typeof m.error === 'string') &&
    (m.context === undefined ||
      (Array.isArray(m.context) && m.context.every((label) => typeof label === 'string'))) &&
    (m.activity === undefined ||
      (Array.isArray(m.activity) &&
        m.activity.every(
          (event) =>
            event &&
            (event.type === 'text'
              ? typeof event.text === 'string'
              : (event.type === 'tool' || event.type === 'approval') &&
                typeof event.id === 'string'),
        ))) &&
    (m.approvals === undefined ||
      (Array.isArray(m.approvals) && m.approvals.every(isApprovalRecord))) &&
    (m.tools === undefined ||
      (Array.isArray(m.tools) &&
        m.tools.every(
          (t) =>
            t &&
            typeof t.id === 'string' &&
            typeof t.title === 'string' &&
            typeof t.status === 'string',
        )))
  )
}

type StoredRoom = Omit<ChatRoom, 'agentId'> & { agentId?: string }
function isRoom(value: unknown): value is StoredRoom {
  if (!value || typeof value !== 'object') return false
  const r = value as StoredRoom
  return (
    typeof r.id === 'string' &&
    (r.agentId === undefined || (typeof r.agentId === 'string' && r.agentId.length < 100)) &&
    typeof r.title === 'string' &&
    typeof r.updatedAt === 'string' &&
    (r.sessionId === undefined || typeof r.sessionId === 'string') &&
    (r.model === undefined || typeof r.model === 'string') &&
    (r.account === undefined || typeof r.account === 'string') &&
    Array.isArray(r.messages) &&
    r.messages.every(isMessage)
  )
}

export class ChatStore {
  private tail: Promise<void> = Promise.resolve()
  private readonly directory: string
  constructor(directory: string) {
    this.directory = directory
  }

  async load(): Promise<ChatRoom[]> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    let content: string
    try {
      content = await readFile(join(this.directory, 'chats.json'), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    try {
      const data = JSON.parse(content)
      if (data.version !== 1 || !Array.isArray(data.rooms) || !data.rooms.every(isRoom))
        throw new Error('Invalid history')
      const stored = data.rooms as StoredRoom[]
      const unsupported = stored.filter(
        (room) => room.agentId !== undefined && !isAgentId(room.agentId),
      )
      if (unsupported.length) {
        await writeFile(
          join(this.directory, `chats.unsupported-${randomUUID()}.json`),
          JSON.stringify({ version: 1, rooms: unsupported }),
          { mode: 0o600, flag: 'wx' },
        )
      }
      const rooms = stored
        .filter(
          (room) => room.messages.length && (room.agentId === undefined || isAgentId(room.agentId)),
        )
        .map(
          (room): ChatRoom => ({
            ...room,
            modelOptions: undefined,
            agentId: isAgentId(room.agentId) ? room.agentId : 'codex',
            messages: room.messages.map((message) => ({
              ...message,
              status: message.status === 'streaming' ? 'cancelled' : message.status,
              approvals: message.approvals?.map((approval) =>
                approval.status === 'pending'
                  ? { ...approval, status: 'cancelled', decidedAt: new Date().toISOString() }
                  : approval,
              ),
            })),
          }),
        )
      if (unsupported.length || stored.some((room) => !room.messages.length)) await this.save(rooms)
      return rooms
    } catch {
      const backup = `chats.damaged-${Date.now()}.json`
      await rename(join(this.directory, 'chats.json'), join(this.directory, backup))
      throw new Error(`대화 기록을 읽지 못했습니다. 원본은 ${backup}에 보관했습니다.`)
    }
  }

  save(rooms: ChatRoom[]) {
    const content = JSON.stringify({
      version: 1,
      rooms: rooms
        .filter((room) => room.messages.length)
        .map(({ modelOptions: _options, ...room }) => room),
    })
    const operation = this.tail
      .catch(() => {})
      .then(async () => {
        const path = join(this.directory, 'chats.json')
        await writeFile(`${path}.tmp`, content, { mode: 0o600 })
        await rename(`${path}.tmp`, path)
      })
    this.tail = operation
    return operation
  }

  flush() {
    return this.tail
  }

  async loadApprovalMode(): Promise<ApprovalMode> {
    try {
      const data = JSON.parse(await readFile(join(this.directory, 'preferences.json'), 'utf8'))
      return isApprovalMode(data.approvalMode) ? data.approvalMode : 'manual'
    } catch {
      return 'manual'
    }
  }

  saveApprovalMode(approvalMode: ApprovalMode) {
    const operation = this.tail
      .catch(() => {})
      .then(async () => {
        await mkdir(this.directory, { recursive: true, mode: 0o700 })
        const path = join(this.directory, 'preferences.json')
        await writeFile(`${path}.tmp`, JSON.stringify({ approvalMode }), { mode: 0o600 })
        await rename(`${path}.tmp`, path)
      })
    this.tail = operation
    return operation
  }
}
