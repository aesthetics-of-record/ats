import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import { AGENTS, type AgentId } from '../shared/agents.ts'
import type { ModelConfig, SessionDetails } from '../shared/models.ts'
import type { AgentCallbacks, ChatAgent } from './acp.ts'

export type AgentFactory = (callbacks: AgentCallbacks, id: AgentId) => Promise<ChatAgent>
export type AnalyzerStatus = 'idle' | 'connecting' | 'ready' | 'error'

export interface AnalyzerReply {
  text: string
  model?: string
  effort?: string
}

interface Connection {
  id: AgentId
  agent: ChatAgent
  ready: Promise<void>
  alive: boolean
  /** Text chunks of running prompts by session id. */
  collectors: Map<string, (text: string) => void>
}

const CATEGORY_ORDER: Record<ModelConfig['category'], number> = {
  model: 0,
  model_config: 1,
  thought_level: 2,
}
const RUN_TIMEOUT = 4 * 60_000
const IDLE_CLOSE = 15 * 60_000

function configKey(id: AgentId, config: Record<string, string>) {
  return `${id}:${JSON.stringify(Object.entries(config).sort(([a], [b]) => a.localeCompare(b)))}`
}

function selected(options: ModelConfig[] | undefined, category: ModelConfig['category']) {
  const option = options?.find((item) => item.category === category)
  return (
    option?.options.find((item) => item.value === option.currentValue)?.name ?? option?.currentValue
  )
}

function reject(request: RequestPermissionRequest): RequestPermissionResponse {
  // News analysis never needs tools; refuse instead of waiting for a user who is not asked.
  const option = request.options.find((item) => item.kind === 'reject_once')
  return option
    ? { outcome: { outcome: 'selected', optionId: option.optionId } }
    : { outcome: { outcome: 'cancelled' } }
}

/**
 * Runs news analyses on its own ACP agent process, separate from the chat connection, so
 * analysis never waits for or interrupts a chat turn. Each analysis uses a fresh session with
 * the configured model and reasoning level; one session is prepared ahead to cut latency.
 */
export class NewsAnalyzer {
  private connection?: Connection
  private warm?: { key: string; session: Promise<SessionDetails> }
  private keepWarm?: { id: AgentId; config: Record<string, string> }
  private active = 0
  private idleTimer?: ReturnType<typeof setTimeout>
  private disposed = false
  private factory: AgentFactory
  private status: (status: AnalyzerStatus, error?: string) => void

  constructor(factory: AgentFactory, status: (status: AnalyzerStatus, error?: string) => void) {
    this.factory = factory
    this.status = status
  }

  private connect(id: AgentId) {
    const current = this.connection
    if (current?.alive && current.id === id) return current.ready.then(() => current)
    this.close()
    const collectors = new Map<string, (text: string) => void>()
    const connection = { id, alive: true, collectors } as Connection
    const callbacks: AgentCallbacks = {
      update: ({ sessionId, update }) => {
        if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text')
          collectors.get(sessionId)?.(update.content.text)
      },
      permission: async (request) => reject(request),
      disconnected: (message) => {
        connection.alive = false
        if (this.connection === connection) {
          this.connection = undefined
          this.warm = undefined
          this.status('error', message)
        }
      },
    }
    this.status('connecting')
    connection.ready = (async () => {
      const agent = await this.factory(callbacks, id)
      connection.agent = agent
      if (this.disposed || this.connection !== connection) {
        agent.dispose()
        throw new Error('분석 에이전트 연결이 취소되었습니다.')
      }
      await agent.initialize()
      const auth = await agent.authStatus()
      if (!['chat-gpt', 'authenticated'].includes(auth.type))
        throw new Error(
          `${AGENTS[id].name}에 로그인되어 있지 않습니다. 설정 → 에이전트에서 로그인해 주세요.`,
        )
    })()
    this.connection = connection
    connection.ready.then(
      () => {
        if (this.connection === connection) this.status('ready')
      },
      (error: unknown) => {
        connection.alive = false
        connection.agent?.dispose()
        if (this.connection === connection) {
          this.connection = undefined
          this.warm = undefined
          this.status('error', error instanceof Error ? error.message : String(error))
        }
      },
    )
    return connection.ready.then(() => connection)
  }

