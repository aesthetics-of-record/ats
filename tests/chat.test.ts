import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { type ChatAgent, CodexAgent } from '../src/main/acp.ts'
import { ChatService } from '../src/main/chat-service.ts'
import { ChatStore } from '../src/main/chat-store.ts'

const fixture = fileURLToPath(new URL('./fixtures/acp-agent.mjs', import.meta.url))

async function setup(t: import('node:test').TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'ats-chat-test-'))
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const create = () =>
    new ChatService(
      new ChatStore(directory),
      (callbacks) =>
        new CodexAgent(directory, workspace, callbacks, {
          executable: process.execPath,
          args: [fixture],
        }),
      () => {},
    )
  const services: ChatService[] = []
  t.after(async () => {
    await Promise.all(services.map((service) => service.dispose()))
    await rm(directory, { recursive: true, force: true })
  })
  const start = async () => {
    const service = create()
    services.push(service)
    await service.initialize()
    assert.equal(service.snapshot().connection, 'signed-out')
    await service.command({ type: 'login' })
    assert.equal(service.snapshot().connection, 'ready')
    return service
  }
  return { start, directory }
}

async function until(predicate: () => boolean) {
  const deadline = Date.now() + 5000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for ACP event')
    await delay(10)
  }
}

test('ACP login, streamed text, permission denial, logout, and durable history', async (t) => {
  const { start, directory } = await setup(t)
  const service = await start()
  const id = service.snapshot().rooms[0].id
  const turn = service.command({ type: 'send', roomId: id, text: 'permission' })
  await until(() => Boolean(service.snapshot().rooms[0].messages[1]?.approvals?.length))
  const approval = service.snapshot().rooms[0].messages[1].approvals?.[0]
  assert.ok(approval)
  await service.command({ type: 'resolve-approval', requestId: approval.id, optionId: 'no' })
  await turn
  const room = service.snapshot().rooms[0]
  assert.equal(room.messages.length, 2)
  assert.equal(room.messages[1].text, '안녕하세요. **스트리밍 성공**')
  assert.equal(room.messages[1].status, 'complete')
  assert.equal(room.model, 'test-model')
  assert.equal(room.messages[1].tools?.[0].status, 'failed')
  assert.equal(room.messages[1].approvals?.[0].status, 'rejected')
  const disk = JSON.parse(await readFile(join(directory, 'chats.json'), 'utf8'))
  assert.equal(disk.rooms[0].messages[1].text, room.messages[1].text)
  await service.command({ type: 'logout' })
  assert.equal(service.snapshot().connection, 'signed-out')
  await assert.rejects(service.command({ type: 'send', roomId: id, text: 'blocked' }), /로그인/)
  await service.command({ type: 'login' })
  await service.command({ type: 'send', roomId: id, text: 'continue' })
  assert.equal(service.snapshot().rooms[0].messages.length, 4)
})

test('ACP cancellation preserves partial text and unlocks the composer', async (t) => {
  const { start } = await setup(t)
  const service = await start()
  const id = service.snapshot().rooms[0].id
  const prompt = service.command({ type: 'send', roomId: id, text: 'wait' })
  await until(() => Boolean(service.snapshot().rooms[0].messages[1]?.text))
  await assert.rejects(
    service.command({
      type: 'set-session-config',
      roomId: id,
      configId: 'model',
      value: 'fast-model',
    }),
    /진행 중/,
  )
  await assert.rejects(service.command({ type: 'delete-room', roomId: id }), /작업 중/)
  await service.command({ type: 'cancel' })
  await prompt
  const result = service.snapshot()
  assert.equal(result.busyRoomId, undefined)
  assert.equal(result.cancelling, false)
  assert.equal(result.rooms[0].messages[1].status, 'cancelled')
  assert.equal(result.rooms[0].messages[1].text, '안녕하세요. ')
  await service.command({ type: 'send', roomId: id, text: 'next' })
  assert.equal(service.snapshot().rooms[0].messages[3].status, 'complete')
})

