export const WIDGETS = {
  orderbook: '호가',
  chart: '차트',
  stock: '종목정보',
  account: '계좌수익률',
} as const
export type WidgetKind = keyof typeof WIDGETS
export interface WidgetSelection {
  symbol: string
  name: string
  venue: 'KRX' | 'NXT' | 'SOR'
  date: string
}
export interface WidgetState extends WidgetSelection {
  revision: number
  detached: WidgetKind[]
}
export type WidgetCommand =
  | { type: 'select'; symbol: string; name?: string; venue: WidgetSelection['venue'] }
  | { type: 'date'; date: string }
  | { type: 'detach' | 'dock'; kind: WidgetKind }
  | { type: 'settings' }

export function isWidgetKind(value: unknown): value is WidgetKind {
  return typeof value === 'string' && Object.hasOwn(WIDGETS, value)
}
export function koreaToday() {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10).replaceAll('-', '')
}
export function parseWidgetCommand(value: unknown): WidgetCommand {
  if (!value || typeof value !== 'object') throw new Error('잘못된 위젯 요청입니다.')
  const command = value as Record<string, unknown>
  if (command.type === 'settings') return { type: 'settings' }
  if ((command.type === 'detach' || command.type === 'dock') && isWidgetKind(command.kind))
    return { type: command.type, kind: command.kind }
  if (
    command.type === 'select' &&
    typeof command.symbol === 'string' &&
    /^[A-Za-z0-9]{6}$/.test(command.symbol) &&
    ['KRX', 'NXT', 'SOR'].includes(String(command.venue)) &&
    (command.name === undefined || (typeof command.name === 'string' && command.name.length <= 100))
  )
    return {
      type: 'select',
      symbol: command.symbol.toUpperCase(),
      name: String(command.name ?? ''),
      venue: command.venue as WidgetSelection['venue'],
    }
  if (command.type === 'date' && typeof command.date === 'string' && /^\d{8}$/.test(command.date)) {
    const iso = `${command.date.slice(0, 4)}-${command.date.slice(4, 6)}-${command.date.slice(6, 8)}`
    const parsed = new Date(`${iso}T00:00:00Z`)
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso)
      return { type: 'date', date: command.date }
  }
  throw new Error('종목코드, 날짜 또는 위젯 종류를 확인해 주세요.')
}
