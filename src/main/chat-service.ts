import { randomUUID } from 'node:crypto'
import { RequestError, type SessionNotification } from '@agentclientprotocol/sdk'
import { AGENTS, type AgentId } from '../shared/agents.ts'
import type { ChatCommand, ChatMessage, ChatRoom, ChatState } from '../shared/desktop.ts'
import { type SessionDetails, sessionDetails } from '../shared/models.ts'
import type { AgentCallbacks, ChatAgent } from './acp.ts'
import { ApprovalManager } from './approvals.ts'
import type { ChatStore } from './chat-store.ts'

/** Returns reference text to send ahead of a chat message, with labels shown to the user. */
export type ContextAttacher = (
  message: string,
) =>
  | { text: string; labels: string[] }
  | undefined
  | Promise<{ text: string; labels: string[] } | undefined>

export class ChatService {
  private state: ChatState = {
    approvalMode: 'manual',
    revision: 0,
    agentId: 'codex',
    connection: 'starting',
    rooms: [],
    cancelling: false,
  }
  private agent?: ChatAgent
  private connecting?: Promise<void>
  private authController?: AbortController
  private loaded = new Set<string>()
  private active?: { room: ChatRoom; message: ChatMessage; sessionId?: string }
  private timer?: ReturnType<typeof setTimeout>
  private disposed = false
  private disposing?: Promise<void>
  private readonly store: ChatStore
  private readonly makeAgent: (
    callbacks: AgentCallbacks,
    id: AgentId,
  ) => ChatAgent | Promise<ChatAgent>
  private readonly approvals: ApprovalManager
  private approvalUpdate = Promise.resolve()
  private readonly changed: (state: ChatState) => void

  private readonly attach?: ContextAttacher

  constructor(
    store: ChatStore,
    makeAgent: (callbacks: AgentCallbacks, id: AgentId) => ChatAgent | Promise<ChatAgent>,
    changed: (state: ChatState) => void,
    attach?: ContextAttacher,
  ) {
    this.attach = attach
    this.store = store
    this.makeAgent = makeAgent
    this.changed = changed
    this.approvals = new ApprovalManager(() => {
      this.publish()
      void this.persist()
    })
  }

  snapshot() {
    return structuredClone(this.state)
  }

  async initialize() {
    try {
      this.state.approvalMode = await this.store.loadApprovalMode()
      this.approvals.setMode(this.state.approvalMode)
      this.state.rooms = await this.store.load()
    } catch (error) {
      this.state.error = String((error as Error).message)
    }
    if (this.disposed) return
    if (!this.state.rooms.length) this.newRoom()
    await this.persist()
    this.publish()
    await this.connect()
  }

  private publish() {
    if (this.disposed) return
    this.state.revision++
    this.changed(this.snapshot())
  }

  private async persist() {
    try {
      await this.store.save(this.state.rooms)
    } catch {
      this.state.error = '대화를 저장하지 못했습니다. 디스크 공간과 폴더 권한을 확인해 주세요.'
      this.publish()
    }
  }

  private connect() {
    if (this.disposed) return Promise.resolve()
    if (this.connecting) return this.connecting
    this.connecting = this.connectOnce().finally(() => {
      this.connecting = undefined
    })
    return this.connecting
  }

  private async connectOnce() {
    this.approvals.cancelAll()
    this.agent?.dispose()
    this.loaded.clear()
    this.state.preparedRoomId = undefined
    this.state.connection = 'starting'
    this.publish()
    let agent: ChatAgent | undefined
    try {
      agent = await this.makeAgent(
        {
          update: (notification) => this.update(notification),
          permission: (request, signal) => {
            const active = this.active
            if (
              this.disposed ||
              this.state.cancelling ||
              !active ||
              active.sessionId !== request.sessionId ||
              this.agent !== agent
            )
              return Promise.resolve({ outcome: { outcome: 'cancelled' } })
            return this.approvals.request(request, signal, active.message)
          },
          disconnected: (message) => {
            if (this.agent !== agent || this.disposed) return
            this.approvals.cancelAll()
            this.state.connection = 'error'
            this.state.error = message
            this.publish()
          },
        },
        this.state.agentId,
      )
      if (this.disposed) {
        agent.dispose()
        return
      }
      this.agent = agent
      await agent.initialize()
      await this.readStatus()
    } catch (error) {
      agent?.dispose()
      this.state.connection = 'error'
      this.state.error = errorMessage(error)
      this.publish()
    }
  }

