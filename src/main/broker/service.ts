import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type ApiOrder, getApiDefinition } from '../../../resources/cli/api.mjs'
import {
  type AccountSnapshot,
  kiwoomNumber,
  parseBalance,
  parseOpenOrders,
  parseTrades,
} from '../../shared/account.ts'
import {
  type BrokerCommand,
  BrokerError,
  type BrokerQuery,
  type BrokerResult,
  type BrokerState,
  SYMBOL_MARKETS,
} from '../../shared/broker.ts'
import { kstDate } from '../../shared/daily-bars.ts'
import { orderKey, type SellRoute } from '../../shared/force-sell.ts'
import {
  normalizedSymbol,
  type OrderReceipt,
  openOrders,
  parseNativeOrder,
  parseTradeCommand,
  type TradeCommand,
  type TradingState,
} from '../../shared/orders.ts'
import {
  type BuyLimit,
  buyLimitAmount,
  orderRuleViolation,
  type TradingSettings,
  type WatchScope,
} from '../../shared/trading-settings.ts'
import { catalogStale, SymbolCatalog, type SymbolRecord } from './catalog.ts'
import { KiwoomClient, KiwoomRequestError } from './kiwoom.ts'
import { BrokerVault, type Cipher } from './vault.ts'

export class BrokerService {
  private vault: BrokerVault
  private catalog!: SymbolCatalog
  private connection?: KiwoomClient
  private connectionState: BrokerState['connection'] = { configured: false, connected: false }
  private syncing?: Promise<void>
  private syncError?: string
  private timer?: ReturnType<typeof setInterval>
  private lastAttempt = 0
  private lastMiss = 0
  private disposed = false
  private managing = false
  private scheduled = true
  private maintenance?: Promise<void>
  private automaticBlocked = false
  private generation = 0
  private directory: string
  private changed: (state: BrokerState) => void
  private fetcher: typeof fetch
  private now: () => number
  private requestInterval?: number
  constructor(
    directory: string,
    cipher: Cipher,
    changed: (state: BrokerState) => void = () => {},
    fetcher: typeof fetch = fetch,
    now: () => number = Date.now,
    requestInterval?: number,
  ) {
    this.directory = directory
    this.changed = changed
    this.fetcher = fetcher
    this.now = now
    this.requestInterval = requestInterval
    this.vault = new BrokerVault(directory, cipher)
  }

  async initialize(schedule = true) {
    this.scheduled = schedule
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    this.catalog = new SymbolCatalog(join(this.directory, 'symbols.sqlite'))
    try {
      await this.vault.load()
    } catch (error) {
      this.connectionState.error = this.message(error)
    }
    await this.loadPlaced()
    this.publish()
    if (schedule) {
      this.timer = setInterval(() => this.maintain(), 60_000)
      this.timer.unref()
      this.maintain()
    }
  }

  snapshot(): BrokerState {
    const credentials = this.vault.credentials
    const connection = {
      ...this.connectionState,
      configured: Boolean(credentials),
      expiresAt: credentials?.expiresAt,
      connected: Boolean(
        credentials?.token &&
          credentials.expiresAt &&
          Date.parse(credentials.expiresAt) > this.now() &&
          !this.connectionState.error,
      ),
    }
    return {
      busy: this.managing,
      connection,
      secureStorage: this.vault.available,
      symbols: {
        ...this.catalog.status(),
        syncing: Boolean(this.syncing),
        error: this.syncError,
        markets: Object.values(SYMBOL_MARKETS),
      },
    }
  }
  stockSymbols() {
    return this.catalog.mentions()
  }
  private publish() {
    if (!this.disposed) this.changed(this.snapshot())
  }
  private message(error: unknown) {
    let message =
      error instanceof BrokerError
        ? error.message
        : '요청을 처리하지 못했습니다. 네트워크와 저장소 권한을 확인해 주세요.'
    if (this.connection) message = this.connection.redact(message)
    return message
  }
  private client() {
    if (this.disposed) throw new BrokerError('APP_CLOSED', 'ATS 앱이 종료되었습니다.')
    const credentials = this.vault.credentials
    if (!credentials)
      throw new BrokerError(
        'NOT_CONFIGURED',
        'ATS 설정 → 증권사에서 키움 앱키와 시크릿키를 입력해 주세요.',
      )
    let client = this.connection
    if (!client) {
      client = new KiwoomClient(
        credentials,
        async () => {
          await this.vault.save()
          this.publish()
        },
        this.fetcher,
        this.now,
        this.requestInterval,
      )
      this.connection = client
    }
    return client
  }

