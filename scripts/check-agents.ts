import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { AcpAgent } from '../src/main/acp.ts'
import { readManagedRuntime } from '../src/main/agent-install.ts'

// No install, login or paid prompt. Pass the managed-runtime root as the first argument.
const root = resolve(process.argv[2] ?? '.cache/agent-validation')
const directory = await mkdtemp(join(tmpdir(), 'ats-agent-check-'))
try {
  for (const id of ['claude'] as const) {
    const runtime = await readManagedRuntime(root, id)
    if (!runtime) {
      console.log(`${id}: not installed in validation root; skipped`)
      continue
    }
    const home = join(directory, id)
    const workspace = join(directory, 'workspace')
    await Promise.all([home, workspace].map((path) => mkdir(path, { recursive: true })))
    const agent = new AcpAgent(
      {
        id,
        home,
        workspace,
        cli: runtime.cli,
        launch: { executable: runtime.executable, args: [] },
      },
      {
        update: () => {},
        permission: async () => ({ outcome: { outcome: 'cancelled' } }),
        disconnected: () => {},
      },
    )
    try {
      await agent.initialize()
      const status = await agent.authStatus()
      assert.ok(['authenticated', 'unauthenticated'].includes(status.type))
      console.log(`${id}: ACP initialization and auth status OK`)
    } finally {
      agent.dispose()
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true })
}
