import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk'
import { CodexAgent } from '../src/main/acp.ts'
import { ApprovalManager } from '../src/main/approvals.ts'
import { ChatService } from '../src/main/chat-service.ts'
import { ChatStore } from '../src/main/chat-store.ts'
import type { ChatMessage } from '../src/shared/desktop.ts'

const request: RequestPermissionRequest = {
  sessionId: 'session',
  toolCall: {
    toolCallId: 'call',
    title: '승인처럼 보이는 제목',
    kind: 'execute',
    rawInput: { command: 'ats connection status --json' },
    locations: [{ path: '/workspace/with spaces/file.txt' }],
  },
  options: [
    { optionId: 'deny', kind: 'reject_once', name: 'Approve (misleading label)' },
    { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
    { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
  ],
}
function message(): ChatMessage {
  return {
    id: 'message',
    role: 'assistant',
    text: '',
    createdAt: new Date().toISOString(),
    status: 'streaming',
  }
}

test('manual approval remains pending and validates the exact request and offered option', async () => {
  const manager = new ApprovalManager(() => {})
  const item = message()
  const result = manager.request(request, new AbortController().signal, item)
  const approval = item.approvals?.[0]
  assert.ok(approval)
  assert.equal(approval.status, 'pending')
  assert.match(approval.input, /ats connection status/)
  assert.equal(approval.paths[0], '/workspace/with spaces/file.txt')
  assert.throws(() => manager.respond('wrong-request', 'once'), /취소된/)
  assert.throws(() => manager.respond(approval.id, 'always'), /없는 승인/)
  manager.respond(approval.id, 'once')
  assert.deepEqual(await result, { outcome: { outcome: 'selected', optionId: 'once' } })
  assert.equal(approval.status, 'approved')
  assert.equal(approval.automatic, false)
  assert.throws(() => manager.respond(approval.id, 'once'), /이미 처리/)
})

test('auto approval uses the once-kind and manual mode applies again to subsequent requests', async () => {
  const manager = new ApprovalManager(() => {})
  manager.setMode('auto')
  const first = message()
  assert.deepEqual(await manager.request(request, new AbortController().signal, first), {
    outcome: { outcome: 'selected', optionId: 'once' },
  })
  assert.equal(first.approvals?.[0].automatic, true)
  manager.setMode('manual')
  const second = message()
  const result = manager.request(request, new AbortController().signal, second)
  const approval = second.approvals?.[0]
  assert.ok(approval)
  assert.equal(approval.status, 'pending')
  manager.respond(approval.id, 'deny')
  assert.deepEqual(await result, { outcome: { outcome: 'selected', optionId: 'deny' } })
  assert.equal(approval.status, 'rejected')
})

test('changing to auto resolves queued requests; cancellation and abort never approve', async () => {
  const manager = new ApprovalManager(() => {})
  const first = message()
  const automatic = manager.request(request, new AbortController().signal, first)
  manager.setMode('auto')
  assert.deepEqual(await automatic, { outcome: { outcome: 'selected', optionId: 'once' } })
  assert.equal(first.approvals?.[0].automatic, true)
  manager.setMode('manual')
  const abortedMessage = message()
  const controller = new AbortController()
  const aborted = manager.request(request, controller.signal, abortedMessage)
  controller.abort()
  assert.deepEqual(await aborted, { outcome: { outcome: 'cancelled' } })
  assert.equal(abortedMessage.approvals?.[0].status, 'cancelled')
  const cancelledMessage = message()
  const cancelled = manager.request(request, new AbortController().signal, cancelledMessage)
  manager.cancelAll()
  assert.deepEqual(await cancelled, { outcome: { outcome: 'cancelled' } })
  assert.equal(cancelledMessage.approvals?.[0].status, 'cancelled')
})

test('session decisions do not fall through to remembered grants or already aborted requests', async () => {
  const manager = new ApprovalManager(() => {})
  manager.setMode('auto')
  const onlyRemembered = message()
  assert.deepEqual(
    await manager.request(
      { ...request, options: request.options.filter((option) => option.kind === 'allow_always') },
      new AbortController().signal,
      onlyRemembered,
    ),
    { outcome: { outcome: 'cancelled' } },
  )
  const controller = new AbortController()
  controller.abort()
  const noPrompt = message()
  assert.deepEqual(await manager.request(request, controller.signal, noPrompt), {
    outcome: { outcome: 'cancelled' },
  })
  assert.equal(noPrompt.approvals, undefined)
})

async function until(predicate: () => boolean) {
  const deadline = Date.now() + 5000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out')
    await delay(10)
  }
}
const fixture = fileURLToPath(new URL('./fixtures/acp-agent.mjs', import.meta.url))
async function setup(t: import('node:test').TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'ats-approval-test-'))
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const services: ChatService[] = []
  t.after(async () => {
    for (const service of services) await service.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  async function start() {
    const service = new ChatService(
      new ChatStore(directory),
      (callbacks) =>
        new CodexAgent(directory, workspace, callbacks, {
          executable: process.execPath,
          args: [fixture],
        }),
      () => {},
    )
    services.push(service)
    await service.initialize()
    await service.command({ type: 'login' })
    return service
  }
  return { start, directory }
}

test('ACP manual approval is tied to the active message, persists its result and survives renderer-style snapshots', async (t) => {
  const { start, directory } = await setup(t)
  const service = await start()
  const roomId = service.snapshot().rooms[0].id
  const turn = service.command({ type: 'send', roomId, text: 'permission' })
  await until(() => Boolean(service.snapshot().rooms[0].messages[1]?.approvals?.length))
  const approval = service.snapshot().rooms[0].messages[1].approvals?.[0]
  assert.ok(approval)
  assert.equal(service.snapshot().busyRoomId, roomId)
  await service.command({ type: 'resolve-approval', requestId: approval.id, optionId: 'yes' })
  await turn
  assert.equal(service.snapshot().rooms[0].messages[1].tools?.[0].status, 'completed')
  const disk = JSON.parse(await readFile(join(directory, 'chats.json'), 'utf8'))
  assert.equal(disk.rooms[0].messages[1].approvals[0].status, 'approved')
})

test('approval mode persists, applies during a pending turn and can return to manual', async (t) => {
  const { start } = await setup(t)
  const service = await start()
  const roomId = service.snapshot().rooms[0].id
  const turn = service.command({ type: 'send', roomId, text: 'permission' })
  await until(() => Boolean(service.snapshot().rooms[0].messages[1]?.approvals?.length))
  await service.command({ type: 'approval-mode', mode: 'auto' })
  await turn
  assert.equal(service.snapshot().rooms[0].messages[1].approvals?.[0].automatic, true)
  await service.dispose()
  const restored = await start()
  assert.equal(restored.snapshot().approvalMode, 'auto')
  await restored.command({ type: 'send', roomId, text: 'permission' })
  assert.equal(restored.snapshot().rooms[0].messages.at(-1)?.approvals?.[0].status, 'approved')
  await restored.command({ type: 'approval-mode', mode: 'manual' })
  assert.equal(restored.snapshot().approvalMode, 'manual')
})

test('ACP stream order survives approval, partial tool updates, persistence and restart', async (t) => {
  const { start, directory } = await setup(t)
  const service = await start()
  const roomId = service.snapshot().rooms[0].id
  const turn = service.command({ type: 'send', roomId, text: 'workflow' })
  await until(() => Boolean(service.snapshot().rooms[0].messages[1]?.approvals?.length))
  const waiting = service.snapshot().rooms[0].messages[1]
  assert.deepEqual(
    waiting.activity?.map((event) => event.type),
    ['text', 'tool', 'text', 'tool', 'approval'],
  )
  assert.equal(waiting.text.includes('스트리밍 성공'), false)
  const approval = waiting.approvals?.[0]
  assert.ok(approval)
  await service.command({ type: 'resolve-approval', requestId: approval.id, optionId: 'yes' })
  await turn
  const completed = service.snapshot().rooms[0].messages[1]
  assert.deepEqual(
    completed.activity?.map((event) => event.type),
    ['text', 'tool', 'text', 'tool', 'approval', 'text'],
  )
  assert.equal(completed.tools?.length, 2)
  assert.equal(completed.tools?.[1].status, 'completed')
  await service.dispose()
  const restored = await new ChatStore(directory).load()
  assert.deepEqual(restored[0].messages[1].activity, completed.activity)
})

test('cancelling or disconnecting a pending approval releases the turn and cannot authorize stale clicks', async (t) => {
  const { start } = await setup(t)
  const service = await start()
  const roomId = service.snapshot().rooms[0].id
  const turn = service.command({ type: 'send', roomId, text: 'permission' })
  await until(() => Boolean(service.snapshot().rooms[0].messages[1]?.approvals?.length))
  const approval = service.snapshot().rooms[0].messages[1].approvals?.[0]
  assert.ok(approval)
  await service.command({ type: 'cancel' })
  await turn
  assert.equal(service.snapshot().busyRoomId, undefined)
  assert.equal(service.snapshot().rooms[0].messages[1].status, 'cancelled')
  assert.equal(service.snapshot().rooms[0].messages[1].approvals?.[0].status, 'cancelled')
  await assert.rejects(
    service.command({ type: 'resolve-approval', requestId: approval.id, optionId: 'yes' }),
    /이미/,
  )
})

test('restored pending approvals become cancelled instead of authorizable history', async (t) => {
  const { directory } = await setup(t)
  const item = message()
  const manager = new ApprovalManager(() => {})
  const result = manager.request(request, new AbortController().signal, item)
  await writeFile(
    join(directory, 'chats.json'),
    JSON.stringify({
      version: 1,
      rooms: [{ id: 'room', title: 'test', updatedAt: new Date().toISOString(), messages: [item] }],
    }),
  )
  manager.cancelAll()
  await result
  const rooms = await new ChatStore(directory).load()
  assert.equal(rooms[0].messages[0].status, 'cancelled')
  assert.equal(rooms[0].messages[0].approvals?.[0].status, 'cancelled')
})