  /** A new session with `config` applied, model first so dependent options are offered. */
  private async prepare(connection: Connection, config: Record<string, string>) {
    const agent = connection.agent
    let details = await agent.newSession()
    const rank = (configId: string) => {
      const category = details.modelOptions?.find((item) => item.id === configId)?.category
      return category ? CATEGORY_ORDER[category] : 9
    }
    for (const [configId, value] of Object.entries(config).sort(([a], [b]) => rank(a) - rank(b))) {
      const option = details.modelOptions?.find((item) => item.id === configId)
      if (
        !option ||
        option.currentValue === value ||
        !option.options.some((item) => item.value === value)
      )
        continue
      details = await agent.setSessionConfig(details.sessionId, configId, value)
    }
    return details
  }

  private session(connection: Connection, config: Record<string, string>) {
    const key = configKey(connection.id, config)
    const warm = this.warm
    this.warm = undefined
    return warm?.key === key ? warm.session : this.prepare(connection, config)
  }

  private prewarmNow() {
    const target = this.keepWarm
    if (!target || this.disposed) return
    const key = configKey(target.id, target.config)
    if (this.warm?.key === key) return
    const session = this.connect(target.id).then((connection) =>
      this.prepare(connection, target.config),
    )
    const warm = { key, session }
    this.warm = warm
    session.catch(() => {
      if (this.warm === warm) this.warm = undefined
    })
  }

  /**
   * Keeps the agent connected with one ready session while automatic analysis is on; `null`
   * lets the connection close after a while without analyses.
   */
  setReady(target: { id: AgentId; config: Record<string, string> } | null) {
    const changed =
      !target ||
      !this.keepWarm ||
      configKey(target.id, target.config) !== configKey(this.keepWarm.id, this.keepWarm.config)
    this.keepWarm = target ?? undefined
    if (!changed) return
    if (this.warm && (!target || this.warm.key !== configKey(target.id, target.config)))
      this.warm = undefined
    if (target) this.prewarmNow()
    else this.scheduleIdle()
  }

  /** Model options offered for `config` on a fresh session. */
  async models(id: AgentId, config: Record<string, string>) {
    const connection = await this.connect(id)
    const details = await this.prepare(connection, config)
    this.scheduleIdle()
    return details.modelOptions ?? []
  }

  async run(
    id: AgentId,
    config: Record<string, string>,
    prompt: string,
    signal: AbortSignal,
  ): Promise<AnalyzerReply> {
    if (this.disposed) throw new Error('앱이 종료되었습니다.')
    this.active++
    clearTimeout(this.idleTimer)
    try {
      const connection = await this.connect(id)
      signal.throwIfAborted()
      const details = await this.session(connection, config)
      this.prewarmNow()
      signal.throwIfAborted()
      let text = ''
      connection.collectors.set(details.sessionId, (chunk) => {
        text += chunk
      })
      const timeout = AbortSignal.timeout(RUN_TIMEOUT)
      const stop = AbortSignal.any([signal, timeout])
      let abort = () => {}
      const cancelled = new Promise<never>((_, rejectRun) => {
        abort = () => {
          void connection.agent.cancel(details.sessionId).catch(() => {})
          rejectRun(
            timeout.aborted
              ? new Error('분석 시간이 4분을 넘어 중단했습니다.')
              : new Error('분석을 취소했습니다.'),
          )
        }
      })
      if (stop.aborted) abort()
      else stop.addEventListener('abort', abort, { once: true })
      try {
        const reason = await Promise.race([
          connection.agent.prompt(details.sessionId, prompt),
          cancelled,
        ])
        if (reason !== 'end_turn' && !text.trim())
          throw new Error(`분석 응답이 종료되었습니다 (${reason}).`)
      } finally {
        stop.removeEventListener('abort', abort)
        connection.collectors.delete(details.sessionId)
      }
      return {
        text,
        model: selected(details.modelOptions, 'model'),
        effort: selected(details.modelOptions, 'thought_level'),
      }
    } finally {
      this.active--
      this.scheduleIdle()
    }
  }

  private scheduleIdle() {
    clearTimeout(this.idleTimer)
    if (this.keepWarm || this.disposed) return
    this.idleTimer = setTimeout(() => {
      if (!this.active && !this.keepWarm) this.close()
    }, IDLE_CLOSE)
    this.idleTimer.unref?.()
  }

  private close() {
    const connection = this.connection
    this.connection = undefined
    this.warm = undefined
    if (!connection) return
    connection.alive = false
    connection.agent?.dispose()
    if (!this.disposed) this.status('idle')
  }

  /** Drops the connection so the next run reconnects (after a login or reinstall). */
  reset() {
    this.close()
    if (this.keepWarm) this.prewarmNow()
  }

  dispose() {
    this.disposed = true
    clearTimeout(this.idleTimer)
    this.close()
  }
}
