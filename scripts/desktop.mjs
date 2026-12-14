import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const packageDirectory = dirname(require.resolve('electron-vite/package.json'))
const environment = { ...process.env }
if (process.argv.includes('dev')) await import('./build-artifact-runtime.mjs')

// Some editors launch their terminal with Electron's Node-only flag inherited.
delete environment.ELECTRON_RUN_AS_NODE

const child = spawn(
  process.execPath,
  [join(packageDirectory, 'bin/electron-vite.js'), ...process.argv.slice(2)],
  { env: environment, stdio: 'inherit' },
)

child.on('error', (error) => {
  console.error(error)
  process.exitCode = 1
})

child.on('exit', (code) => {
  process.exitCode = code ?? 1
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal))
}
