import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DEFAULT_CONTEXT, parseContextSettings } from '../shared/market-context.ts'
import { parseSignalConditions } from '../shared/ready.ts'
import { parseReadyBuyLimits } from '../shared/ready-buy.ts'
import {
  CANDIDATE_INTERVAL,
  koreaDay,
  rankingEntry,
  rankingItem,
  reorderWatchStocks,
  type UserNote,
  type WatchCandidate,
  type WatchCommand,
  type WatchState,
  type WatchStock,
  type WatchTier,
} from '../shared/watchlist.ts'
import { RationaleStore } from './rationale-store.ts'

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
  private rationales?: RationaleStore
  private timer?: ReturnType<typeof setInterval>
  private poll?: Promise<void>
  private saving = Promise.resolve()
  private commands = Promise.resolve()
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
    this.rationales = new RationaleStore(`${this.file}.rationales.sqlite`, this.now())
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
    ).map(({ buyLimits, buyLimitsSetAt, signalConditions, rationale: _ignore, ...item }) => {
      const stock: WatchStock = { ...item, tier: item.tier ?? 'watch' }
      if (!Number.isSafeInteger(stock.listPosition) || (stock.listPosition ?? -1) < 0)
        delete stock.listPosition
      if (stock.tier === 'ready' && signalConditions) {
        try {
          stock.signalConditions = parseSignalConditions(signalConditions)
        } catch {
          // A missing or invalid set silences this stock only. Preserve buy limits and notes.
        }
      }
      if (stock.tier === 'ready' && buyLimits) {
        try {
          stock.buyLimits = parseReadyBuyLimits(buyLimits)
          if (isText(buyLimitsSetAt) && Number.isFinite(Date.parse(buyLimitsSetAt)))
            stock.buyLimitsSetAt = buyLimitsSetAt
        } catch {
          // Keep this entry blocked without discarding the rest of the watchlist.
        }
      }
      return stock
    })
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
    const state = structuredClone(this.state)
    const now = this.now()
    for (const stock of state.stocks) {
      if (stock.tier !== 'ready') continue
      const entry = this.rationales?.today(stock.symbol, now, stock.readyAt ?? stock.addedAt)
      if (entry) stock.rationale = entry
    }
    return state
  }
  rationaleHistory(symbol: string) {
    return this.rationales?.history(symbol) ?? []
  }
  rationaleAt(symbol: string, placedAt?: string) {
    const stock = this.state.stocks.find((item) => item.symbol === symbol && item.tier === 'ready')
    if (!stock || !this.rationales) return
    const since = stock.readyAt ?? stock.addedAt
    return placedAt
      ? this.rationales.atOrder(symbol, placedAt, since)
      : this.rationales.today(symbol, this.now(), since)?.verdict
  }
  private publish() {
    if (!this.disposed) {
      this.state.revision++
      this.changed(this.snapshot())
    }
  }
  private save(stocks?: WatchStock[]) {
    this.saving = this.saving
      .catch(() => {})
      .then(async () => {
        // Background ranking saves must include any stock writes committed before them.
        const content = JSON.stringify({
          version: VERSION,
          collecting: this.state.collecting,
          stocks: stocks ?? this.state.stocks,
          candidateDay: this.state.candidateDay,
          candidates: this.state.candidates,
          marketNote: this.state.marketNote,
          principles: this.state.principles,
          context: this.state.context,
          rankingCheckedAt: this.state.rankingCheckedAt,
          rankingSourceAt: this.state.rankingSourceAt,
        })
        await writeFile(`${this.file}.tmp`, content, { mode: 0o600 })
        await rename(`${this.file}.tmp`, this.file)
        // Order guards and alerts only see limits that really made it to disk.
        if (stocks) this.state.stocks = stocks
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
  private observe(stock: WatchStock) {
    stock.tier = 'watch'
    delete stock.listPosition
    delete stock.readyAt
    delete stock.buyLimits
    delete stock.buyLimitsSetAt
    delete stock.signalConditions
  }
  command(command: WatchCommand) {
    const result = this.commands.then(() => this.applyCommand(command))
    this.commands = result.catch(() => {})
    return result
  }
  private async applyCommand(command: WatchCommand) {
    const stocks = structuredClone(this.state.stocks)
    if (this.disposed) throw new Error('앱이 종료되었습니다.')
    switch (command.type) {
      case 'add': {
        const tier: WatchTier = command.tier ?? 'watch'
        const listed = stocks.find((item) => item.symbol === command.symbol)
        if (listed)
          throw new Error(
            `이미 ${listed.tier === 'ready' ? '준비된 종목' : '관찰종목'}에 있습니다.`,
          )
        if (tier === 'ready') await this.admit(command, command.force === true)
        const stamp = new Date(this.now()).toISOString()
        stocks.push({
          symbol: command.symbol,
          name: command.name,
          addedAt: stamp,
          comment: '',
          tier,
          ...(tier === 'ready'
            ? {
                readyAt: stamp,
                buyLimits: parseReadyBuyLimits(command.buyLimits),
                buyLimitsSetAt: stamp,
                signalConditions: parseSignalConditions(command.signalConditions),
              }
            : {}),
        })
        break
      }
      case 'reorder':
        reorderWatchStocks(stocks, command)
        break
      case 'move': {
        const stock = stocks.find((item) => item.symbol === command.symbol)
        if (!stock) throw new Error('관심종목을 찾지 못했습니다.')
        if (stock.tier === command.tier) return
        if (command.tier === 'ready') await this.admit(stock, command.force === true)
        if (command.tier === 'ready') {
          stock.buyLimits = parseReadyBuyLimits(command.buyLimits)
          stock.signalConditions = parseSignalConditions(command.signalConditions)
          stock.readyAt = stock.buyLimitsSetAt = new Date(this.now()).toISOString()
          delete stock.listPosition
          stock.tier = 'ready'
        } else this.observe(stock)
        break
      }
      case 'signal-conditions': {
        const stock = stocks.find((item) => item.symbol === command.symbol)
        if (stock?.tier !== 'ready')
          throw new Error('준비된 종목에서만 특이점 감지 조건을 설정할 수 있습니다.')
        stock.signalConditions = parseSignalConditions(command.conditions)
        break
      }
      case 'buy-limits': {
        const updates = Object.entries(command.limits).map(([symbol, value]) => {
          const stock = stocks.find((item) => item.symbol === symbol)
          if (stock?.tier !== 'ready') throw new Error(`${symbol}은(는) 준비된 종목에 없습니다.`)
          const limits = parseReadyBuyLimits(value)
          // Switching off never discards an existing pair, even from a minimal update.
          if (limits.enabled === false && limits.yearPercent === undefined && stock.buyLimits) {
            return { stock, limits: { ...stock.buyLimits, enabled: false as const } }
          }
          return { stock, limits }
        })
        const stamp = new Date(this.now()).toISOString()
        for (const { stock, limits } of updates) {
          stock.buyLimits = limits
          stock.buyLimitsSetAt = stamp
        }
        break
      }
      case 'reset-ready': {
        if (!stocks.some((item) => item.tier === 'ready')) return
        for (const stock of stocks) if (stock.tier === 'ready') this.observe(stock)
        break
      }
      case 'remove': {
        const index = stocks.findIndex((item) => item.symbol === command.symbol)
        if (index < 0) throw new Error('관심종목을 찾지 못했습니다.')
        stocks.splice(index, 1)
        break
      }
      case 'rationale': {
        const stock = stocks.find((item) => item.symbol === command.symbol && item.tier === 'ready')
        if (!stock || !this.rationales) throw new Error('준비된 종목만 명분을 기록할 수 있습니다.')
        this.rationales.save(stock.symbol, command, this.now())
        this.publish()
        return
      }
      case 'comment': {
        const stock = stocks.find((item) => item.symbol === command.symbol)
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
    await this.save(stocks)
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
    await this.commands
    await this.poll
    await this.saving.catch(() => {})
    this.rationales?.close()
  }
}
