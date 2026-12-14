import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { CodexAgent } from '../src/main/acp.ts'

// Downloaded Codex + bundled JavaScript ACP adapter handshake. Isolated credentials; never starts login or a paid turn.
import { readManagedRuntime } from '../src/main/agent-install.ts'

const runtime = await readManagedRuntime(
  resolve(process.argv[2] ?? '.cache/agent-validation'),
  'codex',
)
if (!runtime) throw new Error('검증 폴더에 다운로드한 Codex가 없습니다.')
const extension = process.platform === 'win32' ? '.exe' : ''
const runFile = promisify(execFile)
const directory = await mkdtemp(join(tmpdir(), 'ats-acp-check-'))
const workspace = join(directory, 'workspace')
await mkdir(workspace)
const agent = new CodexAgent(
  directory,
  workspace,
  {
    update: () => {},
    permission: async () => ({ outcome: { outcome: 'cancelled' } }),
    disconnected: () => {},
  },
  undefined,
  runtime.cli,
)
try {
  for (const name of ['codex-code-mode-host', 'codex-exec-server']) {
    const result: { stdout: string } = await runFile(
      join(dirname(runtime.cli), `${name}${extension}`),
      ['--help'],
      {
        timeout: 15_000,
        windowsHide: true,
        encoding: 'utf8',
        env: { ...process.env, CODEX_HOME: directory },
      },
    )
    assert.ok(result.stdout.includes('Usage:'))
  }
  await agent.initialize()
  assert.equal((await agent.authStatus()).type, 'unauthenticated')
  console.log('Downloaded Codex ACP handshake and authentication status: OK')
} finally {
  agent.dispose()
  await rm(directory, { recursive: true, force: true })
}
