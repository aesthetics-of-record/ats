import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { sep } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { promisify } from 'node:util'
import {
  type ClientConnection,
  client,
  type InitializeResponse,
  ndJsonStream,
  PROTOCOL_VERSION,
  type PromptRequest,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionModeState,
  type SessionNotification,
} from '@agentclientprotocol/sdk'
import { AGENTS, type AgentId } from '../shared/agents.ts'
import { type SessionDetails, sessionDetails } from '../shared/models.ts'

const runFile = promisify(execFile)
export interface AgentCallbacks {
  update: (notification: SessionNotification) => void
  permission: (
    request: RequestPermissionRequest,
    signal: AbortSignal,
  ) => Promise<RequestPermissionResponse>
  disconnected: (message: string) => void
}

export interface ChatAgent {
  initialize: () => Promise<void>
  authStatus: () => Promise<{ type: string; email?: string }>
  login: (signal: AbortSignal) => Promise<void>
  logout: () => Promise<void>
  newSession: () => Promise<SessionDetails>
  loadSession: (id: string) => Promise<SessionDetails>
  setSessionConfig: (id: string, configId: string, value: string) => Promise<SessionDetails>
  /** `context` is app-attached reference text sent before the user's message. */
  prompt: (id: string, text: string, context?: string) => Promise<string>
  cancel: (id: string) => Promise<void>
  dispose: () => void
}

export interface AgentLaunch {
  executable: string
  args: string[]
}
export interface AcpAgentOptions {
  id: AgentId
  home: string
  workspace: string
  launch: AgentLaunch
  cli?: string
  codexBinary?: string
  toolEnvironment?: Record<string, string>
  /** Session mode to use when the agent offers it (Codex always runs read-only). */
  preferredMode?: string
}

/** A single stdio ACP transport; authentication stays with each vendor's CLI. */
export class AcpAgent implements ChatAgent {
  private process?: ChildProcessWithoutNullStreams
  private connection?: ClientConnection
  private initialized?: InitializeResponse
  private disposed = false
  private readonly options: AcpAgentOptions
  private readonly callbacks: AgentCallbacks
  private readonly environment: NodeJS.ProcessEnv
  private readonly lifetime = new AbortController()
  private readonly configs = new Map<string, SessionConfigOption[]>()

  constructor(options: AcpAgentOptions, callbacks: AgentCallbacks) {
    this.options = options
    this.callbacks = callbacks
    this.environment = { ...process.env }
    for (const key of [
      'OPENAI_API_KEY',
      'CODEX_API_KEY',
      'CODEX_PATH',
      'DEFAULT_AUTH_REQUEST',
      'MODEL_PROVIDER',
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_BASE_URL',
      'CLAUDECODE',
      'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_USE_VERTEX',
      'CLAUDE_CODE_USE_FOUNDRY',
      'APP_KEY',
      'APP_SECRET',
      'APP_KEY_MOCK',
      'APP_SECRET_MOCK',
      'KIWOOM_APP_KEY',
      'KIWOOM_SECRET_KEY',
      'KIWOOM_ACCESS_TOKEN',
    ])
      delete this.environment[key]
    Object.assign(this.environment, options.toolEnvironment)
    if (options.id === 'codex')
      Object.assign(this.environment, {
        ELECTRON_RUN_AS_NODE: '1',
        CODEX_HOME: options.home,
        INITIAL_AGENT_MODE: 'read-only',
        CODEX_CONFIG: JSON.stringify({ cli_auth_credentials_store: 'file' }),
        ...(options.codexBinary ? { CODEX_PATH: options.codexBinary } : {}),
      })
    else {
      delete this.environment.ELECTRON_RUN_AS_NODE
      if (options.id === 'claude')
        Object.assign(this.environment, {
          CLAUDE_CONFIG_DIR: options.home,
          CLAUDE_AGENT_ACP_PROTOCOL: 'v1',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        })
    }
  }