test('room management preserves a background turn and its approval, stream and durable result', async (t) => {
  const { start, directory } = await setup(t)
  const service = await start()
  const oldId = service.snapshot().rooms[0].id
  await service.command({ type: 'send', roomId: oldId, text: 'old history' })
  await service.command({ type: 'new-room' })
  const runningId = service.snapshot().rooms[0].id
  const turn = service.command({ type: 'send', roomId: runningId, text: 'permission' })
  await until(() =>
    Boolean(
      service.snapshot().rooms.find((r) => r.id === runningId)?.messages[1]?.approvals?.length,
    ),
  )
  const approval = service.snapshot().rooms.find((r) => r.id === runningId)?.messages[1]
    .approvals?.[0]
  assert(approval)
  await service.command({ type: 'new-room' })
  const draftId = service.snapshot().rooms[0].id
  for (let i = 0; i < 3; i++) await service.command({ type: 'new-room' })
  assert.equal(service.snapshot().rooms[0].id, draftId)
  assert.equal(service.snapshot().busyRoomId, runningId)
  assert.equal(service.snapshot().rooms.filter((r) => !r.messages.length).length, 1)
  await service.command({ type: 'delete-room', roomId: oldId })
  await assert.rejects(service.command({ type: 'delete-room', roomId: runningId }), /작업 중/)
  await assert.rejects(service.command({ type: 'select-agent', agentId: 'claude' }), /진행 중/)
  await assert.rejects(
    service.command({ type: 'send', roomId: draftId, text: 'second turn' }),
    /진행 중/,
  )
  await service.command({ type: 'resolve-approval', requestId: approval.id, optionId: 'yes' })
  await turn
  const finished = service.snapshot().rooms.find((r) => r.id === runningId)
  assert.equal(finished?.messages[1].status, 'complete')
  assert.equal(finished?.messages[1].text, '안녕하세요. **스트리밍 성공**')
  assert.equal(finished?.messages[1].approvals?.[0].status, 'approved')
  assert.equal(service.snapshot().busyRoomId, undefined)
  const saved = await new ChatStore(directory).load()
  assert.equal(saved.find((r) => r.id === runningId)?.messages[1].text, finished?.messages[1].text)
  assert.equal(
    saved.find((r) => r.id === draftId),
    undefined,
  )
})

