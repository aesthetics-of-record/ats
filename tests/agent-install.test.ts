import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { c as createTar } from 'tar'
import { CodexAgent } from '../src/main/acp.ts'
import {
  findSystemCli,
  installRelease,
  managedDirectory,
  readManagedRuntime,
  releaseTarget,
} from '../src/main/agent-install.ts'
import { AgentManager } from '../src/main/agent-manager.ts'
import { AGENT_IDS } from '../src/shared/agents.ts'

test('pinned release targets cover supported operating systems and CPU architectures', () => {
  for (const platform of ['darwin', 'linux', 'win32'] as const)
    for (const arch of ['x64', 'arm64'] as const)
      for (const id of AGENT_IDS) {
        const target = releaseTarget(id, platform, arch)
        assert.ok(target)
        assert.ok(
          target.asset.endsWith(platform === 'linux' || id === 'codex' ? '.tar.gz' : '.zip'),
        )
        assert.ok(target.repo && target.tag && target.binary && target.cli)
        if (id === 'codex') {
          assert.ok(target.asset.startsWith('codex-package-'))
          const extension = platform === 'win32' ? '.exe' : ''
          assert.equal(target.binary, `codex${extension}`)
          assert.deepEqual(target.companions, [
            `codex-code-mode-host${extension}`,
            `codex-exec-server${extension}`,
          ])
        }
      }
  assert.equal(releaseTarget('claude', 'freebsd', 'x64'), undefined)
  assert.equal(releaseTarget('codex', 'linux', 'ia32'), undefined)
})

