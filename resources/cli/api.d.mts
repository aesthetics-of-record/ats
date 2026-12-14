export interface ApiField {
  name: string
  flag: string
  label: string
  type: 'string' | 'array'
  items?: ApiField[]
  maxItems?: number
  required: boolean
  declaredLength: number | null
  maxLength: number
  choices?: string[]
  format?:
    | 'date'
    | 'day-count'
    | 'symbol'
    | 'exchange-symbol'
    | 'gold-symbol'
    | 'symbol-list'
    | 'order-number'
  description: string
}
export interface ApiDefinition {
  apiId: string
  name: string
  category:
    | 'account'
    | 'institution'
    | 'rank'
    | 'market'
    | 'stock'
    | 'sector'
    | 'chart'
    | 'theme'
    | 'order'
    | 'credit-order'
  categoryName: string
  method: 'POST'
  path: string
  readOnly: boolean
  action?: 'buy' | 'sell' | 'modify' | 'cancel'
  asset?: 'stock' | 'gold'
  credit?: boolean
  source: string
  description: string
  request: ApiField[]
  notes?: string[]
  response: {
    name: string
    path: string
    label: string
    type: 'array' | 'string'
    description: string
  }[]
  listKey: string | null
  example: ApiBody
  responseExample?: Record<string, unknown>
}
export interface ApiCall {
  type: 'api-call'
  apiId: string
  body: ApiBody
  all: boolean
  nextKey?: string
}
export type ApiBody = Record<string, string | Record<string, string>[]>
export interface ApiOrder {
  type: 'api-order'
  apiId: string
  body: ApiBody
  requestId: string
  confirmed: true
}
export function getApiDefinition(apiId: string): ApiDefinition
export function listApis(
  search?: string,
  category?: string,
): Pick<ApiDefinition, 'apiId' | 'name' | 'category' | 'categoryName' | 'readOnly'>[]
export function validateApiBody(api: ApiDefinition, value: unknown): ApiBody
export function parseApiCall(value: unknown): ApiCall
export function parseApiOrder(value: unknown): ApiOrder
export function isOrderApi(apiId: string): boolean
export const API_HELP: string
export function parseApiArgs(args: string[]): {
  query?: ApiCall
  order?: ApiOrder
  local?: unknown
  json?: boolean
  help?: string
}
