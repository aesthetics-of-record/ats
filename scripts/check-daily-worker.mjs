import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const directory = await mkdtemp(join(tmpdir(), 'ats-electron-daily-'))
const worker = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL('../out/main/daily-worker.js', import.meta.url))
const fixture = join(directory, 'fixture.cjs')
await writeFile(
  fixture,
  `
const { app } = require('electron')
const { Worker } = require('node:worker_threads')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
app.setPath('userData', ${JSON.stringify(join(directory, 'profile'))})
app.whenReady().then(async () => {
  const worker = new Worker(pathToFileURL(${JSON.stringify(worker)}), { workerData: { directory: ${JSON.stringify(directory)} } })
  let id = 0
  const rpc = (type, extra = {}) => new Promise((resolve,reject) => {
    const request = ++id
    const timer = setTimeout(() => reject(new Error('worker timed out')), 10000)
    const receive = message => { if(message.id !== request) return; clearTimeout(timer); worker.off('message',receive); message.error ? reject(new Error(message.error)) : resolve(message.result) }
    worker.on('message',receive)
    worker.once('error',reject)
    worker.postMessage({type,id:request,...extra})
  })
  // No network: the historical symbol list stays empty and collection stays disabled.
  worker.postMessage({ type:'configure', codes:[], enabled:false })
  assert.equal((await rpc('query',{query:{kind:'status'}})).status.enabled,false)
  const prepare = await rpc('query',{query:{kind:'prepare',code:'005930'}})
  assert.equal(prepare.cacheOnly,false)
  assert.equal(prepare.readiness.state,'unknown')
  const universe = await rpc('query',{query:{kind:'universe'}})
  assert.equal(universe.universe.complete,false)
  assert.equal(universe.universe.analysisReady,false)
  assert.deepEqual(universe.data,[])
  const now = Date.now()
  const date = new Date(now + 9 * 3600000).toISOString().slice(0,10).replaceAll('-','')
  worker.postMessage({type:'quotes',rows:[{code:'005930',date,open:100,high:110,low:90,close:105,volume:1000,tradeValue:100000,series:'KRX_NXT',closeMethod:'latest-venue',adjustment:'unadjusted',provisional:true,quoteAt:new Date(now).toISOString(),collectedAt:new Date(now).toISOString()}]})
  const result = await rpc('query',{query:{kind:'today'}})
  assert.equal(result.data[0].tradeValue,100000)
  await rpc('close')
  await worker.terminate()
  console.log('Electron daily worker: SQLite, query, rollover schema and shutdown passed')
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
`,
)
const environment = { ...process.env }
delete environment.ELECTRON_RUN_AS_NODE
try {
  const code = await new Promise((resolve, reject) => {
    const child = spawn(electron, [fixture], { env: environment, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', resolve)
  })
  process.exitCode = code ?? 1
} finally {
  await rm(directory, { recursive: true, force: true })
}
