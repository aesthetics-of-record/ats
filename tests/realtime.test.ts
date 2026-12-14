import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { RealtimeMarket } from '../src/main/broker/realtime.ts'
import {
  decodeBook,
  decodeTrade,
  type LiveMarketState,
  liveKey,
  parseLiveSelection,
} from '../src/shared/realtime.ts'

class FakeSocket {
  readyState = 1
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  sent: Record<string, unknown>[] = []
  send(value: string) {
    this.sent.push(JSON.parse(value))
  }
  close() {
    this.readyState = 3
  }
  receive(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) })
  }
}
function harness() {
  const sockets: FakeSocket[] = []
  const updates: { owner: number; state: LiveMarketState }[] = []
  const renewals: boolean[] = []
  const market = new RealtimeMarket(
    async (renew) => {
      renewals.push(renew)
      return 'private-test-token'
    },
    (owner, state) => updates.push({ owner, state }),
    (url) => {
      assert.equal(url, 'wss://api.kiwoom.com:10000/api/dostk/websocket')
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket as unknown as WebSocket
    },
  )
  return { market, sockets, updates, renewals }
}
const selection = { symbol: '005930', venue: 'SOR' } as const
async function login(socket: FakeSocket) {
  socket.onopen?.()
  socket.receive({ trnm: 'LOGIN', return_code: 0 })
  await delay(250)
}
test('realtime FIDs map all twenty levels and preserve individual signed trade quantities', () => {
  const values: Record<string, string> = { '21': '093001', '121': '500', '125': '600' }
  for (let n = 1; n <= 10; n++) {
    values[40 + n] = String(71000 + n * 100)
    values[50 + n] = String(71000 - n * 100)
    values[60 + n] = String(n)
    values[70 + n] = String(n + 10)
  }
  const book = decodeBook(values)
  assert.equal(book.sel_2th_pre_bid, '71200')
  assert.equal(book.buy_3th_pre_req, '13')
  assert.equal(book.sel_10th_pre_req, '10')
  assert.equal(book.buy_fpr_bid, '70900')
  assert.equal(Object.keys(book).length, 43)
  assert.equal(decodeTrade({ '10': '-71000', '15': '-125', '20': '093001' }, 1)?.quantity, '125')
  assert.equal(decodeTrade({ '10': '-71000', '15': '+125', '20': '093001' }, 2)?.direction, 'buy')
  assert.equal(decodeTrade({ '10': '1', '15': '0', '20': '093001' }, 3), undefined)
  assert.equal(liveKey(selection), '005930_AL')
  assert.throws(() => parseLiveSelection({ symbol: '005930_AL', venue: 'SOR' }))
})
test('one socket shares subscriptions, echoes ping, batches updates and excludes old symbols', async (t) => {
  const h = harness()
  t.after(() => h.market.dispose())
  h.market.subscribe(1, selection)
  h.market.subscribe(2, selection)
  await delay(0)
  assert.equal(h.sockets.length, 1)
  const socket = h.sockets[0]
  await login(socket)
  assert.deepEqual(socket.sent[0], { trnm: 'LOGIN', token: 'private-test-token' })
  assert.deepEqual(socket.sent[1], {
    trnm: 'REG',
    grp_no: '1',
    refresh: '1',
    data: [{ item: ['005930_AL'], type: ['0D', '0B'] }],
  })
  socket.receive({ trnm: 'PING' })
  assert.deepEqual(socket.sent.at(-1), { trnm: 'PING' })
  const before = h.updates.length
  socket.receive({
    trnm: 'REAL',
    data: [{ type: '0D', item: '005930_AL', values: { '41': '71100', '61': '3', '21': '093000' } }],
  })
  for (let n = 0; n < 105; n++)
    socket.receive({
      trnm: 'REAL',
      data: [
        { type: '0B', item: '005930_AL', values: { '10': '71000', '15': '+10', '20': '093000' } },
      ],
    })
  await delay(70)
  assert.equal(h.updates.length - before, 2)
  assert.equal(h.updates.at(-1)?.state.trades.length, 100)
  assert.equal(h.updates.at(-1)?.state.book?.sel_fpr_bid, '71100')
  h.market.subscribe(1, { symbol: '000660', venue: 'KRX' })
  h.market.subscribe(2, null)
  await delay(250)
  assert.ok(socket.sent.some((packet) => packet.trnm === 'REMOVE'))
  socket.receive({
    trnm: 'REAL',
    data: [{ type: '0B', item: '005930_AL', values: { '10': '1', '15': '+1', '20': '093001' } }],
  })
  await delay(70)
  assert.equal(h.updates.at(-1)?.state.key, '000660')
  assert.equal(h.updates.at(-1)?.state.status, 'connected')
  assert.equal(h.updates.at(-1)?.state.trades.length, 0)
  h.market.subscribe(1, null)
  assert.equal(socket.readyState, 3)
})
test('disconnect reconnects and resubscribes without treating old books as fresh; credential reset drops old messages', async (t) => {
  const h = harness()
  t.after(() => h.market.dispose())
  h.market.subscribe(1, selection)
  await delay(0)
  await login(h.sockets[0])
  const oldMessage = h.sockets[0].onmessage
  h.sockets[0].onclose?.()
  assert.equal(h.updates.at(-1)?.state.status, 'reconnecting')
  await delay(1050)
  assert.equal(h.sockets.length, 2)
  await login(h.sockets[1])
  assert.equal(h.updates.at(-1)?.state.book, undefined)
  assert.equal(h.updates.at(-1)?.state.gap, true)
  assert.ok(h.sockets[1].sent.some((message) => message.trnm === 'REG'))
  h.market.reset(false)
  oldMessage?.({
    data: JSON.stringify({
      trnm: 'REAL',
      data: [{ type: '0D', item: '005930_AL', values: { '41': '999999' } }],
    }),
  })
  await delay(70)
  assert.equal(h.updates.at(-1)?.state.book, undefined)
})

test('expired websocket authentication renews once; permanent registration rejection does not loop', async (t) => {
  const h = harness()
  t.after(() => h.market.dispose())
  h.market.subscribe(1, selection)
  await delay(0)
  h.sockets[0].onopen?.()
  h.sockets[0].receive({ trnm: 'LOGIN', return_code: 8005 })
  await delay(1050)
  assert.deepEqual(h.renewals, [false, true])
  await login(h.sockets[1])
  h.sockets[1].receive({ trnm: 'REG', return_code: 1901 })
  assert.equal(h.updates.at(-1)?.state.status, 'error')
  await delay(1100)
  assert.equal(h.sockets.length, 2)
  assert.ok(h.updates.every((update) => !JSON.stringify(update).includes('private-test-token')))
})
