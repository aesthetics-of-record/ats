import { type ApiCall, parseApiCall } from '../../resources/cli/api.mjs'

export const SYMBOL_MARKETS = { '0': '코스피', '10': '코스닥', '8': 'ETF' } as const

export interface BrokerConnectionState {
  configured: boolean
  connected: boolean
  expiresAt?: string
  checkedAt?: string
  error?: string
}

export interface BrokerState {
  busy: boolean
  connection: BrokerConnectionState
  secureStorage: boolean
  symbols: {
    count: number
    updatedAt?: string
    syncing: boolean
    error?: string
    markets: string[]
  }
}

export type BrokerCommand =
  | { type: 'save'; appKey: string; secretKey: string }
  | { type: 'check' | 'delete' }
  | { type: 'sync' }

export type BrokerQuery =
  | ApiCall
  | { type: 'status' }
  | { type: 'symbols-sync' }
  | { type: 'symbols-search'; query: string; limit?: number }
  | { type: 'stock-info' | 'stock-orderbook'; symbol: string; venue?: 'KRX' | 'NXT' | 'SOR' }
  | { type: 'daily-returns'; date: string }

export interface BrokerResult {
  source: 'kiwoom' | 'local'
  mode: 'real'
  fetchedAt: string
  dataAsOf?: string
  cached: boolean
  stale: boolean
  apiId?: string
  warning?: string
  data: unknown
  pagination?: { hasMore: boolean; complete: boolean; nextKey?: string }
}

export class BrokerError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'BrokerError'
    this.code = code
  }
}

export function parseBrokerCommand(value: unknown): BrokerCommand {
  if (!value || typeof value !== 'object')
    throw new BrokerError('INVALID_INPUT', '잘못된 요청입니다.')
  const command = value as Record<string, unknown>
  if (command.type === 'sync') return { type: 'sync' }
  if (command.type === 'save') {
    if (
      typeof command.appKey !== 'string' ||
      typeof command.secretKey !== 'string' ||
      !command.appKey.trim() ||
      !command.secretKey.trim() ||
      command.appKey.length > 1024 ||
      command.secretKey.length > 1024 ||
      [...(command.appKey + command.secretKey)].some((character) => character.charCodeAt(0) < 32)
    )
      throw new BrokerError('INVALID_INPUT', '앱키와 시크릿키를 올바르게 입력해 주세요.')
    return {
      type: 'save',
      appKey: command.appKey.trim(),
      secretKey: command.secretKey.trim(),
    }
  }
  if (command.type === 'check' || command.type === 'delete') return { type: command.type }
  throw new BrokerError('INVALID_INPUT', '지원하지 않는 요청입니다.')
}

export function parseBrokerQuery(value: unknown): BrokerQuery {
  if (!value || typeof value !== 'object')
    throw new BrokerError('INVALID_INPUT', '잘못된 조회입니다.')
  const query = value as Record<string, unknown>
  if (query.type === 'api-call') {
    try {
      return parseApiCall(query)
    } catch (error) {
      throw new BrokerError(
        'INVALID_INPUT',
        error instanceof Error ? error.message : 'API 입력을 확인하세요.',
      )
    }
  }
  if (query.type === 'status' || query.type === 'symbols-sync') return { type: query.type }
  if (
    query.type === 'symbols-search' &&
    typeof query.query === 'string' &&
    query.query.trim().length > 0 &&
    query.query.length <= 100
  ) {
    const limit = query.limit ?? 20
    if (!Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > 100)
      throw new BrokerError('INVALID_INPUT', '검색 개수는 1~100으로 지정해 주세요.')
    return { type: query.type, query: query.query.trim().normalize('NFKC'), limit: Number(limit) }
  }
  if (
    (query.type === 'stock-info' || query.type === 'stock-orderbook') &&
    typeof query.symbol === 'string' &&
    /^[A-Za-z0-9]{6}$/.test(query.symbol)
  ) {
    if (query.venue !== undefined && !['KRX', 'NXT', 'SOR'].includes(String(query.venue)))
      throw new BrokerError('INVALID_INPUT', '거래소는 KRX, NXT, SOR 중 선택해 주세요.')
    return {
      type: query.type,
      symbol: query.symbol.toUpperCase(),
      venue: (query.venue ?? (query.type === 'stock-orderbook' ? 'SOR' : 'KRX')) as
        | 'KRX'
        | 'NXT'
        | 'SOR',
    }
  }
  if (
    query.type === 'daily-returns' &&
    typeof query.date === 'string' &&
    /^\d{8}$/.test(query.date)
  ) {
    const iso = `${query.date.slice(0, 4)}-${query.date.slice(4, 6)}-${query.date.slice(6, 8)}`
    const parsed = new Date(`${iso}T00:00:00+09:00`)
    if (
      Number.isFinite(parsed.getTime()) &&
      new Date(parsed.getTime() + 9 * 3600_000).toISOString().slice(0, 10) === iso
    )
      return { type: query.type, date: query.date }
  }
  throw new BrokerError('INVALID_INPUT', '명령과 종목코드 또는 조회일자를 확인해 주세요.')
}