test('missing managed agents stay missing and never fall back to a bundled agent', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-detection-'))
  try {
    assert.equal(await readManagedRuntime(directory, 'claude'), undefined)
    assert.equal(await readManagedRuntime(directory, 'codex'), undefined)
    const manager = new AgentManager(directory, () => {})
    await manager.refresh()
    assert.deepEqual(
      manager.snapshot().agents.map((agent) => [agent.id, agent.source, agent.available]),
      [
        ['codex', 'missing', false],
        ['claude', 'missing', false],
      ],
    )
    await assert.rejects(manager.runtime('codex'), /설치/)
    assert.throws(
      () =>
        new CodexAgent(directory, directory, {
          update: () => {},
          permission: async () => ({ outcome: { outcome: 'cancelled' } }),
          disconnected: () => {},
        }),
      /다운로드/,
    )
    await manager.dispose()
    const bin = join(directory, process.platform === 'win32' ? 'ats-test-cli.exe' : 'ats-test-cli')
    await writeFile(bin, 'test')
    await chmod(bin, 0o700)
    assert.equal(await findSystemCli('ats-test-cli', [directory]), bin)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

function mockRelease(
  data: Uint8Array,
  digest: string,
  origin = 'https://github.com',
  id: 'codex' | 'claude' = 'claude',
) {
  const target = releaseTarget(id)
  assert.ok(target)
  return (async (input: string | URL | Request) =>
    String(input).includes('api.github.com')
      ? Response.json({
          assets: [
            {
              name: target.asset,
              size: data.byteLength,
              digest,
              browser_download_url: `${origin}/${target.repo}/releases/download/${target.tag}/${target.asset}`,
            },
          ],
        })
      : new Response(Buffer.from(data))) as typeof fetch
}

async function codexFixture(directory: string, complete: boolean) {
  const source = join(directory, 'source')
  const bin = join(source, 'bin')
  await mkdir(bin, { recursive: true })
  const target = releaseTarget('codex')
  assert.ok(target)
  for (const name of [target.binary, ...(complete ? target.companions : [])]) {
    await writeFile(join(bin, name), '#!/bin/sh\nprintf "codex-cli 0.166.0\\n"\n', { mode: 0o700 })
  }
  await mkdir(join(source, 'codex-path'))
  await writeFile(join(source, 'codex-path', 'rg'), 'vendor search helper', { mode: 0o700 })
  const archive = join(directory, 'fixture.tar.gz')
  await createTar({ cwd: source, file: archive, gzip: true }, ['bin', 'codex-path'])
  return readFile(archive)
}

test('Codex CLI-only installs are repairable; a complete verified package preserves sibling helpers', {
  skip: process.platform === 'win32',
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-codex-repair-'))
  try {
    const destination = managedDirectory(directory, 'codex')
    await mkdir(destination, { recursive: true })
    await writeFile(join(destination, 'codex-aarch64-apple-darwin'), 'old CLI', { mode: 0o700 })
    assert.equal(await readManagedRuntime(directory, 'codex'), undefined)
    const manager = new AgentManager(directory, () => {})
    await manager.refresh()
    assert.equal(manager.snapshot().agents.find((agent) => agent.id === 'codex')?.needsRepair, true)
    await assert.rejects(manager.runtime('codex'), /필수 실행 파일.*복구/)
    await manager.dispose()
    const data = await codexFixture(directory, true)
    let downloads = 0
    const fetcher = mockRelease(
      data,
      `sha256:${createHash('sha256').update(data).digest('hex')}`,
      'https://github.com',
      'codex',
    )
    const runtime = await installRelease(
      directory,
      'codex',
      new AbortController().signal,
      () => {},
      (async (...args: Parameters<typeof fetch>) => {
        downloads++
        return fetcher(...args)
      }) as typeof fetch,
    )
    assert.equal(downloads, 2)
    assert.equal(runtime.cli, join(destination, 'bin', 'codex'))
    assert.deepEqual(await readManagedRuntime(directory, 'codex'), runtime)
    assert.equal(
      await readFile(join(destination, 'codex-path', 'rg'), 'utf8'),
      'vendor search helper',
    )
    const healthy = new AgentManager(directory, () => {})
    await healthy.refresh()
    assert.equal(
      healthy.snapshot().agents.find((agent) => agent.id === 'codex')?.needsRepair,
      false,
    )
    assert.deepEqual(await healthy.runtime('codex'), runtime)
    await installRelease(directory, 'codex', new AbortController().signal, () => {}, (async () => {
      throw Error('unexpected download')
    }) as typeof fetch)
    await rm(join(destination, 'bin', 'codex-code-mode-host'))
    assert.equal(await readManagedRuntime(directory, 'codex'), undefined)
    await assert.rejects(healthy.runtime('codex'), /필수 실행 파일.*복구/)
    assert.equal(healthy.snapshot().agents.find((agent) => agent.id === 'codex')?.needsRepair, true)
    await healthy.dispose()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a checksum-valid archive without Codex helpers never replaces an existing installation', {
  skip: process.platform === 'win32',
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-codex-incomplete-'))
  try {
    const destination = managedDirectory(directory, 'codex')
    await mkdir(destination, { recursive: true })
    await writeFile(join(destination, 'previous-install'), 'preserved')
    const data = await codexFixture(directory, false)
    await assert.rejects(
      installRelease(
        directory,
        'codex',
        new AbortController().signal,
        () => {},
        mockRelease(
          data,
          `sha256:${createHash('sha256').update(data).digest('hex')}`,
          'https://github.com',
          'codex',
        ),
      ),
      /필수 실행 프로그램/,
    )
    assert.equal(await readFile(join(destination, 'previous-install'), 'utf8'), 'preserved')
    assert.deepEqual(await readdir(join(directory, 'codex')), [destination.split('/').at(-1)])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('checksum mismatches never promote files and clean up staging directories', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-integrity-'))
  try {
    await assert.rejects(
      installRelease(
        directory,
        'claude',
        new AbortController().signal,
        () => {},
        mockRelease(new Uint8Array([1, 2, 3]), `sha256:${'0'.repeat(64)}`),
      ),
      /SHA-256/,
    )
    assert.equal(await readManagedRuntime(directory, 'claude'), undefined)
    assert.deepEqual(await readdir(join(directory, 'claude')), [])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('installation rejects release assets outside the pinned vendor origin', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-origin-'))
  try {
    await assert.rejects(
      installRelease(
        directory,
        'claude',
        new AbortController().signal,
        () => {},
        mockRelease(new Uint8Array([1]), `sha256:${'0'.repeat(64)}`, 'https://example.invalid'),
      ),
      /주소/,
    )
    assert.deepEqual(await readdir(join(directory, 'claude')), [])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('cancelling a download removes incomplete files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-cancel-install-'))
  const controller = new AbortController()
  const data = new Uint8Array([1, 2, 3])
  try {
    await assert.rejects(
      installRelease(
        directory,
        'claude',
        controller.signal,
        (update) => {
          if (update.progress === 0) controller.abort()
        },
        mockRelease(data, `sha256:${createHash('sha256').update(data).digest('hex')}`),
      ),
      /abort/i,
    )
    assert.deepEqual(await readdir(join(directory, 'claude')), [])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
