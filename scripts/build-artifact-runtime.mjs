import { copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import tailwind from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { build } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
await build({
  configFile: false,
  root,
  resolve: { alias: { '@': `${root}/src/renderer/src` } },
  plugins: [react(), tailwind()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: `${root}/out/artifact`,
    emptyOutDir: true,
    lib: {
      entry: `${root}/src/renderer/src/artifact-runtime.tsx`,
      formats: ['iife'],
      name: 'ATSRuntime',
      fileName: () => 'runtime.js',
      cssFileName: 'runtime',
    },
  },
})
await copyFile(
  `${root}/node_modules/pretendard/dist/web/variable/woff2/PretendardVariable.woff2`,
  `${root}/out/artifact/font.woff2`,
)