  private async readStatus() {
    const auth = await this.agent?.authStatus()
    this.state.connection =
      auth && ['chat-gpt', 'authenticated'].includes(auth.type) ? 'ready' : 'signed-out'
    this.state.account =
      this.state.connection === 'ready' ? auth?.email || AGENTS[this.state.agentId].name : undefined
    if (this.state.connection === 'ready') this.state.loginNotice = undefined
    this.publish()
    return this.state.connection === 'ready'
  }

  async command(command: ChatCommand) {
    if (this.disposed) throw new Error('앱이 종료되었습니다.')
    if (command.type === 'resolve-approval') {
      this.approvals.respond(command.requestId, command.optionId)
      return
    }
    if (command.type === 'approval-mode') {
      const update = this.approvalUpdate
        .catch(() => {})
        .then(async () => {
          if (this.disposed) return
          await this.store.saveApprovalMode(command.mode)
          if (this.disposed) return
          this.state.approvalMode = command.mode
          this.approvals.setMode(command.mode)
          this.publish()
        })
      this.approvalUpdate = update
      await update
      return
    }
    if (command.type === 'cancel-login') {
      this.authController?.abort()
      return
    }
    if (command.type === 'cancel') {
      await this.cancel()
      return
    }
    // Room management does not touch the running ACP connection or its active session.
    if (command.type === 'select-room') {
      if (!this.state.rooms.some((room) => room.id === command.roomId))
        throw new Error('대화방을 찾을 수 없습니다.')
      this.state.rooms = this.state.rooms.filter((room) => {
        if (room.id === command.roomId || room.messages.length || room.id === this.state.busyRoomId)
          return true
        if (room.sessionId) this.loaded.delete(room.sessionId)
        if (this.state.preparedRoomId === room.id) this.state.preparedRoomId = undefined
        return false
      })
      this.publish()
      return
    }
    if (command.type === 'new-room') {
      this.newRoom()
      this.publish()
      return
    }
    if (command.type === 'delete-room') {
      if (
        command.roomId === this.state.busyRoomId ||
        command.roomId === this.state.configuringRoomId
      )
        throw new Error('작업 중인 대화는 완료하거나 중단한 후 삭제해 주세요.')
      if (this.state.preparedRoomId === command.roomId) this.state.preparedRoomId = undefined
      this.state.rooms = this.state.rooms.filter((room) => room.id !== command.roomId)
      if (!this.state.rooms.length) this.newRoom()
      this.publish()
      await this.persist()
      return
    }
    if (this.state.connection === 'starting') throw new Error('에이전트 연결을 준비하고 있습니다.')
    if (
      this.state.busyRoomId ||
      this.state.configuringRoomId ||
      this.state.connection === 'authenticating'
    )
      throw new Error('진행 중인 작업을 마친 후 다시 시도해 주세요.')
    switch (command.type) {
      case 'prepare-room':
      case 'set-session-config': {
        const room = this.sessionRoom(command.roomId)
        this.state.configuringRoomId = room.id
        this.publish()
        try {
          const sessionId = await this.ensureSession(room)
          if (command.type === 'set-session-config') {
            const option = room.modelOptions?.find((item) => item.id === command.configId)
            if (!option?.options.some((item) => item.value === command.value))
              throw new Error('선택할 수 없는 모델 설정입니다.')
            const agent = this.agent
            if (!agent) throw new Error('에이전트 연결이 종료되었습니다.')
            this.applySession(
              room,
              await agent.setSessionConfig(sessionId, command.configId, command.value),
            )
          }
          if (this.state.rooms.includes(room)) this.state.preparedRoomId = room.id
          else if (room.sessionId) this.loaded.delete(room.sessionId)
          await this.persist()
        } finally {
          this.state.configuringRoomId = undefined
          this.publish()
        }
        return
      }
      case 'select-agent':
        if (this.state.agentId === command.agentId) return
        await this.connecting
        this.state.agentId = command.agentId
        this.state.account = undefined
        this.state.error = undefined
        this.state.loginNotice = undefined
        await this.connect()
        return
      case 'connect':
        this.state.error = undefined
        await this.connect()
        return
      case 'login':
        await this.login()
        return
      case 'logout':
        this.state.connection = 'starting'
        this.publish()
        try {
          await this.agent?.logout()
          this.loaded.clear()
          await this.readStatus()
        } catch (error) {
          this.state.connection = 'error'
          this.state.error = errorMessage(error)
          this.publish()
          throw error
        }
        return
      case 'send':
        await this.send(command.roomId, command.text)
        return
    }
  }