test('new draft cannot reuse a running room while its first session is still being created', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-session-start-'))
  let release: (value: { sessionId: string }) => void = () => {}
  const session = new Promise<{ sessionId: string }>((resolve) => {
    release = resolve
  })
  const agent: ChatAgent = {
    initialize: async () => {},
    authStatus: async () => ({ type: 'authenticated' }),
    login: async () => {},
    logout: async () => {},
    newSession: () => session,
    loadSession: async (sessionId) => ({ sessionId }),
    setSessionConfig: async (sessionId) => ({ sessionId }),
    prompt: async () => 'end_turn',
    cancel: async () => {},
    dispose: () => {},
  }
  const service = new ChatService(
    new ChatStore(directory),
    () => agent,
    () => {},
  )
  t.after(async () => {
    await service.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await service.initialize()
  const runningId = service.snapshot().rooms[0].id
  const turn = service.command({ type: 'send', roomId: runningId, text: 'slow start' })
  await service.command({ type: 'new-room' })
  const draftId = service.snapshot().rooms[0].id
  assert.notEqual(draftId, runningId)
  assert(service.snapshot().rooms.some((r) => r.id === runningId))
  await service.command({ type: 'new-room' })
  assert.equal(service.snapshot().rooms[0].id, draftId)
  release({ sessionId: 'delayed-session' })
  await turn
  assert.equal(
    service.snapshot().rooms.find((r) => r.id === runningId)?.messages[0].text,
    'slow start',
  )
})

test('models are discovered before sending, changed through ACP, validated and restored from the agent session', async (t) => {
  const { start } = await setup(t)
  const service = await start()
  const roomId = service.snapshot().rooms[0].id
  await service.command({ type: 'prepare-room', roomId })
  let room = service.snapshot().rooms[0]
  assert.equal(room.messages.length, 0)
  assert.equal(room.model, 'test-model')
  assert.deepEqual(
    room.modelOptions?.map((item) => item.id),
    ['model', 'reasoning'],
  )
  assert.equal(room.modelOptions?.[0].options[1].group, 'Test provider')
  await service.command({
    type: 'set-session-config',
    roomId,
    configId: 'model',
    value: 'fast-model',
  })
  await service.command({
    type: 'set-session-config',
    roomId,
    configId: 'reasoning',
    value: 'high',
  })
  room = service.snapshot().rooms[0]
  assert.equal(room.model, 'fast-model')
  assert.equal(room.modelOptions?.[1].currentValue, 'high')
  await assert.rejects(
    service.command({ type: 'set-session-config', roomId, configId: 'model', value: 'invented' }),
    /선택할 수 없는/,
  )
  await assert.rejects(
    service.command({ type: 'set-session-config', roomId, configId: 'mode', value: 'full-access' }),
    /선택할 수 없는/,
  )
  await assert.rejects(
    service.command({
      type: 'set-session-config',
      roomId,
      configId: 'model',
      value: 'reject-model',
    }),
    /Model unavailable/,
  )
  assert.equal(service.snapshot().rooms[0].model, 'fast-model')
  assert.equal(service.snapshot().configuringRoomId, undefined)
  await service.command({ type: 'send', roomId, text: 'keep chosen model in a saved conversation' })
  await service.dispose()
  const restored = await start()
  await restored.command({ type: 'prepare-room', roomId })
  assert.equal(restored.snapshot().rooms[0].model, 'fast-model')
  assert.equal(restored.snapshot().rooms[0].modelOptions?.[1].currentValue, 'high')
  assert.equal(restored.snapshot().rooms[0].messages.length, 2)
})

test('agent config notifications update the selected model during a turn without entering the chat timeline', async (t) => {
  const { start } = await setup(t)
  const service = await start()
  const roomId = service.snapshot().rooms[0].id
  await service.command({ type: 'send', roomId, text: 'model-notification' })
  const room = service.snapshot().rooms[0]
  assert.equal(room.model, 'fast-model')
  assert.deepEqual(
    room.messages[1].activity?.map((item) => item.type),
    ['text'],
  )
})

test('restart restores the ACP session without duplicating replayed messages', async (t) => {
  const { start } = await setup(t)
  const first = await start()
  const id = first.snapshot().rooms[0].id
  await first.command({ type: 'send', roomId: id, text: 'hello' })
  await first.dispose()
  const second = await start()
  await second.command({ type: 'send', roomId: id, text: 'continue' })
  const messages = second.snapshot().rooms[0].messages
  assert.equal(messages.length, 4)
  assert.equal(messages[3].text, '안녕하세요. 복원 성공')
  assert.ok(messages.every((message) => !message.text.includes('OLD HISTORY')))
})

test('closing during a turn saves partial text as cancelled and is idempotent', async (t) => {
  const { start, directory } = await setup(t)
  const service = await start()
  const id = service.snapshot().rooms[0].id
  const prompt = service.command({ type: 'send', roomId: id, text: 'wait' })
  await until(() => Boolean(service.snapshot().rooms[0].messages[1]?.text))
  await service.dispose()
  await prompt
  await service.dispose()
  const disk = JSON.parse(await readFile(join(directory, 'chats.json'), 'utf8'))
  assert.equal(disk.rooms[0].messages[1].status, 'cancelled')
  assert.equal(disk.rooms[0].messages[1].text, '안녕하세요. ')
})

test('provider errors and crashed processes leave a recoverable state', async (t) => {
  const { start } = await setup(t)
  const service = await start()
  const id = service.snapshot().rooms[0].id
  await service.command({ type: 'send', roomId: id, text: 'error' })
  assert.equal(service.snapshot().rooms[0].messages[1].status, 'error')
  assert.equal(service.snapshot().busyRoomId, undefined)
  await service.command({ type: 'send', roomId: id, text: 'crash' })
  await until(() => service.snapshot().connection === 'error')
  assert.equal(service.snapshot().busyRoomId, undefined)
  await service.command({ type: 'connect' })
  assert.equal(service.snapshot().connection, 'signed-out')
  assert.equal(service.snapshot().error, undefined)
})

test('damaged history is preserved before starting a fresh history', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-history-test-'))
  try {
    await writeFile(join(directory, 'chats.json'), '{broken')
    await assert.rejects(new ChatStore(directory).load(), /원본/)
    assert.ok((await readdir(directory)).some((name) => name.startsWith('chats.damaged-')))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('agent switches isolate conversation history and prevent prompts entering a different agent room', async (t) => {
  const { start, directory } = await setup(t)
  const service = await start()
  const codexId = service.snapshot().rooms[0].id
  await service.command({ type: 'send', roomId: codexId, text: 'Codex question' })
  await service.command({ type: 'select-agent', agentId: 'claude' })
  assert.equal(service.snapshot().agentId, 'claude')
  await service.command({ type: 'login' })
  await service.command({ type: 'new-room' })
  const claudeId = service.snapshot().rooms[0].id
  await assert.rejects(
    service.command({ type: 'send', roomId: codexId, text: 'wrong room' }),
    /에이전트/,
  )
  await service.command({ type: 'send', roomId: claudeId, text: 'Claude question' })
  const rooms = new ChatStore(directory)
  const saved = await rooms.load()
  assert.deepEqual(
    saved.map((room) => room.agentId),
    ['claude', 'codex'],
  )
  assert.equal(saved.find((room) => room.id === codexId)?.messages[0].text, 'Codex question')
  assert.equal(saved.find((room) => room.id === claudeId)?.messages[0].text, 'Claude question')
})

test('new chat reuses one empty room across repeated clicks and agent changes', async (t) => {
  const { start } = await setup(t)
  const service = await start()
  const first = service.snapshot().rooms[0].id
  await service.command({ type: 'new-room' })
  assert.equal(service.snapshot().rooms[0].id, first)
  await service.command({ type: 'send', roomId: first, text: 'keep this conversation' })
  await service.command({ type: 'new-room' })
  const empty = service.snapshot().rooms[0].id
  await service.command({ type: 'prepare-room', roomId: empty })
  assert(service.snapshot().rooms[0].sessionId)
  for (let i = 0; i < 4; i++) await service.command({ type: 'new-room' })
  assert.equal(service.snapshot().rooms[0].id, empty)
  assert.equal(service.snapshot().rooms.filter((room) => !room.messages.length).length, 1)
  await service.command({ type: 'select-agent', agentId: 'claude' })
  await service.command({ type: 'login' })
  await service.command({ type: 'new-room' })
  const reused = service.snapshot().rooms[0]
  assert.equal(reused.id, empty)
  assert.equal(reused.agentId, 'claude')
  assert.equal(reused.sessionId, undefined)
  assert.equal(reused.model, undefined)
  assert.equal(reused.account, undefined)
  assert.equal(service.snapshot().rooms.length, 2)
  assert(service.snapshot().rooms.find((room) => room.id === first)?.messages.length)
})

test('restart removes legacy empty rooms without deleting populated history', async (t) => {
  const { start, directory } = await setup(t)
  const date = new Date().toISOString()
  const legacyRooms = [
    { id: 'empty-one', agentId: 'claude', title: '새 대화', updatedAt: date, messages: [] },
    {
      id: 'populated',
      agentId: 'codex',
      title: '보존할 대화',
      updatedAt: date,
      messages: [
        { id: 'message', role: 'user', text: 'keep', createdAt: date, status: 'complete' },
      ],
    },
    { id: 'empty-two', agentId: 'codex', title: '새 대화', updatedAt: date, messages: [] },
  ]
  await writeFile(join(directory, 'chats.json'), JSON.stringify({ version: 1, rooms: legacyRooms }))
  const service = await start()
  assert.deepEqual(
    service.snapshot().rooms.map((room) => room.id),
    ['populated'],
  )
  const disk = await new ChatStore(directory).load()
  assert.equal(disk.filter((room) => !room.messages.length).length, 0)
  assert.equal(disk.find((room) => room.id === 'populated')?.messages[0].text, 'keep')
})

test('unsent drafts are ephemeral, discarded on navigation, and never restored after restart', async (t) => {
  const { start, directory } = await setup(t)
  const service = await start()
  const first = service.snapshot().rooms[0].id
  assert.deepEqual(await new ChatStore(directory).load(), [])
  await service.command({ type: 'prepare-room', roomId: first })
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'chats.json'), 'utf8')).rooms, [])
  await service.command({ type: 'send', roomId: first, text: 'saved conversation' })
  await service.command({ type: 'new-room' })
  const draft = service.snapshot().rooms[0].id
  await service.command({ type: 'prepare-room', roomId: draft })
  await service.command({ type: 'select-room', roomId: first })
  assert.equal(
    service.snapshot().rooms.some((room) => room.id === draft),
    false,
  )
  assert.equal(service.snapshot().preparedRoomId, undefined)
  await service.command({ type: 'new-room' })
  const newDraft = service.snapshot().rooms[0].id
  assert.notEqual(newDraft, draft)
  await service.dispose()
  const restored = await start()
  assert.deepEqual(
    restored.snapshot().rooms.map((room) => room.id),
    [first],
  )
  assert.equal(restored.snapshot().rooms[0].messages[0].text, 'saved conversation')
})

