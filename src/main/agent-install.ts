import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, chmod, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { x as extractTar } from 'tar'
import { AGENTS, type AgentId } from '../shared/agents.ts'

const runFile = promisify(execFile)
export interface AgentRuntime {
  executable: string
  cli: string
  version: string
}

export function releaseTarget(id: AgentId, platform = process.platform, arch = process.arch) {
  if (!['darwin', 'linux', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch))
    return undefined
  const os = platform === 'win32' ? 'windows' : platform
  if (id === 'claude')
    return {
      repo: 'agentclientprotocol/claude-agent-acp',
      tag: `v${AGENTS[id].version}`,
      asset: `claude-agent-acp-${os}-${arch}.${platform === 'linux' ? 'tar.gz' : 'zip'}`,
      binary: `claude-agent-acp${platform === 'win32' ? '.exe' : ''}`,
      cli: `claude${platform === 'win32' ? '.exe' : ''}`,
      companions: [],
    }
  const triple = `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-${platform === 'darwin' ? 'apple-darwin' : platform === 'win32' ? 'pc-windows-msvc' : 'unknown-linux-musl'}`
  const extension = platform === 'win32' ? '.exe' : ''
  const binary = `codex${extension}`
  return {
    repo: 'openai/codex',
    tag: `rust-v${AGENTS.codex.version}`,
    // The standalone CLI archive omits Code Mode and execution helpers.
    // Preserve the vendor's complete layout so sibling binaries/resources resolve.
    asset: `codex-package-${triple}.tar.gz`,
    binary,
    cli: binary,
    companions: [`codex-code-mode-host${extension}`, `codex-exec-server${extension}`],
  }
}

export function managedDirectory(root: string, id: AgentId) {
  return join(root, id, `${AGENTS[id].version}-${process.platform}-${process.arch}`)
}

async function locateFile(directory: string, name: string, depth = 0): Promise<string | undefined> {
  if (depth > 4) return
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries)
    if (entry.isFile() && entry.name === name) return join(directory, entry.name)
  for (const entry of entries)
    if (entry.isDirectory()) {
      const found = await locateFile(join(directory, entry.name), name, depth + 1)
      if (found) return found
    }
}

async function runtimeFiles(
  directory: string,
  target: NonNullable<ReturnType<typeof releaseTarget>>,
) {
  const executable = await locateFile(directory, target.binary)
  const cli = await locateFile(directory, target.cli)
  if (!executable || !cli) return
  const files = [
    ...new Set([
      executable,
      cli,
      ...target.companions.map((name) => join(dirname(executable), name)),
    ]),
  ]
  try {
    await Promise.all(files.map((path) => access(path, constants.F_OK)))
    return { executable, cli, files }
  } catch {
    return
  }
}

export async function readManagedRuntime(
  root: string,
  id: AgentId,
): Promise<AgentRuntime | undefined> {
  const target = releaseTarget(id)
  if (!target) return
  const directory = managedDirectory(root, id)
  try {
    const found = await runtimeFiles(directory, target)
    if (!found) return
    const { executable, cli, files } = found
    await Promise.all(
      files.map((path) =>
        access(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK),
      ),
    )
    return { executable, cli, version: AGENTS[id].version }
  } catch {
    return
  }
}

