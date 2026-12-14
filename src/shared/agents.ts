export const AGENTS = {
  codex: {
    name: 'Codex',
    shortName: 'Codex',
    version: '0.166.0',
    docs: 'https://learn.chatgpt.com/docs/codex/cli',
  },
  claude: {
    name: 'Claude Code',
    shortName: 'Claude',
    version: '0.102.0',
    docs: 'https://code.claude.com/docs/en/setup',
  },
} as const

export type AgentId = keyof typeof AGENTS
export const AGENT_IDS = Object.keys(AGENTS) as AgentId[]
export function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && Object.hasOwn(AGENTS, value)
}

export interface AgentInstallation {
  id: AgentId
  source: 'managed' | 'missing'
  available: boolean
  needsRepair?: boolean
  version?: string
  cliPath?: string
  runtimePath?: string
  canInstall: boolean
  phase: 'idle' | 'downloading' | 'verifying' | 'extracting' | 'complete' | 'failed'
  progress?: number
  error?: string
}

export interface AgentSetupState {
  revision: number
  scanning: boolean
  installing?: AgentId
  agents: AgentInstallation[]
}

export type AgentSetupCommand =
  | { type: 'refresh' }
  | { type: 'install' | 'cancel-install'; agentId: AgentId }
