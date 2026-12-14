import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activityBlocks, groupToolAttempts } from '../src/shared/chat-activity.ts'
import type { ChatMessage } from '../src/shared/desktop.ts'

const message = (): ChatMessage => ({
  id: 'message',
  role: 'assistant',
  text: '설명최종 답변',
  createdAt: '2026-11-10',
  status: 'complete',
  tools: [
    { id: 'failed', title: 'ats stock info 005930 --json', status: 'failed' },
    { id: 'retry', title: 'ats stock info 005930 --json', status: 'completed' },
  ],
  approvals: [
    {
      id: 'approval',
      toolCallId: 'retry',
      title: 'ats stock info 005930 --json',
      input: 'ats stock info 005930 --json',
      paths: [],
      options: [],
      status: 'approved',
      automatic: true,
      createdAt: '2026-11-10',
    },
  ],
})
test('text, tools, approval and final answer retain their stream order without duplicate tool updates', () => {
  const item = message()
  item.activity = [
    { type: 'text', text: '설명' },
    { type: 'tool', id: 'failed' },
    { type: 'approval', id: 'approval' },
    { type: 'tool', id: 'retry' },
    { type: 'tool', id: 'retry' },
    { type: 'text', text: '최종 답변' },
  ]
  const blocks = activityBlocks(item)
  assert.deepEqual(
    blocks.map((block) => block.type),
    ['text', 'work', 'text'],
  )
  assert.equal(blocks[2].type === 'text' && blocks[2].text, '최종 답변')
  const work = blocks[1]
  assert.equal(work.type, 'work')
  if (work.type !== 'work') return
  assert.deepEqual(
    work.events.map((event) => event.type),
    ['tool', 'approval', 'tool'],
  )
  assert.equal(work.tools.length, 2)
  assert.equal(groupToolAttempts(work.tools).length, 1)
  assert.equal(work.legacy, false)
})
test('legacy history keeps all attempts, associates approvals with their retry, and places work before the answer', () => {
  const blocks = activityBlocks(message())
  assert.deepEqual(
    blocks.map((block) => block.type),
    ['work', 'text'],
  )
  const work = blocks[0]
  if (work.type !== 'work') throw new Error('Missing work')
  assert.equal(work.legacy, true)
  assert.deepEqual(
    work.events.map((event) => ('id' in event ? event.id : '')),
    ['failed', 'approval', 'retry'],
  )
  assert.equal(groupToolAttempts(work.tools)[0].attempts.length, 2)
})
test('task counts distinguish three commands from six executions without merging generic titles or different directories', () => {
  const commands = [
    'ats symbols search 삼성전자 --json',
    'ats stock info 005930 --json',
    'ats stock orderbook 005930 --json',
  ]
  const tools = commands.flatMap((title, index) => [
    { id: `${index}-1`, title, status: 'failed' },
    { id: `${index}-2`, title, status: 'completed' },
  ])
  assert.equal(tools.length, 6)
  assert.equal(groupToolAttempts(tools).length, 3)
  const different = [
    { id: '1', title: 'Execute', status: 'completed', input: { command: 'pwd', cwd: '/a' } },
    { id: '2', title: 'Execute', status: 'completed', input: { command: 'pwd', cwd: '/b' } },
    { id: '3', title: 'Execute', status: 'completed' },
    { id: '4', title: 'Execute', status: 'completed' },
  ]
  assert.equal(groupToolAttempts(different).length, 4)
})
