import { BellRing, Rocket, ShieldAlert, Sparkles, Zap } from 'lucide-react'
import {
  ALERT_OUTPUT_LABELS,
  ALERT_OUTPUTS,
  type AlertItem,
  type AlertKind,
} from '../../../shared/alerts'
import { cn } from '../lib/utils'

const ICONS: Record<AlertKind, typeof Zap> = {
  signal: Zap,
  analysis: Sparkles,
  news: Rocket,
  forceSell: ShieldAlert,
  test: BellRing,
}
const TONES: Record<NonNullable<AlertItem['tone']>, string> = {
  up: 'bg-red-500/10 text-red-600 dark:bg-red-400/15 dark:text-red-300',
  down: 'bg-blue-500/10 text-blue-600 dark:bg-blue-400/15 dark:text-blue-300',
  warn: 'bg-amber-500/12 text-amber-600 dark:bg-amber-400/15 dark:text-amber-300',
  info: 'bg-muted text-muted-foreground',
}
/** Colour of the bar down the side of a stacked alert. */
export const TONE_BARS: Record<NonNullable<AlertItem['tone']>, string> = {
  up: 'bg-red-500',
  down: 'bg-blue-500',
  warn: 'bg-amber-500',
  info: 'bg-foreground/25',
}

/** The kind of an alert as a tinted icon tile. */
export function AlertGlyph({ item, className }: { item: AlertItem; className?: string }) {
  const Icon = ICONS[item.kind]
  return (
    <span
      className={cn(
        'flex size-8 shrink-0 items-center justify-center rounded-[10px]',
        TONES[item.tone ?? 'info'],
        className,
      )}
    >
      <Icon className={cn('size-4', item.kind === 'signal' && 'fill-current')} />
    </span>
  )
}

/** Where an alert went and whether each delivery worked. */
export function DeliveryChips({ item }: { item: AlertItem }) {
  const sent = ALERT_OUTPUTS.filter((output) => item.deliveries[output])
  if (!sent.length) return null
  return (
    <span className="flex flex-wrap gap-1">
      {sent.map((output) => {
        const delivery = item.deliveries[output]
        return (
          <span
            key={output}
            title={delivery?.ok ? '전송됨' : (delivery?.error ?? '전송 실패')}
            className={cn(
              'inline-flex h-[17px] items-center rounded px-1 text-[10px]',
              delivery?.ok
                ? 'bg-muted text-muted-foreground'
                : 'bg-destructive/10 text-destructive',
            )}
          >
            {ALERT_OUTPUT_LABELS[output]}
            {!delivery?.ok && ' 실패'}
          </span>
        )
      })}
    </span>
  )
}

/** "12:03" today, otherwise "11.26 12:03". */
export function alertTime(iso: string, now = Date.now()) {
  const date = new Date(iso)
  const day = (value: Date | number) =>
    new Date(value).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' })
  const clock = date.toLocaleTimeString('ko-KR', {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  if (day(date) === day(now)) return clock
  const [month, dayOfMonth] = date
    .toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit' })
    .replace(/\s/g, '')
    .split('.')
  return `${month}.${dayOfMonth} ${clock}`
}
