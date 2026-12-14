#!/usr/bin/env node
'use strict'

// Dependency-free CLI: runs with Node or the Electron runtime shipped with ATS.
const fs = require('node:fs/promises')
const path = require('node:path')
const { parseApiArgs } = require('./api.mjs')

const HELP = `ATS — 키움증권 CLI

  ats connection status [--json]
  ats symbols search <종목명·코드> [--limit 20] [--json]
  ats symbols sync [--json]
  ats market quotes <종목명·코드> [종목명·코드 ...] [--json]
  ats market fundamentals <종목명·코드> [종목명·코드 ...] [--json]
  ats market status [--json]
  ats market daily <종목코드> [--series KRX|NXT|KRX_NXT] [--from YYYYMMDD] [--to YYYYMMDD] [--limit 3000] [--json]
  ats market today [종목코드] [--series KRX|KRX_NXT] [--json]
  ats market observed <종목코드> [--from YYYYMMDD] [--to YYYYMMDD] [--series KRX|KRX_NXT] [--json]
  ats market daily-status [--json]
  ats market daily-prepare <종목코드> [--series KRX|NXT|KRX_NXT] [--json]
  ats market daily-universe [--series KRX|NXT|KRX_NXT] [--allow-partial | --wait-seconds 120] [--json]
  ats market global [--json]
  ats watchlist context [--mode watchlist|general] [--json]
  ats watchlist minutes <종목코드> [--series KRX|NXT|KRX_NXT] [--days 1] [--interval 1|3|5|15] [--limit 1000] [--json]
  ats stock info <종목코드> [--venue KRX|NXT|SOR] [--json]
  ats stock orderbook <종목코드> [--venue KRX|NXT|SOR] [--json]
  ats account daily-returns --date YYYYMMDD [--json]
  ats api list|search|describe|call|order ... (ats api --help)

ATS 데스크톱 앱을 실행하고 설정 → 증권사에서 키를 연결하세요.
market quotes는 키 없이 네이버 로컬 캐시를 조회합니다(최대 200종목, 종목명은 정확히 입력).
현재가·등락률·거래량·거래대금·시가총액 비교용이며 실시간 주문 가격이 아닙니다.
종목 검색: 코스피·코스닥·ETF. 가격·금액·수익률은 원본 문자열을 유지합니다.
실전계좌 전용입니다. api order는 미리보기 후 --request-id와 --confirm으로 실제 전송합니다.
출력: --json은 한 줄 JSON, 기본값은 들여쓰기 JSON. 오류는 ok:false와 종료 코드 1.
`

function inputError(message) {
  const error = new Error(message)
  error.code = 'INVALID_INPUT'
  return error
}