  private async login() {
    if (this.state.connection === 'error') await this.connect()
    if (this.state.connection === 'error' || !this.agent)
      throw new Error('먼저 에이전트를 설치하고 다시 연결해 주세요.')
    if (this.state.connection === 'ready') return
    this.state.connection = 'authenticating'
    this.state.error = undefined
    this.state.loginNotice = undefined
    const controller = new AbortController()
    this.authController = controller
    const timer = setTimeout(
      () => controller.abort(new Error('로그인 시간이 초과되었습니다. 다시 시도해 주세요.')),
      300_000,
    )
    this.publish()
    try {
      await this.agent.login(controller.signal)
      if (!(await this.readStatus())) throw new Error('로그인이 완료되지 않았습니다.')
    } catch (error) {
      this.state.connection = 'signed-out'
      this.state.loginNotice =
        controller.signal.aborted && controller.signal.reason?.name === 'AbortError'
          ? '로그인이 취소되었습니다.'
          : undefined
      this.state.error = controller.signal.aborted
        ? controller.signal.reason instanceof Error &&
          controller.signal.reason.name !== 'AbortError'
          ? controller.signal.reason.message
          : undefined
        : errorMessage(error)
    } finally {
      clearTimeout(timer)
      this.authController = undefined
      // Cancelled OAuth requests must not leave a browser callback listener behind.
      if (controller.signal.aborted && !this.disposed) await this.connect()
      this.publish()
    }
  }

  private newRoom() {
    const empty = this.state.rooms.find(
      (room) => !room.messages.length && room.id !== this.state.busyRoomId,
    )
    const room: ChatRoom = empty ?? {
      id: randomUUID(),
      agentId: this.state.agentId,
      title: '새 대화',
      updatedAt: new Date().toISOString(),
      messages: [],
    }
    if (
      room.agentId !== this.state.agentId ||
      (room.account && room.account !== this.state.account)
    ) {
      if (room.sessionId) this.loaded.delete(room.sessionId)
      room.agentId = this.state.agentId
      room.sessionId = undefined
      room.model = undefined
      room.modelOptions = undefined
      room.account = undefined
      if (this.state.preparedRoomId === room.id) this.state.preparedRoomId = undefined
    }
    room.updatedAt = new Date().toISOString()
    this.state.rooms = [
      room,
      ...this.state.rooms.filter(
        (item) =>
          item.id !== room.id && (item.messages.length || item.id === this.state.busyRoomId),
      ),
    ]
  }

  private sessionRoom(roomId: string) {
    if (this.state.connection !== 'ready' || !this.agent)
      throw new Error('에이전트에 로그인한 후 모델을 선택해 주세요.')
    const room = this.state.rooms.find((item) => item.id === roomId)
    if (!room || (room.agentId ?? 'codex') !== this.state.agentId)
      throw new Error('대화방에 맞는 에이전트를 선택해 주세요.')
    if (room.account && room.account !== this.state.account)
      throw new Error('계정이 변경된 이전 대화입니다. 새 대화를 시작해 주세요.')
    return room
  }