  async realtimeToken(renew = false) {
    if (this.managing) throw new Error('연결 설정 변경 중입니다.')
    const client = this.client()
    if (renew) {
      delete client.credentials.token
      delete client.credentials.expiresAt
    }
    return client.token()
  }

  private maintain() {
    if (
      !this.scheduled ||
      this.maintenance ||
      this.disposed ||
      this.managing ||
      this.automaticBlocked ||
      !this.vault.credentials
    )
      return
    if (this.now() - this.lastAttempt < 5 * 60_000) return
    this.lastAttempt = this.now()
    this.maintenance = this.client()
      .token()
      .then(() => {
        if (this.disposed || this.managing) return
        this.connectionState.error = undefined
        this.publish()
        if (catalogStale(this.catalog.status().updatedAt, this.now())) return this.syncSymbols()
      })
      .catch((error) => {
        if (this.disposed || this.managing) return
        this.blockAutomaticRetry(error)
        this.connectionState.error = this.message(error)
        this.publish()
      })
      .finally(() => {
        this.maintenance = undefined
      })
  }

  private blockAutomaticRetry(error: unknown) {
    if (
      error instanceof BrokerError &&
      ['8001', '8002', '8010', '8030', '8031'].includes(error.code)
    )
      this.automaticBlocked = true
  }

  async command(command: BrokerCommand) {
    if (this.disposed) throw new BrokerError('APP_CLOSED', '앱이 종료되었습니다.')
    if (command.type === 'sync') {
      await this.syncSymbols()
      return
    }
    if (this.orderPending) throw new BrokerError('BUSY', 'Order is in progress.')
    if (this.managing) throw new BrokerError('BUSY', '연결 설정을 처리하고 있습니다.')
    this.managing = true
    try {
      if (command.type === 'check') {
        await this.check()
        return
      }
      this.generation++
      this.cache.clear()
      this.pending.clear()
      this.connection?.dispose()
      await this.syncing?.catch(() => {})
      await this.maintenance
      this.connection = undefined
      const previous = this.vault.credentials
      this.vault.credentials =
        command.type === 'save'
          ? { appKey: command.appKey, secretKey: command.secretKey }
          : undefined
      try {
        await this.vault.save()
      } catch (error) {
        this.vault.credentials = previous
        throw error
      }
      this.connectionState = { configured: Boolean(this.vault.credentials), connected: false }
      this.syncError = undefined
      this.automaticBlocked = false
      this.lastAttempt = 0
      this.publish()
      if (command.type === 'save') await this.check()
    } finally {
      this.managing = false
      this.publish()
      this.maintain()
    }
  }

  private async check() {
    try {
      await this.client().page('ka10001', '/api/dostk/stkinfo', { stk_cd: '005930' })
      this.connectionState = {
        configured: true,
        connected: true,
        checkedAt: new Date(this.now()).toISOString(),
      }
      this.automaticBlocked = false
    } catch (error) {
      this.blockAutomaticRetry(error)
      this.connectionState.error = this.message(error)
      throw new BrokerError(
        error instanceof BrokerError ? error.code : 'CONNECTION_FAILED',
        this.message(error),
      )
    } finally {
      this.publish()
    }
  }

  syncSymbols(): Promise<void> {
    if (this.syncing) return this.syncing
    const client = this.client()
    this.syncError = undefined
    this.lastAttempt = this.now()
    this.syncing = (async () => {
      const rows = new Map<string, SymbolRecord>()
      for (const [market, label] of Object.entries(SYMBOL_MARKETS)) {
        const result = await client.allPages(
          'ka10099',
          '/api/dostk/stkinfo',
          { mrkt_tp: market },
          'list',
        )
        const list = result.list as Record<string, unknown>[]
        if (!list.length)
          throw new BrokerError(
            'EMPTY_CATALOG',
            `${label} 종목 목록이 비어 있어 기존 데이터를 유지했습니다.`,
          )
        for (const row of list) {
          if (
            typeof row.code !== 'string' ||
            !/^[A-Za-z0-9]{6}$/.test(row.code) ||
            typeof row.name !== 'string' ||
            !row.name.trim()
          )
            throw new BrokerError(
              'INVALID_RESPONSE',
              '종목 목록의 필수 정보가 없어 기존 데이터를 유지했습니다.',
            )
          const code = row.code.toUpperCase()
          rows.set(`${market}:${code}`, {
            code,
            name: row.name.trim(),
            market,
            marketName: label,
            state: String(row.state ?? ''),
            nxt: row.nxtEnable === 'Y',
          })
        }
      }
      if (this.disposed) return
      this.catalog.replace([...rows.values()], new Date(this.now()).toISOString())
    })()
      .catch((error) => {
        this.syncError = this.message(error)
        throw new BrokerError(
          error instanceof BrokerError ? error.code : 'SYNC_FAILED',
          this.syncError,
        )
      })
      .finally(() => {
        this.syncing = undefined
        this.publish()
      })
    this.publish()
    return this.syncing
  }

