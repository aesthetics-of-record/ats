import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

const developmentCsp: Plugin = {
  name: 'development-csp',
  apply: 'serve',
  transformIndexHtml(html) {
    // React Fast Refresh injects an inline preamble in development only.
    return html.replace("script-src 'self';", "script-src 'self' 'unsafe-inline';")
  },
}

// Shared with electron-vite; a standard Vite config also lets shadcn detect the renderer.
export default {
  root: fileURLToPath(new URL('./src/renderer', import.meta.url)),
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src/renderer/src', import.meta.url)),
    },
  },
  plugins: [react(), tailwindcss(), developmentCsp],
  server: {
    host: '127.0.0.1',
  },
}
