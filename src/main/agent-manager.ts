import { access } from 'node:fs/promises'
import {
  AGENT_IDS,
  AGENTS,
  type AgentId,
  type AgentSetupCommand,
  type AgentSetupState,
} from '../shared/agents.ts'
import {
  type AgentRuntime,
  executableVersion,
  findSystemCli,
  installRelease,
  managedDirectory,
  readManagedRuntime,
  releaseTarget,
} from './agent-install.ts'

export class AgentManager {
  private readonly root: string
  private readonly changed: (state: AgentSetupState) => void
  private state: AgentSetupState = {
    revision: 0,
    scanning: false,
    agents: AGENT_IDS.map((id) => ({
      id,
      source: 'missing',
      available: false,
      canInstall: Boolean(releaseTarget(id)),
      phase: 'idle',
    })),
  }
  private runtimes = new Map<AgentId, AgentRuntime>()
  private controller?: AbortController
  private refreshPromise?: Promise<void>
  private installPromise?: Promise<void>
  private disposed = false

  constructor(root: string, changed: (state: AgentSetupState) => void) {
    this.root = root
    this.changed = changed
  }
  snapshot() {
    return structuredClone(this.state)
  }
  private publish() {
    this.state.revision++
    if (!this.disposed) this.changed(this.snapshot())
  }

  refresh() {
    this.refreshPromise ??= this.scan().finally(() => {
      this.refreshPromise = undefined
    })
    return this.refreshPromise
  }

  private async scan() {
    this.state.scanning = true
    this.publish()
    try {
      await Promise.all(
        AGENT_IDS.map(async (id) => {
          const current = this.state.agents.find((agent) => agent.id === id)
          if (!current || this.state.installing === id) return
          const cliPath = await findSystemCli(id === 'claude' ? 'claude' : id)
          const managed = await readManagedRuntime(this.root, id)
          let runtime = managed
          if (runtime) {
            try {
              await executableVersion(runtime.cli)
            } catch {
              runtime = undefined
            }
          }
          if (runtime) this.runtimes.set(id, runtime)
          else this.runtimes.delete(id)
          const needsRepair =
            !runtime &&
            (await access(managedDirectory(this.root, id)).then(
              () => true,
              () => false,
            ))
          Object.assign(current, {
            available: Boolean(runtime),
            needsRepair,
            source: runtime ? 'managed' : 'missing',
            version: runtime?.version,
            cliPath,
            runtimePath: runtime?.executable,
          })
        }),
      )
    } finally {
      this.state.scanning = false
      this.publish()
    }
  }

  async runtime(id: AgentId) {
    const runtime = this.runtimes.has(id) ? await readManagedRuntime(this.root, id) : undefined
    if (!runtime) {
      const installation = this.state.agents.find((agent) => agent.id === id)
      if (installation?.needsRepair || this.runtimes.has(id)) {
        this.runtimes.delete(id)
        if (installation)
          Object.assign(installation, { available: false, needsRepair: true, source: 'missing' })
        this.publish()
        throw new Error(
          `${AGENTS[id].name} 필수 실행 파일이 누락됐습니다. 설정 → 에이전트에서 복구해 주세요.`,
        )
      }
      throw new Error(`${AGENTS[id].name}를 설치한 후 연결해 주세요.`)
    }
    return runtime
  }

  async command(command: AgentSetupCommand) {
    if (command.type === 'cancel-install') {
      if (this.state.installing === command.agentId) this.controller?.abort()
      return
    }
    if (command.type === 'refresh') {
      if (!this.state.installing) await this.refresh()
      return
    }
    if (this.state.installing) throw new Error('다른 에이전트 설치가 진행 중입니다.')
    const id = command.agentId
    const installation = this.state.agents.find((value) => value.id === id)
    if (!installation?.canInstall) throw new Error('이 환경은 자동 설치를 지원하지 않습니다.')
    const controller = new AbortController()
    this.controller = controller
    this.state.installing = id
    installation.error = undefined
    this.installPromise = (async () => {
      try {
        const runtime = await installRelease(this.root, id, controller.signal, (update) => {
          Object.assign(installation, update)
          this.publish()
        })
        this.runtimes.set(id, runtime)
        Object.assign(installation, {
          source: 'managed',
          available: true,
          needsRepair: false,
          runtimePath: runtime.executable,
          version: runtime.version,
          phase: 'complete',
          progress: 100,
        })
      } catch (error) {
        installation.phase = controller.signal.aborted ? 'idle' : 'failed'
        installation.error = controller.signal.aborted
          ? undefined
          : error instanceof Error
            ? error.message
            : '설치에 실패했습니다.'
      } finally {
        this.state.installing = undefined
        this.controller = undefined
        this.publish()
      }
    })()
    await this.installPromise
    this.installPromise = undefined
  }

  async dispose() {
    this.disposed = true
    this.controller?.abort()
    await this.installPromise
  }
}
