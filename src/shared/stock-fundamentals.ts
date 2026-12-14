export interface FundamentalField {
  label: string
  value: string
  numeric: number | null
  basis?: string
}

export interface StockFundamentals {
  code: string
  source: 'naver'
  collectedAt: string
  fields: Record<string, FundamentalField>
  per: number | null
  pbr: number | null
  eps: number | null
  bps: number | null
  estimatedPer: number | null
  estimatedEps: number | null
  dividendYield: number | null
  dividend: number | null
  foreignRate: number | null
  high52Week: number | null
  low52Week: number | null
}

export interface FundamentalStatus {
  enabled: boolean
  syncing: boolean
  total: number
  saved: number
  ready: number
  failed: number
  pending: number
  updatedAt?: string
  retryAt?: string
  error?: string
}
export interface CollectionStatus {
  quotes: { enabled: boolean; count: number; updatedAt?: string; error?: string }
  fundamentals?: FundamentalStatus
}
