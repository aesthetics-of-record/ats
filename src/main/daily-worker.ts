import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { type DailyBar, parseDailyQuery } from '../shared/daily-bars.ts'
import { DailyStore } from './daily-store.ts'
import { DailySync } from './daily-sync.ts'

if (!parentPort) throw new Error('일봉 작업 스레드가 필요합니다.')
const port = parentPort
mkdirSync(workerData.directory, { recursive: true, mode: 0o700 })
const store = new DailyStore(join(workerData.directory, 'daily.sqlite'))
const sync = new DailySync(store, undefined, undefined, (state) => port.postMessage({ state }))
port.on(
  'message',
  async (message: {
    id?: number
    type: string
    codes?: string[]
    enabled?: boolean
    rows?: DailyBar[]
    query?: unknown
  }) => {
    try {
      if (message.type === 'configure')
        sync.configure(message.codes ?? [], Boolean(message.enabled))
      else if (message.type === 'quotes') {
        store.saveCurrent(message.rows ?? [], Date.now())
        port.postMessage({ quotesSaved: true })
      } else if (message.type === 'query') {
        const query = parseDailyQuery(message.query)
        if (query.kind === 'prepare') sync.prioritize(query.code ?? '')
        const result =
          query.kind === 'universe'
            ? store.readUniverse(query, sync.universeCodes(), sync.snapshot(), Date.now())
            : store.read(
                query.kind === 'prepare'
                  ? { kind: 'history', code: query.code, series: query.series }
                  : query,
                sync.snapshot(),
                Date.now(),
              )
        if (query.kind === 'prepare') {
          result.cacheOnly = false
          if (!sync.universeCodes().includes(query.code ?? ''))
            result.readiness = { state: 'unknown' }
        }
        port.postMessage({ id: message.id, result })
      } else if (message.type === 'close') {
        await sync.close()
        store.close()
        port.postMessage({ id: message.id, result: true })
        port.close()
      }
    } catch (error) {
      port.postMessage({
        id: message.id,
        error: error instanceof Error ? error.message : '일봉 저장 오류입니다.',
        ...(message.type === 'quotes' ? { quotesSaved: true } : {}),
      })
    }
  },
)
