// Deterministic ACP peer: exercises the real stdio transport without an account or API usage.

import { realpathSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { Readable, Writable } from 'node:stream'
import { agent, ndJsonStream, PROTOCOL_VERSION, RequestError } from '@agentclientprotocol/sdk'

let signedIn = false
let finish
let loaded = false
let selectedModel = 'test-model'
let thought = 'low'
const configs = () => [
  {
    id: 'model',
    category: 'model',
    name: 'Model',
    type: 'select',
    currentValue: selectedModel,
    options: [
      {
        group: 'test-provider',
        name: 'Test provider',
        options: [
          { value: 'test-model', name: 'Test' },
          { value: 'fast-model', name: 'Fast' },
          { value: 'reject-model', name: 'Unavailable' },
        ],
      },
    ],
  },
  {
    id: 'reasoning',
    category: 'thought_level',
    name: 'Reasoning',
    type: 'select',
    currentValue: thought,
    options: [
      { value: 'low', name: 'Low' },
      { value: 'high', name: 'High' },
    ],
  },
  {
    id: 'mode',
    category: 'mode',
    name: 'Permissions',
    type: 'select',
    currentValue: 'read-only',
    options: [
      { value: 'read-only', name: 'Read only' },
      { value: 'full-access', name: 'Full access' },
    ],
  },
]
const peer = agent({ name: 'ATS test peer' })
  .onRequest('initialize', () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: { loadSession: true },
    authMethods: [{ id: 'chat-gpt', name: 'ChatGPT' }],
  }))
  .onRequest(
    'authentication/status',
    (params) => params,
    () =>
      signedIn ? { type: 'chat-gpt', email: 'test@example.invalid' } : { type: 'unauthenticated' },
  )
  .onRequest('authenticate', () => {
    signedIn = true
    return {}
  })
  .onRequest(
    'authentication/logout',
    (params) => params,
    () => {
      signedIn = false
      return {}
    },
  )
  .onRequest('session/new', ({ params }) => {
    if (!signedIn) throw RequestError.authRequired()
    if (
      realpathSync(params.cwd) !== process.cwd() ||
      process.env.INITIAL_AGENT_MODE !== 'read-only'
    )
      throw new Error('Unexpected workspace or mode')
    return {
      sessionId: 'test-session',
      configOptions: configs(),
    }
  })
  .onRequest('session/load', async ({ client, params }) => {
    loaded = true
    try {
      const saved = JSON.parse(await readFile('test-model.json', 'utf8'))
      selectedModel = saved.model
      thought = saved.thought
    } catch {}
    // ACP load replays history. The app must not append replayed chunks as a new answer.
    await client.notify('session/update', {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'OLD HISTORY' },
      },
    })
    return { configOptions: configs() }
  })
  .onRequest('session/set_config_option', async ({ client, params }) => {
    if (params.value === 'reject-model')
      throw RequestError.internalError(undefined, 'Model unavailable for this account')
    if (params.configId === 'model' && ['test-model', 'fast-model'].includes(params.value))
      selectedModel = params.value
    else if (params.configId === 'reasoning' && ['low', 'high'].includes(params.value))
      thought = params.value
    else throw RequestError.invalidParams()
    await writeFile('test-model.json', JSON.stringify({ model: selectedModel, thought }))
    await client.notify('session/update', {
      sessionId: params.sessionId,
      update: { sessionUpdate: 'config_option_update', configOptions: configs() },
    })
    return { configOptions: configs() }
  })
  .onRequest('session/set_mode', ({ params }) => {
    if (params.modeId !== 'read-only') throw new Error('Unexpected mode')
    return {}
  })
  .onRequest('session/prompt', async ({ client, params }) => {
    const text = params.prompt[0].text
    if (text.startsWith('<ats-context')) {
      // Echo the block layout so tests can verify app-attached context precedes the question.
      await client.notify('session/update', {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: `blocks=${params.prompt.length};context=${text.length};user=${params.prompt[1]?.text}`,
          },
        },
      })
      return { stopReason: 'end_turn' }
    }
    if (text === 'error') throw new Error('Simulated provider error')
    if (text === 'crash') process.exit(7)
    const notify = (update) =>
      client.notify('session/update', { sessionId: params.sessionId, update })
    if (text === 'model-notification') {
      selectedModel = 'fast-model'
      await notify({ sessionUpdate: 'config_option_update', configOptions: configs() })
    }
    await notify({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '안녕하세요. ' },
    })
    if (text === 'wait')
      return new Promise((resolve) => {
        finish = () => resolve({ stopReason: 'cancelled' })
      })
    if (text === 'workflow') {
      await notify({
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-failed',
        title: 'ats connection status --json',
        kind: 'execute',
        rawInput: { command: 'ats connection status --json', cwd: '/workspace' },
        status: 'pending',
      })
      await notify({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-failed',
        status: 'failed',
      })
      await notify({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '승인이 필요합니다. ' },
      })
      await notify({
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-1',
        title: 'ats connection status --json',
        kind: 'execute',
        rawInput: { command: 'ats connection status --json', cwd: '/workspace' },
        status: 'pending',
      })
    }
    if (text === 'permission' || text === 'workflow') {
      const answer = await client.request('session/request_permission', {
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: 'tool-1',
          title: text === 'workflow' ? 'ats connection status --json' : 'Test permission',
          kind: 'execute',
          rawInput: { command: 'ats connection status --json' },
        },
        options: [
          { optionId: 'yes', name: '한 번 허용', kind: 'allow_once' },
          { optionId: 'no', name: '거부', kind: 'reject_once' },
        ],
      })
      const allowed = answer.outcome.outcome === 'selected' && answer.outcome.optionId === 'yes'
      await notify({
        sessionUpdate: text === 'workflow' ? 'tool_call_update' : 'tool_call',
        toolCallId: 'tool-1',
        title: text === 'workflow' ? 'ats connection status --json' : 'Test permission',
        status: allowed ? 'completed' : 'failed',
      })
    }
    await notify({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: loaded ? '복원 성공' : '**스트리밍 성공**' },
    })
    return { stopReason: 'end_turn' }
  })
  .onNotification('session/cancel', () => {
    finish?.()
    finish = undefined
  })

peer.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
