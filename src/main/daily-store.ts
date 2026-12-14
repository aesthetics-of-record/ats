import { DatabaseSync } from 'node:sqlite'
import {
  type DailyBar,
  type DailyQuery,
  type DailyResult,
  type DailyStatus,
  type HistorySeries,
  kstDate,
  shiftDate,
} from '../shared/daily-bars.ts'

export interface SyncRecord {
  code: string
  series: HistorySeries
  checkedThrough: string
  rowCount: number
  firstDate: string | null
  lastDate: string | null
  failures: number
  retryAt: number
  error: string | null
}
export class DailyStore {
  readonly db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS daily_history (
        code TEXT NOT NULL, date TEXT NOT NULL, open INTEGER, high INTEGER, low INTEGER, close INTEGER, volume INTEGER, quality INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(code,date)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS daily_current (code TEXT NOT NULL, series TEXT NOT NULL, date TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(code,series)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS daily_observed (code TEXT NOT NULL, series TEXT NOT NULL, date TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(code,series,date)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS daily_sync (code TEXT PRIMARY KEY, checkedThrough TEXT NOT NULL DEFAULT '', rowCount INTEGER NOT NULL DEFAULT 0,
        firstDate TEXT, lastDate TEXT, failures INTEGER NOT NULL DEFAULT 0, retryAt INTEGER NOT NULL DEFAULT 0, error TEXT, fetchedAt TEXT);
      CREATE TABLE IF NOT EXISTS daily_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`)
    // Keep legacy unknown-exchange data intact; never relabel it as verified KRX.
    this.db.exec(`CREATE TABLE IF NOT EXISTS daily_history_v2 (
      code TEXT NOT NULL, series TEXT NOT NULL, date TEXT NOT NULL,
      open REAL, high REAL, low REAL, close REAL, volume INTEGER,
      quality INTEGER NOT NULL DEFAULT 0, components INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(code,series,date)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS daily_integrated_dirty (code TEXT PRIMARY KEY, fromDate TEXT NOT NULL, baseRows INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS daily_series_sync (
      code TEXT NOT NULL, series TEXT NOT NULL, checkedThrough TEXT NOT NULL DEFAULT '',
      rowCount INTEGER NOT NULL DEFAULT 0, firstDate TEXT, lastDate TEXT,
      failures INTEGER NOT NULL DEFAULT 0, retryAt INTEGER NOT NULL DEFAULT 0,
      error TEXT, fetchedAt TEXT, PRIMARY KEY(code,series)) WITHOUT ROWID;`)
  }
  sync(code: string, series: HistorySeries = 'KRX'): SyncRecord | undefined {
    return this.db
      .prepare('SELECT * FROM daily_series_sync WHERE code=? AND series=?')
      .get(code, series) as unknown as SyncRecord | undefined
  }
  count(code: string, series: HistorySeries = 'KRX'): number {
    return Number(
      this.db
        .prepare('SELECT COUNT(*) AS n FROM daily_history_v2 WHERE code=? AND series=?')
        .get(code, series)?.n ?? 0,
    )
  }
  integratedBaseRows(code: string): number {
    return Number(
      this.db.prepare('SELECT baseRows FROM daily_integrated_dirty WHERE code=?').get(code)
        ?.baseRows ??
        this.sync(code, 'KRX_NXT')?.rowCount ??
        0,
    )
  }
  changedPrices(code: string, rows: DailyBar[], series: HistorySeries = 'KRX'): boolean {
    const read = this.db.prepare(
      'SELECT open,high,low,close FROM daily_history_v2 WHERE code=? AND series=? AND date=?',
    )
    return rows.some((row) => {
      const old = read.get(code, series, row.date)
      return old && ['open', 'high', 'low', 'close'].some((key) => old[key] !== row[key as 'open'])
    })
  }
  saveHistory(
    code: string,
    rows: DailyBar[],
    through: string,
    full: boolean,
    now: number,
    series: HistorySeries = 'KRX',
    replaceFrom?: string,
  ) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (series !== 'KRX_NXT') {
        const baseline = this.integratedBaseRows(code)
        const pending = this.db
          .prepare('SELECT fromDate FROM daily_integrated_dirty WHERE code=?')
          .get(code)
        const from =
          full || (!pending && !this.sync(code, 'KRX_NXT'))
            ? ''
            : rows.reduce((date, row) => [row.date, date].sort()[0], '99999999')
        this.db
          .prepare(`INSERT INTO daily_integrated_dirty VALUES (?,?,?)
          ON CONFLICT(code) DO UPDATE SET fromDate=MIN(fromDate,excluded.fromDate)`)
          .run(code, from, baseline)
      }
      if (replaceFrom !== undefined && !full)
        this.db
          .prepare('DELETE FROM daily_history_v2 WHERE code=? AND series=? AND date>=?')
          .run(code, series, replaceFrom)
      if (full)
        this.db.prepare('DELETE FROM daily_history_v2 WHERE code=? AND series=?').run(code, series)
      const write = this.db.prepare(`INSERT INTO daily_history_v2 VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(code,series,date) DO UPDATE SET open=excluded.open,high=excluded.high,low=excluded.low,
        close=excluded.close,volume=excluded.volume,quality=excluded.quality,components=excluded.components`)
      for (const row of rows)
        write.run(
          code,
          series,
          row.date,
          row.open,
          row.high,
          row.low,
          row.close,
          row.volume,
          row.quality === 'provider-inconsistent' ? 1 : 0,
          series === 'KRX_NXT'
            ? (row.components?.includes('KRX') ? 1 : 0) + (row.components?.includes('NXT') ? 2 : 0)
            : 0,
        )
      const stats = this.db
        .prepare(
          'SELECT COUNT(*) AS n,MIN(date) AS first,MAX(date) AS last FROM daily_history_v2 WHERE code=? AND series=?',
        )
        .get(code, series)
      this.db
        .prepare(`INSERT INTO daily_series_sync(code,series,checkedThrough,rowCount,firstDate,lastDate,fetchedAt) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(code,series) DO UPDATE SET checkedThrough=excluded.checkedThrough,rowCount=excluded.rowCount,
        firstDate=excluded.firstDate,lastDate=excluded.lastDate,failures=0,retryAt=0,error=NULL,fetchedAt=excluded.fetchedAt`)
        .run(
          code,
          series,
          through,
          stats?.n ?? 0,
          stats?.first ?? null,
          stats?.last ?? null,
          new Date(now).toISOString(),
        )
      if (series !== 'KRX_NXT')
        this.db.prepare("DELETE FROM daily_series_sync WHERE code=? AND series='KRX_NXT'").run(code)
      if (series === 'KRX_NXT')
        this.db.prepare('DELETE FROM daily_integrated_dirty WHERE code=?').run(code)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  rebuildIntegrated(code: string, through: string, now: number, forceFull = false) {
    const krx = this.sync(code, 'KRX'),
      nxt = this.sync(code, 'NXT')
    if (
      [krx, nxt].some((sync) => {
        return !sync || sync.checkedThrough !== through || sync.error
      })
    )
      return
    const dirty = this.db
      .prepare('SELECT fromDate,baseRows FROM daily_integrated_dirty WHERE code=?')
      .get(code)
    const from =
      !forceFull && dirty && this.count(code, 'KRX_NXT') === Number(dirty.baseRows)
        ? String(dirty.fromDate)
        : ''
    // Most symbols have no NXT history. Copy their verified source in SQLite
    // instead of materializing and rewriting decades of identical bars in JS.
    if (!krx?.rowCount || !nxt?.rowCount) {
      const source = krx?.rowCount ? 'KRX' : 'NXT'
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.db
          .prepare("DELETE FROM daily_history_v2 WHERE code=? AND series='KRX_NXT' AND date>=?")
          .run(code, from)
        this.db
          .prepare(`INSERT INTO daily_history_v2
          SELECT code,'KRX_NXT',date,open,high,low,close,volume,quality,?
          FROM daily_history_v2 WHERE code=? AND series=? AND date>=?`)
          .run(source === 'KRX' ? 1 : 2, code, source, from)
        this.db
          .prepare(`INSERT INTO daily_series_sync(code,series,checkedThrough,rowCount,firstDate,lastDate,fetchedAt)
          SELECT code,'KRX_NXT',checkedThrough,rowCount,firstDate,lastDate,? FROM daily_series_sync WHERE code=? AND series=?
          ON CONFLICT(code,series) DO UPDATE SET checkedThrough=excluded.checkedThrough,rowCount=excluded.rowCount,
          firstDate=excluded.firstDate,lastDate=excluded.lastDate,failures=0,retryAt=0,error=NULL,fetchedAt=excluded.fetchedAt`)
          .run(new Date(now).toISOString(), code, source)
        this.db.prepare('DELETE FROM daily_integrated_dirty WHERE code=?').run(code)
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
      return
    }
    const raw = this.db
      .prepare(
        "SELECT * FROM daily_history_v2 WHERE code=? AND series IN ('KRX','NXT') AND date>=? ORDER BY date,series",
      )
      .all(code, from)
    const grouped = new Map<string, DailyBar[]>()
    for (const row of raw) {
      const bar = {
        ...row,
        quality: row.quality ? 'provider-inconsistent' : 'normal',
      } as unknown as DailyBar
      const group = grouped.get(bar.date) ?? []
      group.push(bar)
      grouped.set(bar.date, group)
    }
    const bars = [...grouped.values()].map((rows): DailyBar => {
      const traded = rows.filter((row) => Number(row.volume) > 0 && Number(row.high) > 0)
      const valid = traded.length ? traded : rows
      const chosen = valid.find((row) => row.series === 'NXT') ?? valid[0]
      return {
        ...chosen,
        series: 'KRX_NXT',
        synthetic: true,
        components: rows.map((row) => row.series as 'KRX' | 'NXT'),
        closeMethod: rows.length > 1 ? 'nxt-preferred' : 'provider',
        high: Math.max(...valid.map((row) => Number(row.high))),
        low: Math.min(...valid.map((row) => Number(row.low))),
        volume: rows.reduce((sum, row) => sum + Number(row.volume), 0),
        quality: rows.some((row) => row.quality === 'provider-inconsistent')
          ? 'provider-inconsistent'
          : 'normal',
        tradeValue: null,
        adjustment: 'unverified',
        provisional: false,
        quoteAt: null,
        collectedAt: new Date(now).toISOString(),
      }
    })
    this.saveHistory(code, bars, through, from === '', now, 'KRX_NXT', from)
  }
  fail(code: string, error: string, now: number, series: HistorySeries = 'KRX') {
    const failures = (this.sync(code, series)?.failures ?? 0) + 1
    this.db
      .prepare(`INSERT INTO daily_series_sync(code,series,failures,retryAt,error) VALUES (?,?,?,?,?)
      ON CONFLICT(code,series) DO UPDATE SET failures=excluded.failures,retryAt=excluded.retryAt,error=excluded.error`)
      .run(
        code,
        series,
        failures,
        now + Math.min(3600_000, 60000 * 2 ** Math.min(failures - 1, 6)),
        error,
      )
  }
  readiness(
    code: string,
    series: HistorySeries,
    status: DailyStatus,
    now: number,
  ): DailyResult['readiness'] {
    const row = this.sync(code, series)
    const through = shiftDate(kstDate(now), -1)
    if (row?.checkedThrough === through && !row.error)
      return { state: row.rowCount ? 'ready' : 'empty' }
    if (!status.enabled) return { state: 'paused' }
    const failure = row?.error
      ? row
      : series === 'KRX_NXT'
        ? [this.sync(code, 'KRX'), this.sync(code, 'NXT')].find((item) => item?.error)
        : undefined
    if (failure?.error || status.retryAt)
      return {
        state: 'retrying',
        error: failure?.error ?? status.error,
        retryAt:
          status.retryAt ??
          (failure?.retryAt ? new Date(failure.retryAt).toISOString() : undefined),
      }
    return { state: 'queued' }
  }
  readUniverse(query: DailyQuery, codes: string[], status: DailyStatus, now: number): DailyResult {
    const series = query.series ?? 'KRX_NXT'
    const through = shiftDate(kstDate(now), -1)
    const records = new Map(
      this.db
        .prepare('SELECT * FROM daily_series_sync WHERE series=?')
        .all(series)
        .map((row) => [String(row.code), row]),
    )
    const readyCodes: string[] = [],
      pendingCodes: string[] = [],
      emptyCodes: string[] = []
    for (const code of codes) {
      const row = records.get(code)
      if (!row || row.checkedThrough !== through || row.error) pendingCodes.push(code)
      else if (!row.rowCount) emptyCodes.push(code)
      else readyCodes.push(code)
    }
    const complete = codes.length > 0 && pendingCodes.length === 0
    const analysisReady = complete || Boolean(query.allowPartial && readyCodes.length)
    const result = this.read({ kind: 'status' }, status, now)
    result.universe = {
      total: codes.length,
      ready: readyCodes.length,
      checked: readyCodes.length + emptyCodes.length,
      empty: emptyCodes.length,
      pending: pendingCodes.length,
      complete,
      analysisReady,
      through,
      readyCodes,
      pendingCodes,
      emptyCodes,
    }
    if (analysisReady) {
      const ready = new Set(readyCodes)
      // A single indexed join, rather than one history query per symbol.
      result.data = this.db
        .prepare(`SELECT h.*,s.fetchedAt FROM daily_series_sync s
        JOIN daily_history_v2 h ON h.code=s.code AND h.series=s.series AND h.date=s.lastDate
        WHERE s.series=? AND s.checkedThrough=? AND s.error IS NULL ORDER BY h.code`)
        .all(series, through)
        .filter((row) => ready.has(String(row.code)))
        .map((row) => this.historyBar(row, series))
    }
    return result
  }
  private historyBar(row: Record<string, unknown>, series: HistorySeries): DailyBar {
    return {
      code: String(row.code),
      date: String(row.date),
      open: row.open as number | null,
      high: row.high as number | null,
      low: row.low as number | null,
      close: row.close as number | null,
      volume: row.volume as number | null,
      series,
      quality: row.quality ? 'provider-inconsistent' : 'normal',
      tradeValue: null,
      synthetic: series === 'KRX_NXT',
      ...(series === 'KRX_NXT'
        ? {
            components: [
              ...(Number(row.components) & 1 ? ['KRX' as const] : []),
              ...(Number(row.components) & 2 ? ['NXT' as const] : []),
            ],
          }
        : {}),
      closeMethod: series === 'KRX_NXT' && row.components === 3 ? 'nxt-preferred' : 'provider',
      adjustment: 'unverified',
      provisional: false,
      quoteAt: null,
      collectedAt: String(row.fetchedAt ?? ''),
    }
  }
  meta(key: string): string | undefined {
    return this.db.prepare('SELECT value FROM daily_meta WHERE key=?').get(key)?.value as
      | string
      | undefined
  }
  setMeta(key: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO daily_meta VALUES (?,?)').run(key, value)
  }
  saveCurrent(rows: DailyBar[], now: number) {
    const today = kstDate(now)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // An app may have closed before the market did. Retain these as observed/provisional,
      // never silently promote an incomplete snapshot to authoritative historical OHLCV.
      this.db
        .prepare(
          'INSERT OR REPLACE INTO daily_observed SELECT code,series,date,payload FROM daily_current WHERE date<?',
        )
        .run(today)
      this.db.prepare('DELETE FROM daily_current WHERE date<?').run(today)
      const write =
        this.db.prepare(`INSERT INTO daily_current VALUES (?,?,?,?) ON CONFLICT(code,series) DO UPDATE SET date=excluded.date,payload=excluded.payload
        WHERE json_extract(excluded.payload,'$.quoteAt') >= json_extract(daily_current.payload,'$.quoteAt')`)
      const integratedCodes = new Set(
        rows.filter((row) => row.series === 'KRX_NXT').map((row) => row.code),
      )
      const venueSync = this.db.prepare(
        "SELECT series,rowCount,lastDate,error FROM daily_series_sync WHERE code=? AND series IN ('KRX','NXT')",
      )
      // Naver omits integrated prices for stocks without NXT trading. Use the KRX bar as the
      // integrated bar only when a completed NXT audit shows no NXT trade on the latest KRX
      // trading day (never listed, or removed from NXT); otherwise a missing integrated block
      // on an NXT-active stock could understate volume.
      const krxOnly = (code: string) => {
        const sync = venueSync.all(code) as {
          series: string
          rowCount: number
          lastDate: string | null
          error: string | null
        }[]
        const nxt = sync.find((item) => item.series === 'NXT')
        const krx = sync.find((item) => item.series === 'KRX')
        if (!nxt || nxt.error !== null) return false
        if (!nxt.rowCount || !nxt.lastDate) return true
        return !!krx?.lastDate && nxt.lastDate < krx.lastDate
      }
      for (const row of rows) {
        if (row.date !== today) continue
        write.run(row.code, row.series, row.date, JSON.stringify(row))
        if (row.series === 'KRX' && !integratedCodes.has(row.code) && krxOnly(row.code)) {
          const combined: DailyBar = {
            ...row,
            series: 'KRX_NXT',
            synthetic: true,
            components: ['KRX'],
          }
          write.run(row.code, combined.series, row.date, JSON.stringify(combined))
        }
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  read(query: DailyQuery, status: DailyStatus, now: number): DailyResult {
    const limit = query.limit ?? (query.kind === 'today' ? 20000 : 3000)
    const from = query.from ?? '19900101'
    const to = query.to ?? kstDate(now)
    let data: DailyBar[] = []
    let coverage: DailyResult['coverage']
    if (query.kind === 'history') {
      const series = query.series ?? 'KRX_NXT'
      const sync = this.sync(query.code ?? '', series)
      if (sync?.checkedThrough) {
        coverage = {
          checkedThrough: sync.checkedThrough,
          firstDate: sync.firstDate,
          lastDate: sync.lastDate,
        }
        const fetched = this.db
          .prepare('SELECT fetchedAt FROM daily_series_sync WHERE code=? AND series=?')
          .get(query.code ?? '', series)
        data = this.db
          .prepare(
            'SELECT * FROM daily_history_v2 WHERE code=? AND series=? AND date BETWEEN ? AND ? ORDER BY date DESC LIMIT ?',
          )
          .all(query.code ?? '', series, from, to, limit + 1)
          .map(
            (row) =>
              ({
                code: row.code,
                date: row.date,
                open: row.open,
                high: row.high,
                low: row.low,
                close: row.close,
                volume: row.volume,
                series,
                quality: row.quality ? 'provider-inconsistent' : 'normal',
                tradeValue: null,
                synthetic: series === 'KRX_NXT',
                ...(series === 'KRX_NXT'
                  ? {
                      components: [
                        ...(Number(row.components) & 1 ? ['KRX'] : []),
                        ...(Number(row.components) & 2 ? ['NXT'] : []),
                      ],
                    }
                  : {}),
                closeMethod:
                  series === 'KRX_NXT' && row.components === 3 ? 'nxt-preferred' : 'provider',
                adjustment: 'unverified',
                provisional: false,
                quoteAt: null,
                collectedAt: String(fetched?.fetchedAt ?? ''),
              }) as DailyBar,
          )
      }
    } else if (query.kind === 'today') {
      data = this.db
        .prepare(
          `SELECT payload FROM daily_current WHERE date=? AND (? IS NULL OR code=?) AND (? IS NULL OR series=?) ORDER BY code,series LIMIT ?`,
        )
        .all(
          kstDate(now),
          query.code ?? null,
          query.code ?? null,
          query.series ?? null,
          query.series ?? null,
          limit + 1,
        )
        .map((row) => JSON.parse(String(row.payload)))
    } else if (query.kind === 'observed') {
      // Include yesterday's unrotated row even when no quote has arrived since midnight.
      data = this.db
        .prepare(`SELECT payload FROM (SELECT payload FROM daily_observed WHERE code=? AND date BETWEEN ? AND ? AND (? IS NULL OR series=?)
        UNION ALL SELECT payload FROM daily_current WHERE code=? AND date BETWEEN ? AND ? AND date<? AND (? IS NULL OR series=?))
        ORDER BY json_extract(payload,'$.date') DESC LIMIT ?`)
        .all(
          query.code ?? '',
          from,
          to,
          query.series ?? null,
          query.series ?? null,
          query.code ?? '',
          from,
          to,
          kstDate(now),
          query.series ?? null,
          query.series ?? null,
          limit + 1,
        )
        .map((row) => JSON.parse(String(row.payload)))
    }
    const truncated = data.length > limit
    data = data.slice(0, limit)
    if (query.kind === 'history' || query.kind === 'observed')
      data.sort((a, b) => a.date.localeCompare(b.date) || a.series.localeCompare(b.series))
    return {
      source: 'naver',
      cacheOnly: true,
      servedAt: new Date(now).toISOString(),
      units: { price: 'KRW', volume: 'shares', tradeValue: 'KRW' },
      status,
      data,
      truncated,
      coverage,
      ...(query.kind === 'history'
        ? { readiness: this.readiness(query.code ?? '', query.series ?? 'KRX_NXT', status, now) }
        : {}),
    }
  }
  close() {
    this.db.close()
  }
}