function parseArgs(args) {
  if (args[0] === 'api') return parseApiArgs(args.slice(1))
  if (!args.length || args.includes('--help') || args.includes('-h')) return { help: true }
  const positional = []
  const flags = {}
  for (let index = 0; index < args.length; index++) {
    const item = args[index]
    if (item === '--allow-partial') {
      if (flags[item]) throw inputError('중복 옵션입니다.')
      flags[item] = true
      continue
    }
    if (item === '--json') {
      flags.json = true
      continue
    }
    if (item.startsWith('--')) {
      if (
        ![
          '--limit',
          '--venue',
          '--date',
          '--from',
          '--to',
          '--series',
          '--wait-seconds',
          '--mode',
          '--days',
          '--interval',
        ].includes(item) ||
        !args[index + 1] ||
        args[index + 1].startsWith('--') ||
        flags[item] !== undefined
      )
        throw inputError(`옵션을 확인하세요: ${item}`)
      flags[item] = args[++index]
    } else positional.push(item)
  }
  const [group, command, value, ...extra] = positional
  if (group === 'market' && command === 'status') {
    if (positional.length !== 2 || Object.keys(flags).some((key) => key !== 'json'))
      throw inputError('ats market status --json')
    return { collection: {}, json: Boolean(flags.json) }
  }
  if (group === 'market' && ['quotes', 'fundamentals'].includes(command)) {
    const symbols = positional.slice(2)
    if (
      !symbols.length ||
      symbols.length > 200 ||
      symbols.some((item) => !item.trim() || item.length > 100 || /\p{Cc}/u.test(item)) ||
      Object.keys(flags).some((key) => key !== 'json')
    )
      throw inputError('ats market quotes <종목명·코드> ... --json: 1~200종목을 입력하세요.')
    return {
      market: { symbols },
      ...(command === 'fundamentals' ? { fundamentals: true } : {}),
      json: Boolean(flags.json),
    }
  }
  if (extra.length) throw inputError('인자가 너무 많습니다. ats --help를 확인하세요.')
  if (group === 'market' && command === 'global') {
    if (value !== undefined || Object.keys(flags).some((key) => key !== 'json'))
      throw inputError('ats market global --json')
    return { route: 'market/global', body: {}, json: Boolean(flags.json) }
  }
  if (group === 'watchlist' && command === 'context') {
    const mode = flags['--mode'] ?? 'watchlist'
    if (
      value !== undefined ||
      Object.keys(flags).some((key) => !['json', '--mode'].includes(key)) ||
      !['watchlist', 'general'].includes(mode)
    )
      throw inputError('ats watchlist context [--mode watchlist|general] --json')
    return { route: 'watchlist/context', body: { mode }, json: Boolean(flags.json) }
  }
  if (group === 'watchlist' && command === 'minutes') {
    const limit = flags['--limit'] === undefined ? 1000 : Number(flags['--limit'])
    const days = flags['--days'] === undefined ? 1 : Number(flags['--days'])
    const interval = flags['--interval'] === undefined ? 1 : Number(flags['--interval'])
    if (
      !value ||
      !/^[a-z0-9]{6}$/i.test(value) ||
      Object.keys(flags).some(
        (key) => !['json', '--series', '--limit', '--days', '--interval'].includes(key),
      ) ||
      ![1, 3, 5, 15].includes(interval) ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > 31 ||
      (flags['--series'] && !['KRX', 'NXT', 'KRX_NXT'].includes(flags['--series'])) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 2000
    )
      throw inputError(
        'ats watchlist minutes <종목코드> [--series KRX|NXT|KRX_NXT] [--days 1~31] [--interval 1|3|5|15] [--limit 1~2000] --json',
      )
    return {
      route: 'watchlist/minutes',
      body: {
        code: value.toUpperCase(),
        series: flags['--series'] ?? 'KRX_NXT',
        limit,
        days,
        interval,
      },
      json: Boolean(flags.json),
    }
  }
  if (group === 'market' && ['daily-prepare', 'daily-universe'].includes(command)) {
    const prepare = command === 'daily-prepare'
    const allowed = prepare
      ? ['json', '--series']
      : ['json', '--series', '--allow-partial', '--wait-seconds']
    if (
      Object.keys(flags).some((key) => !allowed.includes(key)) ||
      (prepare ? !value || !/^[a-z0-9]{6}$/i.test(value) : value !== undefined) ||
      (flags['--series'] && !['KRX', 'NXT', 'KRX_NXT'].includes(flags['--series']))
    )
      throw inputError('일봉 준비 옵션과 종목코드를 확인하세요.')
    const waitSeconds = Number(flags['--wait-seconds'] ?? 0)
    if (
      !Number.isInteger(waitSeconds) ||
      waitSeconds < 0 ||
      waitSeconds > 3600 ||
      (flags['--wait-seconds'] !== undefined && flags['--allow-partial'])
    )
      throw inputError('대기는 0~3600초이며 --allow-partial과 함께 사용할 수 없습니다.')
    return {
      json: Boolean(flags.json),
      waitSeconds,
      daily: {
        kind: prepare ? 'prepare' : 'universe',
        ...(prepare ? { code: value.toUpperCase() } : {}),
        ...(flags['--series'] ? { series: flags['--series'] } : {}),
        ...(!prepare ? { allowPartial: Boolean(flags['--allow-partial']) } : {}),
      },
    }
  }
  if (group === 'market' && ['daily', 'today', 'observed', 'daily-status'].includes(command)) {
    const allowed =
      command === 'daily-status'
        ? []
        : command === 'today'
          ? ['--series', '--limit']
          : command === 'daily'
            ? ['--from', '--to', '--series', '--limit']
            : ['--from', '--to', '--series', '--limit']
    if (
      Object.keys(flags).some((key) => key !== 'json' && !allowed.includes(key)) ||
      (command === 'daily-status' && value !== undefined)
    )
      throw inputError('지원하지 않는 일봉 옵션입니다.')
    if (
      (value !== undefined && !/^[a-z0-9]{6}$/i.test(value)) ||
      (['daily', 'observed'].includes(command) && !value)
    )
      throw inputError('6자리 종목코드를 입력하세요.')
    for (const name of ['--from', '--to']) {
      const date = flags[name]
      if (
        date !== undefined &&
        (!/^\d{8}$/.test(date) ||
          date < '19900101' ||
          !Number.isFinite(
            Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T00:00:00Z`),
          ) ||
          new Date(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T00:00:00Z`)
            .toISOString()
            .slice(0, 10)
            .replaceAll('-', '') !== date)
      )
        throw inputError('날짜는 YYYYMMDD 형식으로 입력하세요.')
    }
    if (flags['--from'] && flags['--to'] && flags['--from'] > flags['--to'])
      throw inputError('시작 날짜가 종료 날짜보다 늦습니다.')
    if (flags['--series'] && !['KRX', 'NXT', 'KRX_NXT'].includes(flags['--series']))
      throw inputError('--series는 KRX, NXT 또는 KRX_NXT입니다.')
    const limit = flags['--limit'] === undefined ? undefined : Number(flags['--limit'])
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 20000))
      throw inputError('--limit는 1~20000입니다.')
    return {
      daily: {
        kind: command === 'daily' ? 'history' : command === 'daily-status' ? 'status' : command,
        ...(value ? { code: value.toUpperCase() } : {}),
        ...(flags['--from'] ? { from: flags['--from'] } : {}),
        ...(flags['--to'] ? { to: flags['--to'] } : {}),
        ...(flags['--series'] ? { series: flags['--series'] } : {}),
        ...(limit !== undefined ? { limit } : {}),
      },
      json: Boolean(flags.json),
    }
  }

  let query
  let allowed = []
  if (group === 'connection' && command === 'status' && value === undefined)
    query = { type: 'status' }
  if (group === 'symbols' && command === 'sync' && value === undefined)
    query = { type: 'symbols-sync' }
  if (group === 'symbols' && command === 'search' && value) {
    allowed = ['--limit']
    const limit = flags['--limit'] === undefined ? 20 : Number(flags['--limit'])
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw inputError('--limit는 1~100 정수입니다.')
    query = { type: 'symbols-search', query: value, limit }
  }
  if (group === 'stock' && ['info', 'orderbook'].includes(command) && value) {
    allowed = ['--venue']
    if (!/^[a-z0-9]{6}$/i.test(value))
      throw inputError('6자리 종목코드를 입력하세요. 먼저 ats symbols search로 검색할 수 있습니다.')
    const venue = flags['--venue'] ?? (command === 'orderbook' ? 'SOR' : 'KRX')
    if (!['KRX', 'NXT', 'SOR'].includes(venue))
      throw inputError('--venue는 KRX, NXT, SOR 중 하나입니다.')
    query = {
      type: command === 'info' ? 'stock-info' : 'stock-orderbook',
      symbol: value.toUpperCase(),
      venue,
    }
  }
  if (group === 'account' && command === 'daily-returns' && value === undefined) {
    allowed = ['--date']
    if (!/^\d{8}$/.test(flags['--date'] ?? '')) throw inputError('--date YYYYMMDD를 입력하세요.')
    query = { type: 'daily-returns', date: flags['--date'] }
  }
  if (!query || Object.keys(flags).some((key) => key !== 'json' && !allowed.includes(key)))
    throw inputError('지원하지 않는 명령 또는 옵션입니다. ats --help를 확인하세요.')
  return { query, json: Boolean(flags.json) }
}

