import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

const agentBinary =
  /^(?:codex(?:-(?:code-mode-host|exec-server|windows-sandbox-(?:setup|service)))?(?:-(?:x86_64|aarch64)[\w-]*)?|claude(?:-agent-acp)?)(?:\.exe)?$/i
const nativePackage = /(?:^|\/)@openai\/codex(?:-[^/]+)?(?:\/|$)/

function check(path, file) {
  if (nativePackage.test(path) || (file && agentBinary.test(basename(path))))
    throw new Error(`Agent executable must be downloaded at runtime, not packaged: ${path}`)
}

// Executed for every OS after packaging, before the installer is produced.
export default async function verifyAgentPackaging(context) {
  const resources =
    context.electronPlatformName === 'darwin'
      ? join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          'Contents',
          'Resources',
        )
      : join(context.appOutDir, 'resources')
  const walk = async (directory, prefix = '') => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name
      check(path, !entry.isDirectory())
      const full = join(directory, entry.name)
      if (entry.isDirectory()) await walk(full, path)
      else if (entry.name.endsWith('.asar')) {
        const bytes = await readFile(full)
        const header = JSON.parse(bytes.subarray(16, 16 + bytes.readUInt32LE(12)).toString())
        const inspect = (node, parent = '') => {
          for (const [name, value] of Object.entries(node.files ?? {})) {
            const key = parent ? `${parent}/${name}` : name
            check(key, !value.files)
            if (value.files) inspect(value, key)
          }
        }
        inspect(header)
      }
    }
  }
  await walk(resources)
}
