import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DEFAULT_CONTEXT, parseContextSettings } from '../shared/market-context.ts'
import {
  CANDIDATE_INTERVAL,
  koreaDay,
  rankingEntry,
  rankingItem,
  type UserNote,
  type WatchCandidate,
  type WatchCommand,
  type WatchState,
  type WatchStock,
  type WatchTier,
} from '../shared/watchlist.ts'

interface MarketReader {
  snapshot: () => { connection: { configured: boolean; error?: string } }
  watchRanking: () => Promise<Record<string, unknown>[]>
}

/**
 * Decides whether a stock may enter the ready list. Returns the reason it may not, or undefined
 * when it may; `force` asks to register a failing stock where the rules only warn.
 */
export type ReadyGate = (
  stock: { symbol: string; name: string },
  force: boolean,
) => Promise<string | undefined>

const VERSION = 3

function isText(value: unknown): value is string {
  return typeof value === 'string'
}
function note(value: unknown): UserNote {
  const item = value as UserNote | undefined
  if (!item || !isText(item.text) || (item.updatedAt !== undefined && !isText(item.updatedAt)))
    throw new Error('메모 저장 형식 오류')
  return { text: item.text, updatedAt: item.updatedAt }
}
function unique<T extends { symbol: string }>(items: T[], valid: (item: T) => boolean) {
  const seen = new Set<string>()
  for (const item of items) {
    if (!item || !/^[A-Z0-9]{6}$/.test(item.symbol) || seen.has(item.symbol) || !valid(item))
      throw new Error('관심종목 저장 항목 오류')
    seen.add(item.symbol)
  }
  return items
}

export class WatchlistService {
  private state: WatchState
  private timer?: ReturnType<typeof setInterval>
  private poll?: Promise<void>
  private saving = Promise.resolve()
  private nextRank = 0
  private disposed = false
  private file: string
  private market: MarketReader
  private changed: (state: WatchState) => void
  private now: () => number
  private gate?: ReadyGate
  constructor(
    file: string,
    market: MarketReader,
    changed: (state: WatchState) => void,
    now: () => number = Date.now,
    gate?: ReadyGate,
  ) {
    this.file = file
    this.market = market
    this.changed = changed
    this.now = now
    this.gate = gate
    this.state = {
      revision: 0,
      collecting: true,
      stocks: [],
      candidateDay: koreaDay(now()),
      candidates: [],
      marketNote: { text: '' },
      principles: { text: '' },
      context: structuredClone(DEFAULT_CONTEXT),
    }
  }

