import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { AgentId } from '../shared/agents.ts'
import type { ModelConfig } from '../shared/models.ts'
import {
  defaultNewsSettings,
  type NewsAnalysis,
  type NewsMessage,
  type NewsSettings,
  parseNewsSettings,
} from '../shared/news.ts'

type ModelCache = Partial<Record<AgentId, { options: ModelConfig[]; checkedAt: string }>>

/** Channel posts and their analyses in one SQLite file; posts are never pruned. */
export class NewsStore {
  private db: DatabaseSync
  constructor(file: string) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(file)
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS posts(channel TEXT NOT NULL, id INTEGER NOT NULL, payload TEXT NOT NULL,
        analysis TEXT, PRIMARY KEY(channel, id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);`)
  }

  private meta(key: string) {
    const row = this.db.prepare('SELECT value FROM metadata WHERE key = ?').get(key)
    return row ? String(row.value) : undefined
  }
  private setMeta(key: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO metadata VALUES (?, ?)').run(key, value)
  }

  settings(): NewsSettings {
    const defaults = defaultNewsSettings()
    try {
      return { ...defaults, ...parseNewsSettings(JSON.parse(this.meta('settings') ?? '{}')) }
    } catch {
      return defaults
    }
  }
  saveSettings(settings: NewsSettings) {
    this.setMeta('settings', JSON.stringify(settings))
  }

  models(): ModelCache {
    try {
      const value = JSON.parse(this.meta('models') ?? '{}')
      return value && typeof value === 'object' ? value : {}
    } catch {
      return {}
    }
  }
  saveModels(models: ModelCache) {
    this.setMeta('models', JSON.stringify(models))
  }

  private row(value: Record<string, unknown> | undefined): NewsMessage | undefined {
    if (!value) return undefined
    try {
      const message = JSON.parse(String(value.payload)) as NewsMessage
      if (value.analysis) message.analysis = JSON.parse(String(value.analysis)) as NewsAnalysis
      return message
    } catch {
      return undefined
    }
  }

  get(channel: string, id: number) {
    return this.row(
      this.db
        .prepare('SELECT payload, analysis FROM posts WHERE channel = ? AND id = ?')
        .get(channel, id),
    )
  }

  /** Newest `limit` posts older than `before` (all when omitted), returned ascending. */
  list(channel: string, limit: number, before = Number.MAX_SAFE_INTEGER) {
    return (
      this.db
        .prepare(
          'SELECT payload, analysis FROM posts WHERE channel = ? AND id < ? ORDER BY id DESC LIMIT ?',
        )
        .all(channel, before, limit) as Record<string, unknown>[]
    )
      .map((row) => this.row(row))
      .filter((message): message is NewsMessage => Boolean(message))
      .reverse()
  }

  hasBefore(channel: string, id: number) {
    return Boolean(
      this.db.prepare('SELECT 1 FROM posts WHERE channel = ? AND id < ? LIMIT 1').get(channel, id),
    )
  }

  lastId(channel: string) {
    const row = this.db.prepare('SELECT MAX(id) AS id FROM posts WHERE channel = ?').get(channel)
    return Number(row?.id) || 0
  }

  /** Writes the post without touching its analysis. */
  save(message: NewsMessage) {
    const { analysis: _analysis, ...post } = message
    this.db
      .prepare(
        `INSERT INTO posts(channel, id, payload) VALUES (?, ?, ?)
         ON CONFLICT(channel, id) DO UPDATE SET payload = excluded.payload`,
      )
      .run(message.channel, message.id, JSON.stringify(post))
  }

  saveAnalysis(channel: string, id: number, analysis: NewsAnalysis | undefined) {
    this.db
      .prepare('UPDATE posts SET analysis = ? WHERE channel = ? AND id = ?')
      .run(analysis ? JSON.stringify(analysis) : null, channel, id)
  }

  /** Analyses left queued or running by a previous run can no longer finish. */
  interrupted() {
    const rows = this.db
      .prepare(
        `SELECT channel, id, analysis FROM posts
         WHERE json_extract(analysis, '$.status') IN ('queued', 'running')`,
      )
      .all() as Record<string, unknown>[]
    for (const row of rows) {
      const analysis = JSON.parse(String(row.analysis)) as NewsAnalysis
      this.saveAnalysis(String(row.channel), Number(row.id), {
        ...analysis,
        status: 'error',
        error: '앱이 종료되어 분석이 중단되었습니다. 다시 분석해 주세요.',
      })
    }
  }

  close() {
    this.db.close()
  }
}