  private applySession(room: ChatRoom, details: SessionDetails) {
    room.sessionId = details.sessionId
    room.model = details.model
    room.modelOptions = details.modelOptions ?? []
  }

  private async ensureSession(room: ChatRoom) {
    if (!this.agent) throw new Error('에이전트에 연결되어 있지 않습니다.')
    if (!room.sessionId) {
      const session = await this.agent.newSession()
      this.applySession(room, session)
      room.account = this.state.account
      this.loaded.add(session.sessionId)
    } else if (!this.loaded.has(room.sessionId)) {
      const session = await this.agent.loadSession(room.sessionId)
      this.applySession(room, session)
      this.loaded.add(session.sessionId)
    }
    if (!room.sessionId) throw new Error('대화 세션을 준비하지 못했습니다.')
    return room.sessionId
  }

  private async send(roomId: string, input: string) {
    if (this.state.connection !== 'ready' || !this.agent)
      throw new Error('에이전트에 로그인한 후 메시지를 보내 주세요.')
    const text = input.trim()
    if (!text || text.length > 100_000) throw new Error('메시지는 1~100,000자로 입력해 주세요.')
    const room = this.state.rooms.find((r) => r.id === roomId)
    if (!room) throw new Error('대화방을 찾을 수 없습니다.')
    if ((room.agentId ?? 'codex') !== this.state.agentId)
      throw new Error('대화방에 맞는 에이전트를 선택해 주세요.')
    if (room.account && room.account !== this.state.account)
      throw new Error('계정이 변경된 이전 대화입니다. 새 대화를 시작해 주세요.')
    const message: ChatMessage = {
      id: randomUUID(),
      role: 'assistant',
      text: '',
      status: 'streaming',
      activity: [],
      createdAt: new Date().toISOString(),
    }
    const active = { room, message, sessionId: undefined as string | undefined }
    this.active = active
    this.state.busyRoomId = roomId
    this.state.cancelling = false
    this.state.error = undefined
    this.publish()
    let cancelTimer: ReturnType<typeof setTimeout> | undefined
    try {
      const sessionId = await this.ensureSession(room)
      active.sessionId = sessionId
      if (this.state.cancelling) return
      if (!room.messages.length) room.title = text.replace(/\s+/g, ' ').slice(0, 45)
      let context: { text: string; labels: string[] } | undefined
      try {
        context = await this.attach?.(text)
      } catch {
        // Missing reference data must not block the user's question.
        context = undefined
      }
      room.messages.push(
        {
          id: randomUUID(),
          role: 'user',
          text,
          status: 'complete',
          createdAt: new Date().toISOString(),
          ...(context?.labels.length ? { context: context.labels } : {}),
        },
        message,
      )
      room.updatedAt = new Date().toISOString()
      this.publish()
      await this.persist()
      // Bound hung turns; normal cancellation goes through ACP session/cancel.
      cancelTimer = setTimeout(() => {
        void this.cancel().catch(() => {})
      }, 15 * 60_000)
      const reason = await this.agent.prompt(sessionId, text, context?.text || undefined)
      message.status = this.state.cancelling || reason === 'cancelled' ? 'cancelled' : 'complete'
      if (!this.state.cancelling && !['end_turn', 'cancelled'].includes(reason)) {
        message.status = 'error'
        message.error = `응답이 종료되었습니다 (${reason}). 새 대화에서 다시 시도해 주세요.`
      }
    } catch (error) {
      message.status = this.state.cancelling ? 'cancelled' : 'error'
      message.error = this.state.cancelling ? undefined : errorMessage(error)
      if (!room.messages.includes(message)) {
        this.state.error = message.error
        throw error
      }
    } finally {
      this.approvals.cancelAll()
      clearTimeout(cancelTimer)
      clearTimeout(this.timer)
      this.timer = undefined
      this.active = undefined
      this.state.busyRoomId = undefined
      this.state.cancelling = false
      const empty = this.state.rooms.find((item) => !item.messages.length)
      this.state.rooms = this.state.rooms.filter((item) => item.messages.length || item === empty)
      this.publish()
      await this.persist()
    }
  }

