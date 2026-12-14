import { spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { build } from 'vite'

// Run after pnpm build. Isolated fixture: never starts ATS main, agents or broker services.
const root = fileURLToPath(new URL('..', import.meta.url))
const directory = await mkdtemp(join(tmpdir(), 'ats-visualization-'))
await build({
  configFile: false,
  build: {
    outDir: join(directory, 'module'),
    emptyOutDir: true,
    lib: {
      entry: {
        preview: join(root, 'src/main/chat-preview.ts'),
        // The real alert center and its always-on-top window, plus the ready-list rules.
        modules: join(root, 'tests/fixtures/visual-modules.ts'),
      },
      formats: ['cjs'],
      fileName: (_format, name) => `${name}.cjs`,
    },
    rollupOptions: {
      external: ['electron', ...builtinModules, ...builtinModules.map((name) => `node:${name}`)],
    },
  },
})
const environment = { ...process.env, ATS_VISUAL_ROOT: root, ATS_VISUAL_TEST: directory }
delete environment.ELECTRON_RUN_AS_NODE
const child = spawn(electron, [join(root, 'tests/visualization.electron.cjs')], {
  env: environment,
  stdio: 'inherit',
})
child.on('error', (error) => {
  console.error(error)
  process.exitCode = 1
})
child.on('exit', (code) => {
  console.log(`Visual verification artifacts: ${directory}`)
  process.exitCode = code ?? 1
})