test('removed-agent history is archived once while supported conversations remain readable', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-history-migration-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const date = new Date().toISOString()
  const base = {
    title: '이전 대화',
    updatedAt: date,
    messages: [
      {
        id: 'message',
        role: 'user',
        text: 'preserve history',
        createdAt: date,
        status: 'complete',
      },
    ],
  }
  await writeFile(
    join(directory, 'chats.json'),
    JSON.stringify({
      version: 1,
      rooms: [
        { ...base, id: 'removed', agentId: 'opencode' },
        { ...base, id: 'supported', agentId: 'codex' },
      ],
    }),
  )
  const rooms = await new ChatStore(directory).load()
  assert.deepEqual(
    rooms.map((room) => room.id),
    ['supported'],
  )
  const files = (await readdir(directory)).filter((name) => name.startsWith('chats.unsupported-'))
  assert.equal(files.length, 1)
  const archived = JSON.parse(await readFile(join(directory, files[0]), 'utf8'))
  assert.equal(archived.rooms[0].id, 'removed')
  assert.equal(archived.rooms[0].messages[0].text, 'preserve history')
  await new ChatStore(directory).load()
  assert.equal(
    (await readdir(directory)).filter((name) => name.startsWith('chats.unsupported-')).length,
    1,
  )
  assert.equal(
    (await readdir(directory)).some((name) => name.startsWith('chats.damaged-')),
    false,
  )
})