  private update({ sessionId, update }: SessionNotification) {
    if (update.sessionUpdate === 'config_option_update') {
      const room = this.state.rooms.find((item) => item.sessionId === sessionId)
      if (room) {
        this.applySession(room, sessionDetails(sessionId, update.configOptions))
        this.publish()
        void this.persist()
      }
      return
    }
    const active = this.active
    if (!active || active.sessionId !== sessionId) return
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
      active.message.text += update.content.text
      active.message.activity ??= []
      const activity = active.message.activity
      const last = activity.at(-1)
      if (last?.type === 'text') last.text += update.content.text
      else activity.push({ type: 'text', text: update.content.text })
    } else if (
      update.sessionUpdate === 'tool_call' ||
      update.sessionUpdate === 'tool_call_update'
    ) {
      active.message.tools ??= []
      const tools = active.message.tools
      const tool = tools.find((t) => t.id === update.toolCallId)
      if (tool) {
        if (update.title) tool.title = update.title
        if (update.status) tool.status = update.status
        if (update.kind) tool.kind = update.kind
        if (update.rawInput !== undefined) tool.input = update.rawInput
      } else {
        tools.push({
          id: update.toolCallId,
          title: update.title || '도구 실행',
          status: update.status || 'pending',
          kind: update.kind ?? undefined,
          input: update.rawInput,
        })
        active.message.activity ??= []
        active.message.activity.push({ type: 'tool', id: update.toolCallId })
      }
    } else return
    if (!this.timer)
      this.timer = setTimeout(() => {
        this.timer = undefined
        this.publish()
        void this.persist()
      }, 80)
  }

  private async cancel() {
    const active = this.active
    if (!active || this.state.cancelling) return
    this.state.cancelling = true
    this.approvals.cancelAll()
    this.publish()
    if (active.sessionId) {
      try {
        await this.agent?.cancel(active.sessionId)
      } catch {
        this.disconnectAfterCancel()
        return
      }
      // A wedged agent must not permanently disable the composer.
      const agent = this.agent
      const timer = setTimeout(() => {
        if (this.active === active && this.agent === agent) this.disconnectAfterCancel()
      }, 10_000)
      timer.unref()
    }
  }

  private disconnectAfterCancel() {
    this.approvals.cancelAll()
    this.agent?.dispose()
    this.state.connection = 'error'
    this.state.error = '응답 중단을 위해 에이전트 연결을 종료했습니다. 다시 연결해 주세요.'
    this.publish()
  }

  dispose() {
    this.disposing ??= this.disposeOnce()
    return this.disposing
  }

  private async disposeOnce() {
    this.approvals.cancelAll()
    this.disposed = true
    clearTimeout(this.timer)
    this.authController?.abort()
    if (this.active) this.state.cancelling = true
    this.agent?.dispose()
    if (this.active) this.active.message.status = 'cancelled'
    await this.persist()
    await this.approvalUpdate.catch(() => {})
    await this.store.flush()
  }
}

function errorMessage(error: unknown) {
  let message = error instanceof Error ? error.message : String(error)
  if (
    error instanceof RequestError &&
    error.data &&
    typeof error.data === 'object' &&
    'details' in error.data &&
    typeof error.data.details === 'string'
  )
    message = error.data.details
  if (/auth.required|unauthorized|401|not.authenticated/i.test(message))
    return '에이전트 인증이 만료되었습니다. 로그아웃 후 다시 로그인해 주세요.'
  return message.slice(0, 1500)
}