/** Finds normal CLI installs, including Finder launches that omit shell PATH entries. */
export async function findSystemCli(name: string, extraDirectories: string[] = []) {
  const home = homedir()
  const directories = [
    ...extraDirectories,
    ...(process.env.PATH ?? '').split(delimiter),
    join(home, '.local/bin'),
    join(home, '.bun/bin'),
    join(home, 'Library/pnpm'),
    join(home, 'Library/pnpm/bin'),
    join(home, '.npm-global/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  if (process.env.APPDATA) directories.push(join(process.env.APPDATA, 'npm'))
  if (process.env.LOCALAPPDATA)
    directories.push(join(process.env.LOCALAPPDATA, 'Programs/OpenAI/Codex/bin'))
  try {
    for (const entry of await readdir(join(home, '.nvm/versions/node')))
      directories.push(join(home, '.nvm/versions/node', entry, 'bin'))
  } catch {
    /* nvm is optional. */
  }
  const names = process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, name] : [name]
  for (const directory of new Set(directories.filter(Boolean)))
    for (const file of names) {
      const candidate = resolve(directory, file)
      try {
        await access(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
        return candidate
      } catch {
        /* Continue through the known search locations. */
      }
    }
}

export async function executableVersion(path: string, signal?: AbortSignal) {
  const { stdout } = await runFile(path, ['--version'], {
    timeout: 15_000,
    maxBuffer: 64 * 1024,
    windowsHide: true,
    signal,
  })
  return stdout.trim().slice(0, 150)
}

export interface InstallProgress {
  phase: 'downloading' | 'verifying' | 'extracting'
  progress?: number
}

/** Downloads only pinned vendor releases, verifies GitHub's SHA-256, then promotes atomically. */
export async function installRelease(
  root: string,
  id: AgentId,
  signal: AbortSignal,
  progress: (value: InstallProgress) => void,
  fetcher: typeof fetch = fetch,
) {
  const target = releaseTarget(id)
  if (!target)
    throw new Error(
      '이 OS/CPU에서는 자동 설치를 지원하지 않습니다. 공식 설치 안내를 이용해 주세요.',
    )
  const existing = await readManagedRuntime(root, id)
  if (existing) {
    try {
      await executableVersion(existing.cli, signal)
      return existing
    } catch {
      signal.throwIfAborted()
    }
  }
  const parent = join(root, id)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const stage = join(parent, `.install-${randomUUID()}`)
  await mkdir(stage, { mode: 0o700 })
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)])
  try {
    progress({ phase: 'downloading', progress: 0 })
    const release = await fetcher(
      `https://api.github.com/repos/${target.repo}/releases/tags/${target.tag}`,
      {
        signal: requestSignal,
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ATS-Desktop' },
      },
    )
    if (!release.ok)
      throw new Error(`배포 정보 조회 실패 (HTTP ${release.status}). 잠시 후 다시 시도해 주세요.`)
    const metadata = (await release.json()) as {
      assets?: { name: string; browser_download_url: string; digest?: string; size: number }[]
    }
    const asset = metadata.assets?.find((value) => value.name === target.asset)
    if (!asset || !/^sha256:[a-f0-9]{64}$/.test(asset.digest ?? ''))
      throw new Error('검증 가능한 배포 파일을 찾지 못했습니다. 공식 설치 안내를 이용해 주세요.')
    const url = new URL(asset.browser_download_url)
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'github.com' ||
      !url.pathname.startsWith(`/${target.repo}/releases/download/`)
    )
      throw new Error('잘못된 배포 파일 주소입니다.')
    const response = await fetcher(url, { signal: requestSignal })
    if (!response.ok || !response.body) throw new Error(`다운로드 실패 (HTTP ${response.status})`)
    const archive = join(stage, target.asset)
    const file = await open(archive, 'wx', 0o600)
    const hash = createHash('sha256')
    let received = 0
    let lastPercent = -1
    try {
      for await (const chunk of response.body) {
        requestSignal.throwIfAborted()
        received += chunk.byteLength
        if (received > asset.size || received > 600_000_000)
          throw new Error('배포 파일 크기가 올바르지 않습니다.')
        hash.update(chunk)
        await file.write(chunk)
        const percent = Math.floor((received / asset.size) * 100)
        if (percent !== lastPercent) {
          progress({ phase: 'downloading', progress: percent })
          lastPercent = percent
        }
      }
    } finally {
      await file.close()
    }
    progress({ phase: 'verifying' })
    if (received !== asset.size || `sha256:${hash.digest('hex')}` !== asset.digest)
      throw new Error('다운로드 파일의 SHA-256이 일치하지 않습니다. 설치하지 않았습니다.')
    requestSignal.throwIfAborted()
    progress({ phase: 'extracting' })
    const unpacked = join(stage, 'runtime')
    await mkdir(unpacked, { mode: 0o700 })
    if (target.asset.endsWith('.zip')) {
      if (process.platform === 'darwin')
        await runFile('/usr/bin/ditto', ['-x', '-k', archive, unpacked], {
          signal: requestSignal,
          timeout: 120_000,
        })
      else
        await runFile(
          join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'),
          ['-xf', archive, '-C', unpacked],
          { signal: requestSignal, timeout: 120_000, windowsHide: true },
        )
    } else
      await extractTar({
        file: archive,
        cwd: unpacked,
        strict: true,
        filter: (_path, entry) =>
          'type' in entry && (entry.type === 'File' || entry.type === 'Directory'),
      })
    requestSignal.throwIfAborted()
    const found = await runtimeFiles(unpacked, target)
    if (!found) throw new Error('설치 파일 안에서 필수 실행 프로그램을 찾지 못했습니다.')
    const { executable, cli, files } = found
    if (process.platform !== 'win32') await Promise.all(files.map((path) => chmod(path, 0o700)))
    await executableVersion(cli, requestSignal)
    requestSignal.throwIfAborted()
    await writeFile(
      join(unpacked, 'ats-install.json'),
      JSON.stringify({
        id,
        version: AGENTS[id].version,
        sha256: asset.digest,
        installedAt: new Date().toISOString(),
      }),
      { mode: 0o600 },
    )
    const destination = managedDirectory(root, id)
    const backup = join(parent, `.previous-${randomUUID()}`)
    let previous = false
    try {
      await rename(destination, backup)
      previous = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    try {
      await rename(unpacked, destination)
    } catch (error) {
      if (previous) await rename(backup, destination)
      throw error
    }
    if (previous) await rm(backup, { recursive: true, force: true })
    return {
      executable: executable.replace(`${unpacked}${sep}`, `${destination}${sep}`),
      cli: cli.replace(`${unpacked}${sep}`, `${destination}${sep}`),
      version: AGENTS[id].version,
    }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