test('cancelled browser login returns to signed-out and permits a retry', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-browser-login-'))
  let attempts = 0,
    signedIn = false
  const makeAgent = (): ChatAgent => ({
    initialize: async () => {},
    authStatus: async () => ({ type: signedIn ? 'authenticated' : 'unauthenticated' }),
    login: async (signal) => {
      attempts++
      if (attempts === 1)
        await new Promise<void>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        )
      else signedIn = true
    },
    logout: async () => {},
    newSession: async () => ({ sessionId: 'test' }),
    loadSession: async (sessionId) => ({ sessionId }),
    setSessionConfig: async (sessionId) => ({ sessionId }),
    prompt: async () => 'end_turn',
    cancel: async () => {},
    dispose: () => {},
  })
  const service = new ChatService(new ChatStore(directory), makeAgent, () => {})
  t.after(async () => {
    await service.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  await service.initialize()
  const login = service.command({ type: 'login' })
  assert.equal(service.snapshot().connection, 'authenticating')
  await service.command({ type: 'cancel-login' })
  await login
  assert.equal(service.snapshot().connection, 'signed-out')
  assert.equal(service.snapshot().error, undefined)
  assert(service.snapshot().loginNotice)
  await service.command({ type: 'login' })
  assert.equal(service.snapshot().connection, 'ready')
})
