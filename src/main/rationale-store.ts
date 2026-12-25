import { DatabaseSync } from 'node:sqlite'
import { kstStamp } from '../shared/market-context.ts'
import {
  currentRationale,
  parseRationale,
  type Rationale,
  type RationaleInput,
  type RationaleRecord,
} from '../shared/rationale.ts'

/** Append-only. Keep historical comments out of frequently published watchlist snapshots. */
export class RationaleStore {
  private db: DatabaseSync
  private effective: string
  private latest = new Map<string, Rationale>()
  constructor(file: string, now: number) {
    this.db = new DatabaseSync(file)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS activation (id INTEGER PRIMARY KEY, stamp TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS entries (
        id INTEGER PRIMARY KEY, symbol TEXT NOT NULL, day TEXT NOT NULL, stamp TEXT NOT NULL,
        text TEXT NOT NULL, verdict TEXT NOT NULL CHECK(verdict IN ('O','X')), savedAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS entries_by_stock ON entries(symbol,day,stamp,id);
    `)
    this.db.prepare('INSERT OR IGNORE INTO activation VALUES (1,?)').run(kstStamp(now))
    this.effective = String(this.db.prepare('SELECT stamp FROM activation WHERE id=1').get()?.stamp)
    for (const row of this.db
      .prepare('SELECT symbol,day,text,verdict,savedAt FROM entries WHERE day=? ORDER BY id')
      .all(kstStamp(now).slice(0, 8))) {
      const { symbol, ...entry } = row
      this.latest.set(String(symbol), entry as unknown as Rationale)
    }
  }

  save(symbol: string, input: RationaleInput, now: number) {
    const value = parseRationale(input)
    const stamp = kstStamp(now)
    if (value.day !== stamp.slice(0, 8))
      throw new Error('날짜가 바뀌었습니다. 오늘의 명분을 새로 작성해 주세요.')
    const savedAt = new Date(now).toISOString()
    this.db
      .prepare('INSERT INTO entries(symbol,day,stamp,text,verdict,savedAt) VALUES(?,?,?,?,?,?)')
      .run(symbol, value.day, stamp, value.text, value.verdict, savedAt)
    this.latest.set(symbol, { ...value, savedAt })
  }

  today(symbol: string, now: number, readyAt?: string) {
    const entry = this.latest.get(symbol)
    if (!entry || (readyAt && Date.parse(entry.savedAt) < Date.parse(readyAt))) return
    return currentRationale(entry, now)
  }

  /** An external order can arrive after an edit. Judge the decision saved at order time. */
  atOrder(symbol: string, placedAt: string, readyAt?: string) {
    const since = Date.parse(readyAt ?? '')
    if (placedAt < this.effective || (Number.isFinite(since) && placedAt < kstStamp(since)))
      return 'prior' as const
    const row = this.db
      .prepare(
        'SELECT day,text,verdict,savedAt FROM entries WHERE symbol=? AND day=? AND stamp<=? ORDER BY stamp DESC,id DESC LIMIT 1',
      )
      .get(symbol, placedAt.slice(0, 8), placedAt)
    if (!row || Date.parse(String(row.savedAt)) < since) return
    const saved = Date.parse(String(row.savedAt))
    if (!Number.isFinite(saved) || kstStamp(saved) > placedAt) return
    return currentRationale(row as unknown as Rationale, saved)?.verdict
  }

  history(symbol: string) {
    return this.db
      .prepare('SELECT id,day,text,verdict,savedAt FROM entries WHERE symbol=? ORDER BY id DESC')
      .all(symbol) as unknown as RationaleRecord[]
  }

  close() {
    if (this.db.isOpen) this.db.close()
  }
}
