import { DatabaseSync } from 'node:sqlite'
import { BrokerError } from '../../shared/broker.ts'

export interface SymbolRecord {
  code: string
  name: string
  market: string
  marketName: string
  state: string
  nxt: boolean
}
export function koreaDay(timestamp: number | string = Date.now()) {
  return new Date(new Date(timestamp).getTime() + 9 * 3600_000).toISOString().slice(0, 10)
}
export function catalogStale(updatedAt?: string, now = Date.now()) {
  if (!updatedAt) return true
  const today = koreaDay(now)
  const morning = Date.parse(`${today}T08:00:00+09:00`)
  return koreaDay(updatedAt) !== today || (now >= morning && Date.parse(updatedAt) < morning)
}

export class SymbolCatalog {
  private db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path)
    const columns = this.db.prepare('PRAGMA table_info(symbols)').all()
    if (columns.some((row) => row.name === 'mode')) {
      this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE symbols_real AS SELECT market, code, name, search_name, market_name, state, nxt FROM symbols WHERE mode = 'real';
        DROP TABLE symbols;
        ALTER TABLE symbols_real RENAME TO symbols;
        CREATE UNIQUE INDEX symbols_identity ON symbols(market, code);
        CREATE TABLE catalog_meta_real (id INTEGER PRIMARY KEY CHECK(id = 1), updated_at TEXT NOT NULL);
        INSERT INTO catalog_meta_real SELECT 1, updated_at FROM catalog_meta WHERE mode = 'real';
        DROP TABLE catalog_meta;
        ALTER TABLE catalog_meta_real RENAME TO catalog_meta;
        COMMIT;`)
    }
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS symbols (
        market TEXT NOT NULL, code TEXT NOT NULL,
        name TEXT NOT NULL, search_name TEXT NOT NULL, market_name TEXT NOT NULL,
        state TEXT NOT NULL, nxt INTEGER NOT NULL, PRIMARY KEY(market, code)
      );
      CREATE INDEX IF NOT EXISTS symbol_code ON symbols(code);
      CREATE TABLE IF NOT EXISTS catalog_meta (id INTEGER PRIMARY KEY CHECK(id = 1), updated_at TEXT NOT NULL);
    `)
  }
  status() {
    const row = this.db.prepare('SELECT updated_at FROM catalog_meta WHERE id = 1').get()
    const count = this.db.prepare('SELECT COUNT(*) AS count FROM symbols').get()
    return { updatedAt: row?.updated_at as string | undefined, count: Number(count?.count ?? 0) }
  }
  mentions() {
    return this.db
      .prepare('SELECT code, name, market_name AS market FROM symbols GROUP BY code ORDER BY code')
      .all() as unknown as { code: string; name: string; market: string }[]
  }
  replace(rows: SymbolRecord[], updatedAt: string) {
    if (!rows.length)
      throw new BrokerError('EMPTY_CATALOG', '종목 목록이 비어 있어 기존 목록을 유지했습니다.')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('DELETE FROM symbols').run()
      const insert = this.db.prepare('INSERT INTO symbols VALUES (?, ?, ?, ?, ?, ?, ?)')
      for (const row of rows)
        insert.run(
          row.market,
          row.code,
          row.name,
          row.name.normalize('NFKC').replace(/\s/g, '').toLocaleLowerCase(),
          row.marketName,
          row.state,
          Number(row.nxt),
        )
      this.db.prepare('INSERT OR REPLACE INTO catalog_meta VALUES (1, ?)').run(updatedAt)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  search(query: string, limit = 20) {
    const normalized = query.normalize('NFKC').replace(/\s/g, '').toLocaleLowerCase()
    const escaped = normalized.replace(/[\\%_]/g, '\\$&')
    return this.db
      .prepare(`SELECT code, name, market, market_name AS marketName, state, nxt
      FROM symbols WHERE (LOWER(code) LIKE ? ESCAPE '\\' OR search_name LIKE ? ESCAPE '\\')
      ORDER BY CASE WHEN LOWER(code) = ? OR search_name = ? THEN 0 WHEN search_name LIKE ? ESCAPE '\\' THEN 1 ELSE 2 END, name, market
      LIMIT ?`)
      .all(`%${escaped}%`, `%${escaped}%`, normalized, normalized, `${escaped}%`, limit)
      .map(
        (row): SymbolRecord => ({
          code: String(row.code),
          name: String(row.name),
          market: String(row.market),
          marketName: String(row.marketName),
          state: String(row.state),
          nxt: Boolean(row.nxt),
        }),
      )
  }
  close() {
    this.db.close()
  }
}
