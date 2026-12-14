import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { catalogSlot } from '../src/main/catalog-schedule.ts'
import { StockCache } from '../src/main/stock-cache.ts'

const at = (time: string) => Date.parse(`2026-11-16T${time}:00+09:00`)
test('catalog schedule uses Korea premarket and hourly weekday slots, including wake-up catchup', () => {
  assert.equal(catalogSlot(at('07:49')), undefined)
  assert.equal(catalogSlot(at('07:50')), '2026-11-16:pre')
  assert.equal(catalogSlot(at('08:00')), '2026-11-16:8')
  assert.equal(catalogSlot(at('08:59')), '2026-11-16:8')
  assert.equal(catalogSlot(at('13:24')), '2026-11-16:13')
  assert.equal(catalogSlot(at('23:59')), '2026-11-16:19')
  assert.equal(catalogSlot(Date.parse('2026-11-14T10:00:00+09:00')), undefined)
})

test('startup rediscovers a saved universe; hourly discovery stays independent and adds new listings', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ats-catalog-'))
  let now = at('07:40'),
    discoveries = 0,
    polls = 0,
    listed = false
  let release: (() => void) | undefined
  let block = false
  let fail = false
  const stock = (code: string) => ({
    itemCode: code,
    stockName: code,
    closePriceRaw: '100',
    localTradedAt: new Date(now).toISOString(),
  })
  const fetcher: typeof fetch = async (input) => {
    const url = String(input)
    if (url.includes('polling.finance')) {
      polls++
      return Response.json({ datas: url.split('/').at(-1)?.split(',').map(stock) })
    }
    if (url.includes('/KOSPI')) {
      discoveries++
      if (fail) return new Response('', { status: 500 })
      if (block)
        await new Promise<void>((resolve) => {
          release = resolve
        })
    }
    const rows = [stock('005930'), ...(listed ? [stock('009150')] : [])]
    return Response.json({ stocks: rows, totalCount: rows.length })
  }
  let cache = new StockCache(
    directory,
    () => {},
    fetcher,
    () => now,
    { retries: 0 },
  )
  const settle = async (predicate: () => boolean) => {
    for (let i = 0; i < 100 && !predicate(); i++)
      await new Promise((resolve) => setTimeout(resolve, 2))
    assert.ok(predicate())
  }
  try {
    await cache.initialize(false)
    await cache.refresh()
    assert.equal(discoveries, 1)
    await cache.dispose()
    cache = new StockCache(
      directory,
      () => {},
      fetcher,
      () => now,
      { retries: 0 },
    )
    await cache.initialize(false)
    await cache.refresh()
    await settle(() => discoveries === 2)
    now = at('07:50')
    block = true
    await cache.refresh()
    await settle(() => Boolean(release))
    const before = polls
    await cache.refresh()
    assert.equal(polls, before + 1)
    assert.equal(discoveries, 3)
    listed = true
    block = false
    release?.()
    await settle(() => cache.snapshot().symbols.some((row) => row.code === '009150'))
    await cache.refresh()
    assert.equal(cache.quote('009150').quote?.price, 100)
    fail = true
    now = at('08:00')
    await cache.refresh()
    await settle(() => Boolean(cache.snapshot().error?.includes('목록')))
    assert.equal(discoveries, 4)
    await cache.refresh()
    assert.equal(discoveries, 4)
    assert.equal(cache.snapshot().count, 2)
    fail = false
    now = at('08:01')
    await cache.refresh()
    await settle(() => discoveries === 5 && !cache.snapshot().error)
  } finally {
    release?.()
    await cache.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})