  private async openOrdersFor(symbol: string) {
    const result = await this.client().allPages(
      'ka10075',
      '/api/dostk/acnt',
      {
        all_stk_tp: '1',
        trde_tp: '0',
        stex_tp: '0',
        stk_cd: symbol,
      },
      'oso',
      true,
    )
    return openOrders(result.oso as Record<string, unknown>[], symbol)
  }
  async tradingState(symbol: unknown): Promise<TradingState> {
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{6}$/.test(symbol))
      throw new Error('종목코드를 확인해 주세요.')
    if (this.managing) throw new Error('연결 설정을 변경 중입니다.')
    const generation = this.generation
    const client = this.client()
    const state: TradingState = {
      symbol,
      fetchedAt: new Date(this.now()).toISOString(),
      errors: {},
    }
    try {
      state.open = await this.openOrdersFor(symbol)
    } catch (error) {
      state.errors.open = this.message(error)
    }
    try {
      const result = await client.allPages(
        'ka10076',
        '/api/dostk/acnt',
        {
          qry_tp: '1',
          sell_tp: '0',
          stex_tp: '0',
          stk_cd: symbol,
          ord_no: '',
        },
        'cntr',
        true,
      )
      state.fills = (result.cntr as Record<string, unknown>[])
        .filter((row) => normalizedSymbol(row.stk_cd) === symbol)
        .map((row) => ({
          number: String(row.ord_no ?? ''),
          side: String(row.io_tp_nm ?? ''),
          price: String(row.cntr_pric ?? ''),
          quantity: String(row.cntr_qty ?? ''),
          time: String(row.ord_tm ?? ''),
          status: String(row.ord_stt ?? ''),
        }))
    } catch (error) {
      state.errors.fills = this.message(error)
    }
    try {
      const result = await client.allPages(
        'kt00018',
        '/api/dostk/acnt',
        { qry_tp: '2', dmst_stex_tp: 'KRX' },
        'acnt_evlt_remn_indv_tot',
        true,
      )
      state.positions = (result.acnt_evlt_remn_indv_tot as Record<string, unknown>[])
        .filter((row) => normalizedSymbol(row.stk_cd) === symbol)
        .map((row) => ({
          quantity: String(row.rmnd_qty ?? ''),
          available: String(row.trde_able_qty ?? ''),
          average: String(row.pur_pric ?? ''),
          profit: String(row.evltv_prft ?? ''),
          returnRate: String(row.prft_rt ?? ''),
          credit: String(row.crd_tp_nm ?? row.crd_tp ?? ''),
        }))
    } catch (error) {
      state.errors.positions = this.message(error)
    }
    state.buyLimit = await this.buyLimit()
    for (const side of ['buy', 'sell'] as const) {
      const violation = this.ruleViolation(side, symbol)
      if (violation) state.blocked = { ...state.blocked, [side]: violation }
    }
    if (generation !== this.generation)
      throw new Error('계좌 연결이 변경되었습니다. 다시 조회해 주세요.')
    state.fetchedAt = new Date(this.now()).toISOString()
    return state
  }

  private rules?: {
    settings: () => Pick<TradingSettings, 'pyramiding'> &
      Partial<Pick<TradingSettings, 'symbols' | 'buyWindow'>>
    price?: (symbol: string) => number | null | undefined
    /** Watchlist and today's candidate codes for the symbol rules. */
    watch?: () => WatchScope | undefined
  }
  private assets?: { at: number; value: bigint }
  /** Strategy rules enforced on every stock buy, including agent CLI orders. */
  setTradingRules(rules: NonNullable<BrokerService['rules']>) {
    this.rules = rules
  }
  /** Estimated total assets (ka01690 추정자산 for today), cached briefly. */
  private async estimatedAssets(client: KiwoomClient, fresh = false) {
    if (!fresh && this.assets && this.now() - this.assets.at < 10_000) return this.assets.value
    const day = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(new Date(this.now()))
      .replaceAll('-', '')
    const data = await client.allPages('ka01690', '/api/dostk/acnt', { qry_dt: day }, 'day_bal_rt')
    const raw = String(data.day_stk_asst ?? '')
      .trim()
      .replace(/^\+/, '')
    if (!/^\d+$/.test(raw) || BigInt(raw) <= 0n)
      throw new BrokerError(
        'BUY_LIMIT_UNAVAILABLE',
        '추정자산을 확인하지 못해 피라미딩 한도를 계산할 수 없습니다.',
      )
    this.assets = { at: this.now(), value: BigInt(raw) }
    return this.assets.value
  }
  /** Current per-order buy cap for display; never throws. */
  async buyLimit(): Promise<BuyLimit> {
    const pyramiding = this.rules?.settings().pyramiding
    if (!pyramiding?.enabled) return { enabled: false, percent: pyramiding?.maxBuyPercent ?? 0 }
    try {
      const assets = await this.estimatedAssets(this.client())
      return {
        enabled: true,
        percent: pyramiding.maxBuyPercent,
        assets: assets.toString(),
        maxAmount: buyLimitAmount(assets, pyramiding.maxBuyPercent).toString(),
      }
    } catch (error) {
      return { enabled: true, percent: pyramiding.maxBuyPercent, error: this.message(error) }
    }
  }
  private ruleViolation(side: 'buy' | 'sell', symbol: string) {
    const settings = this.rules?.settings()
    if (!settings?.symbols || !settings.buyWindow) return undefined
    const watch = this.rules?.watch?.()
    if (side === 'buy' && this.rules?.watch && !watch)
      return {
        code: 'READY_BUY_PENDING',
        message: '준비된 종목과 당일 매수 조건을 불러오는 중입니다.',
      }
    return orderRuleViolation(
      { symbols: settings.symbols, buyWindow: settings.buyWindow },
      side,
      normalizedSymbol(symbol),
      watch,
      this.now(),
    )
  }
  /** Rejects a new stock order the symbol or buy-time rules forbid (cancels never pass here). */
  private modifiesBuy(side: string) {
    if (side.includes('매수')) return true
    if (this.rules && !side.includes('매도'))
      throw new BrokerError(
        'ORDER_CHANGED',
        '원주문의 매수·매도 구분을 확인할 수 없어 정정할 수 없습니다.',
      )
    return false
  }
  private enforceOrderRules(side: 'buy' | 'sell', symbol: string) {
    const violation = this.ruleViolation(side, symbol)
    if (violation) throw new BrokerError(violation.code, violation.message)
  }
  /**
   * Rejects a stock buy whose amount exceeds the pyramiding cap. Market orders without a price
   * are valued at the cached quote; without one they are rejected rather than left unchecked.
   */
  private async enforceBuyLimit(
    client: KiwoomClient,
    symbol: string,
    quantity: string,
    price: string | undefined,
  ) {
    const pyramiding = this.rules?.settings().pyramiding
    if (!pyramiding?.enabled) return
    const unit =
      price && /^\d+$/.test(price) && BigInt(price) > 0n
        ? BigInt(price)
        : (() => {
            const quote = this.rules?.price?.(symbol)
            if (!quote || !Number.isFinite(quote) || quote <= 0)
              throw new BrokerError(
                'BUY_LIMIT_UNAVAILABLE',
                '피라미딩 한도를 확인할 주문 가격이 없습니다. 지정가로 주문해 주세요.',
              )
            return BigInt(Math.ceil(quote))
          })()
    if (!/^\d+$/.test(quantity))
      throw new BrokerError('INVALID_INPUT', '주문 수량을 확인해 주세요.')
    const amount = unit * BigInt(quantity)
    const limit = buyLimitAmount(await this.estimatedAssets(client, true), pyramiding.maxBuyPercent)
    if (amount > limit)
      throw new BrokerError(
        'BUY_LIMIT_EXCEEDED',
        `피라미딩 전략 한도 초과: 1회 최대 매수 ${limit.toLocaleString('ko-KR')}원(추정자산의 ${pyramiding.maxBuyPercent}%)을 넘습니다. 주문 금액 ${amount.toLocaleString('ko-KR')}원, 최대 ${unit > 0n ? (limit / unit).toLocaleString('ko-KR') : '0'}주.`,
      )
  }

  /**
   * Account-wide holdings (ka01690), today's executions (ka10076) and open orders (ka10075).
   * Each part fails independently so one throttled TR does not drop the others.
   */
  async accountParts(): Promise<
    Pick<AccountSnapshot, 'summary' | 'holdings' | 'trades' | 'openOrders' | 'errors'>
  > {
    if (this.managing) throw new BrokerError('BUSY', '연결 설정을 변경 중입니다.')
    const client = this.client()
    const generation = this.generation
    const day = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(new Date(this.now()))
      .replaceAll('-', '')
    const result: Awaited<ReturnType<BrokerService['accountParts']>> = { errors: {} }
    try {
      const balance = parseBalance(
        await client.allPages('ka01690', '/api/dostk/acnt', { qry_dt: day }, 'day_bal_rt'),
      )
      result.summary = balance.summary
      result.holdings = balance.holdings
      if (balance.summary.assets && balance.summary.assets > 0)
        this.assets = { at: this.now(), value: BigInt(Math.round(balance.summary.assets)) }
    } catch (error) {
      result.errors.holdings = this.message(error)
    }
    try {
      const data = await client.allPages(
        'ka10076',
        '/api/dostk/acnt',
        { qry_tp: '0', sell_tp: '0', stex_tp: '0', stk_cd: '', ord_no: '' },
        'cntr',
        true,
      )
      result.trades = parseTrades(data.cntr as Record<string, unknown>[])
    } catch (error) {
      result.errors.trades = this.message(error)
    }
    try {
      const data = await client.allPages(
        'ka10075',
        '/api/dostk/acnt',
        { all_stk_tp: '0', trde_tp: '0', stex_tp: '0', stk_cd: '' },
        'oso',
        true,
      )
      result.openOrders = parseOpenOrders(data.oso as Record<string, unknown>[])
    } catch (error) {
      result.errors.openOrders = this.message(error)
    }
    if (generation !== this.generation)
      throw new BrokerError('ACCOUNT_CHANGED', '계좌 연결이 변경되었습니다.')
    return result
  }

  private orderPending = false
  /** `day:order number` of orders ATS sent, so the forced-sell check never re-judges them. */
  private placed = new Set<string>()
  /** Restores today's sent order numbers from the order journal, so a restart keeps them. */
  private async loadPlaced() {
    const directory = join(this.directory, 'orders')
    const today = kstDate(this.now())
    const names = await readdir(directory).catch(() => [] as string[])
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      try {
        const file = join(directory, name)
        if (kstDate((await stat(file)).mtimeMs) !== today) continue
        const number = JSON.parse(await readFile(file, 'utf8'))?.receipt?.orderNumber
        if (typeof number === 'string' && /^\d+$/.test(number))
          this.placed.add(`${today}:${orderKey(number)}`)
      } catch {
        // An unreadable journal entry only means that order is judged like an outside order.
      }
    }
  }
  /** Whether ATS sent this order today (its rules were checked before sending). */
  sentByApp(orderNumber: string) {
    return this.placed.has(`${kstDate(this.now())}:${orderKey(orderNumber)}`)
  }
  /** An order is on its way and its number is not known yet. */
  sending() {
    return this.orderPending
  }
  async submitOrder(value: unknown): Promise<OrderReceipt> {
    const order = parseTradeCommand(value)
    if (!('kind' in order)) this.enforceOrderRules(order.side, order.symbol)
    if (!('kind' in order) && order.side === 'buy')
      await this.enforceBuyLimit(this.client(), order.symbol, order.quantity, order.price)
    return this.executeOrder(order, async (client) => {
      let apiId: string
      let body: Record<string, string>
      if ('kind' in order) {
        const latest = await this.openOrdersFor(order.symbol)
        const original = latest.find(
          (item) => item.number === order.originalOrderNumber && item.venue === order.venue,
        )
        if (!original || BigInt(order.quantity) > BigInt(original.remaining))
          throw new BrokerError(
            'ORDER_CHANGED',
            '미체결 주문 또는 잔량이 변경되었습니다. 새로고침 후 다시 확인해 주세요.',
          )
        // Raising a buy order's price can push it past the per-order cap.
        if (order.kind === 'modify' && this.modifiesBuy(original.side)) {
          await this.enforceBuyLimit(client, order.symbol, order.quantity, order.price)
          this.enforceOrderRules('buy', order.symbol)
        }
        apiId = order.kind === 'modify' ? 'kt10002' : 'kt10003'
        body = {
          dmst_stex_tp: order.venue,
          stk_cd: order.symbol,
          orig_ord_no: order.originalOrderNumber,
          ...(order.kind === 'modify'
            ? { mdfy_qty: order.quantity, mdfy_uv: order.price ?? '', mdfy_cond_uv: '' }
            : { cncl_qty: order.quantity }),
        }
      } else {
        // Settings or the day may have changed during the asset lookup and journal write.
        if (order.side === 'buy') this.enforceOrderRules('buy', order.symbol)
        apiId = order.side === 'buy' ? 'kt10000' : 'kt10001'
        body = {
          dmst_stex_tp: order.venue,
          stk_cd: order.symbol,
          ord_qty: order.quantity,
          ord_uv: order.price,
          trde_tp: '0',
          cond_uv: '',
        }
      }
      return { ...(await client.order(apiId, body)), apiId }
    })
  }

  async submitApiOrder(value: unknown): Promise<OrderReceipt> {
    const order = parseNativeOrder(value)
    const definition = getApiDefinition(order.apiId)
    if (
      (definition.action === 'buy' || definition.action === 'sell') &&
      definition.asset === 'stock'
    )
      this.enforceOrderRules(definition.action, String(order.body.stk_cd ?? ''))
    if (definition.action === 'buy' && definition.asset === 'stock')
      await this.enforceBuyLimit(
        this.client(),
        normalizedSymbol(order.body.stk_cd),
        String(order.body.ord_qty ?? ''),
        String(order.body.ord_uv ?? ''),
      )
    return this.executeOrder(order, async (client) => {
      const field = (name: string) => String(order.body[name] ?? '')
      if (definition.action === 'modify' || definition.action === 'cancel') {
        const symbol = field('stk_cd')
        const originalNumber = field('orig_ord_no')
        const quantity = BigInt(field(definition.action === 'modify' ? 'mdfy_qty' : 'cncl_qty'))
        let remaining: string | undefined
        if (definition.asset === 'gold') {
          const day = new Intl.DateTimeFormat('sv-SE', {
            timeZone: 'Asia/Seoul',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          })
            .format(new Date(this.now()))
            .replaceAll('-', '')
          const result = await client.allPages(
            'kt50075',
            '/api/dostk/acnt',
            {
              ord_dt: day,
              qry_tp: '1',
              mrkt_deal_tp: '5',
              stk_bond_tp: '0',
              sell_tp: '0',
              stk_cd: symbol,
              fr_ord_no: '',
              dmst_stex_tp: 'KRX',
            },
            'acnt_ord_oso_prst',
            true,
          )
          const original = (result.acnt_ord_oso_prst as Record<string, unknown>[]).find(
            (row) =>
              String(row.stk_cd) === symbol &&
              /^\d+$/.test(String(row.ord_no)) &&
              BigInt(String(row.ord_no)) === BigInt(originalNumber),
          )
          if (original && /^\+?\d+$/.test(String(original.ord_remnq)))
            remaining = String(original.ord_remnq)
        } else {
          const original = (await this.openOrdersFor(normalizedSymbol(symbol))).find(
            (item) =>
              /^\d+$/.test(item.number) &&
              BigInt(item.number) === BigInt(originalNumber) &&
              item.venue === field('dmst_stex_tp'),
          )
          remaining = original?.remaining
          if (
            definition.action === 'modify' &&
            original &&
            remaining !== undefined &&
            this.modifiesBuy(original.side)
          ) {
            await this.enforceBuyLimit(
              client,
              normalizedSymbol(symbol),
              quantity === 0n ? remaining : field('mdfy_qty'),
              field('mdfy_uv'),
            )
            this.enforceOrderRules('buy', symbol)
          }
        }
        if (remaining === undefined || BigInt(remaining) <= 0n || quantity > BigInt(remaining))
          throw new BrokerError('ORDER_CHANGED', '원주문·거래소·미체결 잔량을 다시 확인해 주세요.')
      }
      if (definition.action === 'buy' && definition.asset === 'stock')
        this.enforceOrderRules('buy', field('stk_cd'))
      return { ...(await client.order(order.apiId, order.body)), apiId: order.apiId }
    })
  }

  /** Whether the stock trades on NXT (catalog `nxtEnable`); unknown counts as no. */
  nxtTradable(symbol: string) {
    return this.catalog.search(symbol, 10).some((row) => row.code === symbol && row.nxt)
  }

  /**
   * Sell order for the forced-sell rule, shaped for the session: a KRX market order, the KRX
   * after-hours closing-price trade, or on NXT (pre/after-market takes limits only) a limit at
   * the day's lower limit, which trades at the best bids like a market order. It bypasses the
   * symbol scope (a rule-breaking buy may be outside the sell scope too) but keeps the request
   * journal and the one-order lock.
   */
  async forceSell(
    symbol: string,
    quantity: number,
    requestId: string,
    route: SellRoute = 'krx-market',
  ): Promise<OrderReceipt> {
    const base = { stk_cd: symbol, ord_qty: String(quantity) }
    let body: Record<string, string>
    if (route === 'nxt-floor') {
      const info = await this.client().page('ka10001', '/api/dostk/stkinfo', { stk_cd: symbol })
      const floor = Math.abs(kiwoomNumber(info.data.lst_pric) ?? 0)
      if (!Number.isInteger(floor) || floor <= 0)
        throw new BrokerError(
          'PRICE_UNAVAILABLE',
          '하한가를 확인하지 못해 NXT 매도를 보내지 못했습니다.',
        )
      body = { ...base, dmst_stex_tp: 'NXT', ord_uv: String(floor), trde_tp: '0' }
    } else
      body = {
        ...base,
        dmst_stex_tp: 'KRX',
        trde_tp: route === 'krx-after-close' ? '81' : '3',
      }
    const order = parseNativeOrder({ apiId: 'kt10001', requestId, confirmed: true, body })
    return this.executeOrder(order, async (client) => ({
      ...(await client.order(order.apiId, order.body)),
      apiId: order.apiId,
    }))
  }

  private async executeOrder(
    order: TradeCommand | ApiOrder,
    send: (client: KiwoomClient) => Promise<{ data: Record<string, unknown>; apiId: string }>,
  ): Promise<OrderReceipt> {
    if (this.managing || this.orderPending)
      throw new BrokerError('BUSY', '다른 주문 또는 연결 변경을 처리 중입니다.')
    const client = this.client()
    this.orderPending = true
    try {
      const directory = join(this.directory, 'orders')
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const file = join(directory, `${order.requestId}.json`)
      const unknown: OrderReceipt = {
        status: 'unknown',
        message:
          '접수 여부를 확인할 수 없습니다. 재주문 전에 키움 HTS/MTS의 주문내역을 확인해 주세요.',
      }
      try {
        await writeFile(file, JSON.stringify({ order, receipt: unknown }), {
          flag: 'wx',
          mode: 0o600,
        })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const previous = JSON.parse(await readFile(file, 'utf8'))
        if (JSON.stringify(previous.order) !== JSON.stringify(order))
          throw new BrokerError('REQUEST_ID_CONFLICT', '이미 사용된 주문 요청입니다.')
        return previous.receipt
      }
      let receipt: OrderReceipt
      try {
        const { data, apiId } = await send(client)
        receipt =
          typeof data.ord_no === 'string' && /^\d+$/.test(data.ord_no) && BigInt(data.ord_no) > 0n
            ? {
                status: 'accepted',
                orderNumber: data.ord_no,
                apiId,
                data,
                message: '주문이 접수되었습니다. 미체결·당일 체결 내역을 갱신해 확인해 주세요.',
              }
            : { ...unknown, apiId, data }
      } catch (error) {
        receipt =
          error instanceof BrokerError &&
          ![
            'NETWORK_ERROR',
            'INVALID_RESPONSE',
            'CANCELLED',
            'TIMEOUT',
            'REQUEST_TIMEOUT',
          ].includes(error.code) &&
          !(error instanceof KiwoomRequestError && error.ambiguous) &&
          !/^5\d\d$/.test(error.code)
            ? { status: 'rejected', message: client.redact(error.message), errorCode: error.code }
            : { ...unknown, errorCode: error instanceof BrokerError ? error.code : 'UNKNOWN' }
      }
      if (receipt.orderNumber)
        this.placed.add(`${kstDate(this.now())}:${orderKey(receipt.orderNumber)}`)
      await writeFile(file, JSON.stringify({ order, receipt }), { mode: 0o600 }).catch(() => {})
      this.cache.clear()
      return receipt
    } finally {
      this.orderPending = false
    }
  }

  private cache = new Map<string, { until: number; result: BrokerResult }>()

  async watchRanking() {
    const response = await this.client().page('ka00198', '/api/dostk/stkinfo', { qry_tp: '5' })
    const rows = response.data.item_inq_rank
    if (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== 'object'))
      throw new BrokerError('INVALID_RESPONSE', '실시간 조회순위 응답을 읽지 못했습니다.')
    return rows as Record<string, unknown>[]
  }

  private pending = new Map<string, Promise<BrokerResult>>()

  async query(query: BrokerQuery): Promise<BrokerResult> {
    if (this.disposed) throw new BrokerError('APP_CLOSED', 'ATS 앱이 종료되었습니다.')
    if (this.managing)
      throw new BrokerError('BUSY', '연결 설정을 변경하고 있습니다. 잠시 후 다시 조회해 주세요.')
    if (
      query.type !== 'stock-info' &&
      query.type !== 'stock-orderbook' &&
      query.type !== 'daily-returns' &&
      query.type !== 'api-call'
    )
      return this.queryOnce(query)
    const key = JSON.stringify(query)
    const cached = this.cache.get(key)
    if (cached && cached.until > this.now()) return { ...cached.result, cached: true }
    const pending = this.pending.get(key)
    if (pending) return pending
    const generation = this.generation
    const operation = this.queryOnce(query)
      .then((result) => {
        if (query.type !== 'api-call' && generation === this.generation && !this.disposed) {
          if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value as string)
          const ttl =
            query.type === 'stock-orderbook' ? 2000 : query.type === 'stock-info' ? 5000 : 15000
          this.cache.set(key, { until: this.now() + ttl, result })
        }
        return result
      })
      .finally(() => {
        if (this.pending.get(key) === operation) this.pending.delete(key)
      })
    this.pending.set(key, operation)
    return operation
  }

  private async queryOnce(query: BrokerQuery): Promise<BrokerResult> {
    if (this.managing)
      throw new BrokerError('BUSY', '연결 설정을 변경하고 있습니다. 잠시 후 다시 조회해 주세요.')
    const meta = {
      mode: 'real' as const,
      fetchedAt: new Date(this.now()).toISOString(),
      cached: false,
      stale: false,
    }
    if (query.type === 'status') return { ...meta, source: 'local', data: this.snapshot() }
    if (query.type === 'symbols-sync') {
      await this.syncSymbols()
      return {
        ...meta,
        fetchedAt: new Date(this.now()).toISOString(),
        source: 'kiwoom',
        apiId: 'ka10099',
        data: this.snapshot().symbols,
      }
    }
    if (query.type === 'symbols-search') {
      let warning: string | undefined
      const status = this.catalog.status()
      let results = this.catalog.search(query.query, query.limit)
      const missed = !results.length && this.now() - this.lastMiss > 5 * 60_000
      if (catalogStale(status.updatedAt, this.now()) || missed) {
        if (missed) this.lastMiss = this.now()
        try {
          await this.syncSymbols()
          results = this.catalog.search(query.query, query.limit)
        } catch (error) {
          warning = this.message(error)
        }
      }
      const current = this.catalog.status()
      if (!current.count && warning) throw new BrokerError('CATALOG_UNAVAILABLE', warning)
      return {
        ...meta,
        source: 'local',
        cached: true,
        stale: catalogStale(current.updatedAt, this.now()),
        dataAsOf: current.updatedAt,
        warning,
        data: {
          matches: results,
          markets: Object.values(SYMBOL_MARKETS),
          truncated: results.length === (query.limit ?? 20),
        },
      }
    }
    const client = this.client()
    try {
      let data: Record<string, unknown>
      let pagination: BrokerResult['pagination']
      const apiId =
        query.type === 'api-call'
          ? query.apiId
          : query.type === 'stock-info'
            ? 'ka10001'
            : query.type === 'stock-orderbook'
              ? 'ka10004'
              : 'ka01690'
      if (query.type === 'api-call') {
        const definition = getApiDefinition(query.apiId)
        if (query.all) {
          if (!definition.listKey)
            throw new BrokerError('INVALID_INPUT', '단건 API는 자동 연속조회를 지원하지 않습니다.')
          data = await client.allPages(apiId, definition.path, query.body, definition.listKey, true)
          pagination = { hasMore: false, complete: true }
        } else {
          const result = await client.page(apiId, definition.path, query.body, query.nextKey)
          data = result.data
          const hasMore = result.headers.get('cont-yn') === 'Y'
          const nextKey = hasMore ? result.headers.get('next-key') : null
          if (hasMore && !nextKey)
            throw new BrokerError('INCOMPLETE_RESPONSE', '다음 페이지의 연속조회 키가 없습니다.')
          pagination = { hasMore, complete: !hasMore, ...(nextKey ? { nextKey } : {}) }
        }
      } else if (query.type === 'daily-returns')
        data = await client.allPages(apiId, '/api/dostk/acnt', { qry_dt: query.date }, 'day_bal_rt')
      else {
        const venue = query.venue ?? (query.type === 'stock-orderbook' ? 'SOR' : 'KRX')
        const symbol = query.symbol + (venue === 'NXT' ? '_NX' : venue === 'SOR' ? '_AL' : '')
        data = (
          await client.page(
            apiId,
            query.type === 'stock-info' ? '/api/dostk/stkinfo' : '/api/dostk/mrkcond',
            { stk_cd: symbol },
          )
        ).data
      }
      this.connectionState.error = undefined
      this.automaticBlocked = false
      this.connectionState.checkedAt = new Date(this.now()).toISOString()
      this.publish()
      return {
        ...meta,
        fetchedAt: new Date(this.now()).toISOString(),
        source: 'kiwoom',
        apiId,
        ...(pagination ? { pagination } : {}),
        dataAsOf:
          query.type === 'daily-returns'
            ? String(data.dt ?? query.date)
            : query.type !== 'api-call' && typeof data.bid_req_base_tm === 'string'
              ? data.bid_req_base_tm
              : undefined,
        data,
      }
    } catch (error) {
      if (
        error instanceof BrokerError &&
        ['8001', '8002', '8003', '8005', '8010', '8030', '8031'].includes(error.code)
      ) {
        this.connectionState.error = this.message(error)
        this.blockAutomaticRetry(error)
        this.publish()
      }
      throw error
    }
  }

  async dispose() {
    this.disposed = true
    clearInterval(this.timer)
    this.connection?.dispose()
    await this.syncing?.catch(() => {})
    await this.maintenance
    await this.vault.flush()
    this.catalog.close()
  }
}