async function run(args, environment = process.env) {
  const parsed = parseArgs(args)
  if (parsed.help) return { help: typeof parsed.help === 'string' ? parsed.help : HELP }
  if (Object.hasOwn(parsed, 'local'))
    return {
      result: { ok: true, source: 'local', data: parsed.local },
      json: parsed.json,
      exitCode: 0,
    }
  let url = environment.ATS_BROKER_URL
  let token = environment.ATS_BROKER_TOKEN
  if (!url || !token) {
    try {
      const session = JSON.parse(
        await fs.readFile(
          environment.ATS_CLI_SESSION || path.join(__dirname, 'session.json'),
          'utf8',
        ),
      )
      url = session.url
      token = session.token
    } catch {
      throw Object.assign(new Error('ATS 앱을 실행한 뒤 앱이 제공하는 CLI를 사용해 주세요.'), {
        code: 'APP_NOT_RUNNING',
      })
    }
  }
  const address = new URL(url)
  if (
    address.protocol !== 'http:' ||
    address.hostname !== '127.0.0.1' ||
    !address.port ||
    address.username ||
    address.password ||
    address.pathname !== '/' ||
    address.search ||
    address.hash ||
    typeof token !== 'string' ||
    !/^[a-f0-9]{64}$/.test(token)
  )
    throw inputError('ATS CLI 연결 정보가 올바르지 않습니다.')
  let response
  let result
  try {
    const deadline = Date.now() + (parsed.waitSeconds ?? 0) * 1000
    do {
      response = await fetch(
        `${address.origin}/${parsed.route ?? (parsed.order ? 'orders' : parsed.collection ? 'market/status' : parsed.market ? 'market/quotes' : parsed.daily ? 'market/daily' : 'query')}`,
        {
          method: 'POST',
          redirect: 'error',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(
            parsed.body ??
              parsed.collection ??
              parsed.order ??
              parsed.market ??
              parsed.daily ??
              parsed.query,
          ),
          signal: AbortSignal.timeout(
            parsed.route || parsed.collection || parsed.market || parsed.daily ? 20_000 : 300_000,
          ),
        },
      )
      result = await response.json()
      if (
        !result.ok ||
        !parsed.waitSeconds ||
        result.universe?.analysisReady ||
        result.status?.enabled === false ||
        Date.now() >= deadline
      )
        break
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(2000, Math.max(0, deadline - Date.now()))),
      )
    } while (Date.now() < deadline)
  } catch (cause) {
    const code = cause?.cause?.code || cause?.code
    if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError')
      throw Object.assign(
        new Error('ATS 조회 대기 시간을 초과했습니다. 앱의 연결 상태를 확인해 주세요.'),
        { code: 'CLI_TIMEOUT' },
      )
    if (cause instanceof SyntaxError)
      throw Object.assign(new Error('ATS 응답을 읽지 못했습니다.'), { code: 'INVALID_RESPONSE' })
    if (code === 'EPERM' || code === 'EACCES')
      throw Object.assign(
        new Error(
          '샌드박스가 ATS 로컬 연결을 차단했습니다. 이 CLI 명령의 실행 승인을 요청해 주세요.',
        ),
        { code: 'SANDBOX_BLOCKED' },
      )
    throw Object.assign(
      new Error('ATS 앱에 연결하지 못했습니다. 앱을 실행하고 다시 시도해 주세요.'),
      { code: 'APP_UNREACHABLE' },
    )
  }
  if (result.ok && parsed.fundamentals) {
    const day = (value) => new Date(Date.parse(value) + 9 * 3600_000).toISOString().slice(0, 10)
    result = {
      ok: true,
      source: 'naver',
      cacheOnly: true,
      servedAt: result.servedAt,
      enabled: result.enabled,
      missing: result.missing,
      ambiguous: result.ambiguous,
      data: result.data.map((row) => ({
        code: row.code,
        name: row.name,
        market: row.market,
        fundamentals: row.fundamentals ?? null,
        ready: Boolean(row.fundamentals),
        stale: !row.fundamentals || day(row.fundamentals.collectedAt) !== day(result.servedAt),
      })),
    }
  }
  if (result.ok && parsed.daily?.kind === 'universe' && !result.universe?.analysisReady)
    return {
      result: {
        ...result,
        ok: false,
        error: {
          code: 'DATA_NOT_READY',
          message:
            '전체 일봉이 아직 준비되지 않았습니다. 준비 범위를 확인하고 대기하거나 명시적으로 --allow-partial을 사용하세요.',
        },
      },
      json: parsed.json,
      exitCode: 2,
    }
  return { result, json: parsed.json, exitCode: result.ok && response.ok ? 0 : 1 }
}

module.exports = { parseArgs, run }
if (require.main === module) {
  run(process.argv.slice(2))
    .then(({ help, result, json, exitCode }) => {
      process.stdout.write(help || `${JSON.stringify(result, null, json ? undefined : 2)}\n`)
      process.exitCode = exitCode ?? 0
    })
    .catch((error) => {
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: { code: error.code || 'CLI_FAILED', message: error.message } })}\n`,
      )
      process.exitCode = 1
    })
}