  async initialize() {
    const { launch, workspace, id } = this.options
    const child = spawn(launch.executable, launch.args, {
      cwd: workspace,
      env: this.environment,
      stdio: 'pipe',
      windowsHide: true,
    })
    this.process = child
    child.stderr.resume()
    const connection = client({ name: 'ATS' })
      .onNotification('session/update', ({ params }) => {
        if (params.update.sessionUpdate === 'config_option_update')
          this.configs.set(params.sessionId, params.update.configOptions)
        this.callbacks.update(params)
      })
      .onRequest('session/request_permission', ({ params, signal }) =>
        this.callbacks.permission(params, signal),
      )
      .connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)))
    this.connection = connection
    child.once('error', (error) => connection.close(error))
    child.once('exit', (code) =>
      connection.close(new Error(`${AGENTS[id].name} 프로세스 종료 (${code ?? 'signal'})`)),
    )
    void connection.closed.then(() => {
      if (!this.disposed)
        this.callbacks.disconnected(`${AGENTS[id].name} 연결이 종료되었습니다. 다시 연결해 주세요.`)
    })
    this.initialized = await connection.agent.request(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'ats', title: 'ATS Desktop', version: '0.1.0' },
        clientCapabilities: {},
      },
      { cancellationSignal: AbortSignal.timeout(45_000), stopWaitingOnCancel: true },
    )
  }

  private get agent() {
    if (!this.connection) throw new Error('에이전트에 연결되어 있지 않습니다.')
    return this.connection.agent
  }

  private async cli(args: string[], signal?: AbortSignal) {
    if (!this.options.cli) throw new Error('로그인에 사용할 실행 파일을 찾지 못했습니다.')
    try {
      return await runFile(this.options.cli, args, {
        cwd: this.options.workspace,
        env: this.environment,
        timeout: 15_000,
        windowsHide: true,
        maxBuffer: 128 * 1024,
        signal: signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
      })
    } catch (error) {
      // `claude auth status --json` exits 1 when signed out and still returns JSON.
      if (
        args[0] === 'auth' &&
        args[1] === 'status' &&
        typeof (error as { stdout?: unknown }).stdout === 'string'
      )
        return { stdout: (error as { stdout: string }).stdout, stderr: '' }
      throw error
    }
  }

  async authStatus(): Promise<{ type: string; email?: string }> {
    if (this.options.id === 'codex')
      return this.agent.request(
        'authentication/status',
        {},
        { cancellationSignal: AbortSignal.timeout(30_000), stopWaitingOnCancel: true },
      )
    const result = await this.cli(['auth', 'status', '--json'])
    const status = JSON.parse(result.stdout) as { loggedIn?: boolean; email?: string }
    return { type: status.loggedIn ? 'authenticated' : 'unauthenticated', email: status.email }
  }

  async login(signal: AbortSignal) {
    if (this.options.id === 'codex') {
      await this.agent.request(
        'authenticate',
        { methodId: 'chat-gpt' },
        { cancellationSignal: signal, stopWaitingOnCancel: true },
      )
      return
    }
    if (this.options.id === 'claude') {
      if (!this.options.cli) throw new Error('Claude Code 실행 파일을 찾지 못했습니다.')
      await runFile(this.options.cli, ['auth', 'login', '--claudeai'], {
        cwd: this.options.workspace,
        env: this.environment,
        signal: AbortSignal.any([signal, this.lifetime.signal]),
        timeout: 300_000,
        windowsHide: true,
        maxBuffer: 128 * 1024,
      })
      return
    }
  }

  async logout() {
    if (this.options.id === 'codex')
      await this.agent.request(
        'authentication/logout',
        {},
        { cancellationSignal: AbortSignal.timeout(30_000), stopWaitingOnCancel: true },
      )
    else if (this.options.id === 'claude') await this.cli(['auth', 'logout'])
  }

  private async setMode(sessionId: string, modes?: SessionModeState | null) {
    const preferred = this.options.preferredMode
    const mode =
      this.options.id === 'codex'
        ? 'read-only'
        : preferred && modes?.availableModes.some((value) => value.id === preferred)
          ? preferred
          : modes?.availableModes.find((value) => value.id === 'plan')?.id
    if (mode) await this.agent.request('session/set_mode', { sessionId, modeId: mode })
  }

  async newSession() {
    const session = await this.agent.request(
      'session/new',
      { cwd: this.options.workspace, mcpServers: [] },
      { cancellationSignal: AbortSignal.timeout(90_000), stopWaitingOnCancel: true },
    )
    await this.setMode(session.sessionId, session.modes)
    this.configs.set(session.sessionId, session.configOptions ?? [])
    return sessionDetails(session.sessionId, session.configOptions)
  }

  async loadSession(sessionId: string) {
    if (!this.initialized?.agentCapabilities?.loadSession)
      throw new Error('이 에이전트는 대화 복원을 지원하지 않습니다. 새 대화를 시작해 주세요.')
    const session = await this.agent.request(
      'session/load',
      { sessionId, cwd: this.options.workspace, mcpServers: [] },
      { cancellationSignal: AbortSignal.timeout(90_000), stopWaitingOnCancel: true },
    )
    await this.setMode(sessionId, session.modes)
    this.configs.set(sessionId, session.configOptions ?? [])
    return sessionDetails(sessionId, session.configOptions)
  }

  async setSessionConfig(sessionId: string, configId: string, value: string) {
    const offered = sessionDetails(sessionId, this.configs.get(sessionId)).modelOptions?.find(
      (option) => option.id === configId,
    )
    if (!offered?.options.some((option) => option.value === value))
      throw new Error('이 세션에서 선택할 수 없는 모델 설정입니다.')
    const result = await this.agent.request(
      'session/set_config_option',
      { sessionId, configId, value },
      { cancellationSignal: AbortSignal.timeout(30_000), stopWaitingOnCancel: true },
    )
    this.configs.set(sessionId, result.configOptions)
    return sessionDetails(sessionId, result.configOptions)
  }

  async prompt(sessionId: string, text: string, context?: string) {
    const prompt: PromptRequest['prompt'] = [
      ...(context ? [{ type: 'text' as const, text: context }] : []),
      { type: 'text', text },
    ]
    // Resumed sessions may still contain an older copy of the workspace skill.
    if (this.options.id === 'codex' && this.options.toolEnvironment?.ATS_BROKER_URL)
      prompt.push({
        type: 'text',
        text: 'ATS integration note: Broker queries and confirmed ats api order commands use an authenticated localhost bridge blocked by this session\'s read-only/no-network sandbox. Request normal tool execution approval BEFORE first execution (sandbox_permissions="require_escalated", justification for the exact command). api list/search/describe, --help and unconfirmed order previews are local. Read the current ats-kiwoom skill and exact API contract. Orders require user authorization, the preview request ID and --confirm; never retry an unknown order with a new ID. Follow the app manual/automatic tool approval policy. Do not probe blocked commands, change global permissions, or inspect credentials. Stop if approval is denied.',
      })
    const response = await this.agent.request('session/prompt', {
      sessionId,
      prompt,
    })
    return response.stopReason
  }
  cancel(sessionId: string) {
    return this.agent.notify('session/cancel', { sessionId })
  }
  dispose() {
    this.disposed = true
    this.lifetime.abort()
    this.connection?.close()
    const child = this.process
    if (!child) return
    child.stdin.end()
    const timer = setTimeout(() => child.kill(), 1500)
    timer.unref()
    child.once('exit', () => clearTimeout(timer))
  }
}

export class CodexAgent extends AcpAgent {
  constructor(
    home: string,
    workspace: string,
    callbacks: AgentCallbacks,
    launch?: AgentLaunch,
    codexBinary?: string,
    toolEnvironment?: Record<string, string>,
  ) {
    if (!launch && !codexBinary)
      throw new Error('설정 → 에이전트에서 Codex를 다운로드해 설치해 주세요.')
    const require = createRequire(import.meta.url)
    const entry = require
      .resolve('@agentclientprotocol/codex-acp')
      .replace(`${sep}app.asar${sep}`, `${sep}app.asar.unpacked${sep}`)
    super(
      {
        id: 'codex',
        home,
        workspace,
        launch: launch ?? { executable: process.execPath, args: [entry] },
        codexBinary,
        toolEnvironment,
      },
      callbacks,
    )
  }
}