  async initialize(schedule = true) {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'))
      if (data.version === 1 || data.version === 2) {
        // Versions 1-2 held automatically collected stocks and AI analyses, not user picks.
        await rename(this.file, `${this.file}.v${data.version}-${this.now()}`)
      } else this.restore(data)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        await rename(this.file, `${this.file}.damaged-${this.now()}`).catch(() => {})
        this.state.error = '저장된 관심종목을 읽지 못했습니다. 원본을 별도 보관했습니다.'
      }
    }
    if (this.rollDay()) await this.save()
    this.publish()
    if (schedule) {
      this.timer = setInterval(() => void this.tick(), 1000)
      this.timer.unref()
      void this.tick()
    }
  }
  /** Validates the whole file before replacing any in-memory state. */
  private restore(data: Record<string, unknown>) {
    if (data.version !== VERSION) throw new Error('관심종목 저장 버전 오류')
    if (
      typeof data.collecting !== 'boolean' ||
      !Array.isArray(data.stocks) ||
      !Array.isArray(data.candidates) ||
      !/^\d{8}$/.test(String(data.candidateDay))
    )
      throw new Error('관심종목 저장 형식 오류')
    // Files written before the ready list existed have no tier: those stocks are observed.
    const stocks = unique<WatchStock>(
      data.stocks as WatchStock[],
      (item) =>
        isText(item.name) &&
        isText(item.addedAt) &&
        isText(item.comment) &&
        (item.commentUpdatedAt === undefined || isText(item.commentUpdatedAt)) &&
        (item.tier === undefined || item.tier === 'watch' || item.tier === 'ready') &&
        (item.readyAt === undefined || isText(item.readyAt)),
    ).map((item) => ({ ...item, tier: item.tier ?? 'watch' }))
    const candidates = unique<WatchCandidate>(
      data.candidates as WatchCandidate[],
      (item) =>
        isText(item.name) &&
        isText(item.firstSeenAt) &&
        isText(item.lastSeenAt) &&
        Number.isInteger(item.bestRank) &&
        Number.isInteger(item.hits),
    ).map((item) => ({ ...item, rank: undefined }))
    const marketNote = note(data.marketNote)
    const principles = note(data.principles)
    // Files written before AI context settings existed use the defaults.
    const context =
      data.context === undefined
        ? structuredClone(DEFAULT_CONTEXT)
        : parseContextSettings(data.context)
    Object.assign(this.state, {
      context,
      collecting: data.collecting,
      stocks,
      candidates,
      candidateDay: String(data.candidateDay),
      marketNote,
      principles,
      rankingCheckedAt: isText(data.rankingCheckedAt) ? data.rankingCheckedAt : undefined,
      rankingSourceAt: isText(data.rankingSourceAt) ? data.rankingSourceAt : undefined,
    })
  }
  snapshot() {
    return structuredClone(this.state)
  }
  private publish() {
    if (!this.disposed) {
      this.state.revision++
      this.changed(this.snapshot())
    }
  }
  private save() {
    const content = JSON.stringify({
      version: VERSION,
      collecting: this.state.collecting,
      stocks: this.state.stocks,
      candidateDay: this.state.candidateDay,
      candidates: this.state.candidates,
      marketNote: this.state.marketNote,
      principles: this.state.principles,
      context: this.state.context,
      rankingCheckedAt: this.state.rankingCheckedAt,
      rankingSourceAt: this.state.rankingSourceAt,
    })
    this.saving = this.saving
      .catch(() => {})
      .then(async () => {
        await writeFile(`${this.file}.tmp`, content, { mode: 0o600 })
        await rename(`${this.file}.tmp`, this.file)
      })
    return this.saving
  }
  /** Candidates are per Korean trading day; a new day starts an empty list. */
  private rollDay() {
    const day = koreaDay(this.now())
    if (this.state.candidateDay === day) return false
    this.state.candidateDay = day
    this.state.candidates = []
    this.state.rankingSourceAt = undefined
    return true
  }
  /** Runs the registration rules before a stock enters the ready list. */
  private async admit(stock: { symbol: string; name: string }, force: boolean) {
    const reason = await this.gate?.(stock, force)
    if (reason) throw new Error(reason)
    if (this.disposed) throw new Error('앱이 종료되었습니다.')
  }
  async command(command: WatchCommand) {
    if (this.disposed) throw new Error('앱이 종료되었습니다.')
    switch (command.type) {
      case 'add': {
        const tier: WatchTier = command.tier ?? 'watch'
        const listed = this.state.stocks.find((item) => item.symbol === command.symbol)
        if (listed)
          throw new Error(
            `이미 ${listed.tier === 'ready' ? '준비된 종목' : '관찰종목'}에 있습니다.`,
          )
        if (tier === 'ready') await this.admit(command, command.force === true)
        if (this.state.stocks.some((item) => item.symbol === command.symbol)) return
        const stamp = new Date(this.now()).toISOString()
        this.state.stocks.push({
          symbol: command.symbol,
          name: command.name,
          addedAt: stamp,
          comment: '',
          tier,
          ...(tier === 'ready' ? { readyAt: stamp } : {}),
        })
        break
      }
      case 'move': {
        const found = this.state.stocks.find((item) => item.symbol === command.symbol)
        if (!found) throw new Error('관심종목을 찾지 못했습니다.')
        if (found.tier === command.tier) return
        if (command.tier === 'ready') await this.admit(found, command.force === true)
        // The list may have changed while the rules were checked.
        const stock = this.state.stocks.find((item) => item.symbol === command.symbol)
        if (!stock) throw new Error('관심종목을 찾지 못했습니다.')
        stock.tier = command.tier
        stock.readyAt = command.tier === 'ready' ? new Date(this.now()).toISOString() : undefined
        break
      }
      case 'reset-ready': {
        if (!this.state.stocks.some((item) => item.tier === 'ready')) return
        for (const stock of this.state.stocks) {
          stock.tier = 'watch'
          stock.readyAt = undefined
        }
        break
      }
      case 'remove': {
        const index = this.state.stocks.findIndex((item) => item.symbol === command.symbol)
        if (index < 0) throw new Error('관심종목을 찾지 못했습니다.')
        this.state.stocks.splice(index, 1)
        break
      }
      case 'comment': {
        const stock = this.state.stocks.find((item) => item.symbol === command.symbol)
        if (!stock) throw new Error('관심종목을 찾지 못했습니다.')
        if (stock.comment === command.text) return
        stock.comment = command.text
        stock.commentUpdatedAt = new Date(this.now()).toISOString()
        break
      }
      case 'market-note':
      case 'principles': {
        const key = command.type === 'market-note' ? 'marketNote' : 'principles'
        if (this.state[key].text === command.text) return
        this.state[key] = { text: command.text, updatedAt: new Date(this.now()).toISOString() }
        break
      }
      case 'context': {
        this.state.context = structuredClone(command.settings)
        break
      }
      case 'collect': {
        this.state.collecting = command.enabled
        this.state.nextRankingAt = undefined
        this.nextRank = 0
        break
      }
      case 'refresh': {
        this.nextRank = 0
        await this.tick()
        return
      }
    }
    await this.save()
    this.publish()
  }
  tick(): Promise<void> {
    if (this.poll) return this.poll
    this.poll = this.tickOnce()
      .catch((error) => {
        if (!this.disposed) {
          this.state.error = error instanceof Error ? error.message : '후보군 갱신 실패'
          this.publish()
        }
      })
      .finally(() => {
        this.poll = undefined
      })
    return this.poll
  }
  private async tickOnce() {
    if (this.disposed) return
    if (this.rollDay()) {
      await this.save()
      this.publish()
    }
    if (!this.state.collecting) return
    const connection = this.market.snapshot().connection
    if (!connection.configured || connection.error) {
      const message = connection.error || '설정 → 증권사에서 키움을 연결해 주세요.'
      if (message !== this.state.error) {
        this.state.error = message
        this.publish()
      }
      return
    }
    if (this.now() < this.nextRank) return
    this.nextRank = this.now() + CANDIDATE_INTERVAL
    this.state.nextRankingAt = new Date(this.nextRank).toISOString()
    const rows = await this.market.watchRanking()
    if (this.disposed || !this.state.collecting) return
    this.rollDay()
    const stamp = new Date(this.now()).toISOString()
    for (const item of this.state.candidates) item.rank = undefined
    const seen = new Set<string>()
    for (const row of rows) {
      const entry = rankingEntry(row)
      if (!entry || seen.has(entry.symbol)) continue
      seen.add(entry.symbol)
      let candidate = this.state.candidates.find((item) => item.symbol === entry.symbol)
      if (!candidate) {
        candidate = {
          symbol: entry.symbol,
          name: entry.name,
          firstSeenAt: stamp,
          lastSeenAt: stamp,
          bestRank: entry.rank,
          hits: 0,
        }
        this.state.candidates.push(candidate)
      }
      candidate.name = entry.name
      candidate.rank = entry.rank
      candidate.bestRank = Math.min(candidate.bestRank, entry.rank)
      candidate.lastSeenAt = stamp
      candidate.hits++
    }
    this.state.rankingCheckedAt = stamp
    const first = rows.find(
      (row) => /^\d{8}$/.test(String(row.dt)) && /^\d{6}$/.test(String(row.tm)),
    )
    this.state.rankingSourceAt = first ? `${first.dt}${first.tm}` : undefined
    const listed = new Set<string>()
    this.state.ranking = {
      checkedAt: stamp,
      sourceAt: this.state.rankingSourceAt,
      items: rows
        .map(rankingItem)
        .filter((item): item is NonNullable<typeof item> => {
          if (!item || listed.has(item.symbol)) return false
          listed.add(item.symbol)
          return true
        })
        .sort((a, b) => a.rank - b.rank)
        .slice(0, 30),
    }
    this.state.error = undefined
    await this.save()
    this.publish()
  }
  async dispose() {
    this.disposed = true
    clearInterval(this.timer)
    await this.poll
    await this.saving.catch(() => {})
  }
}
