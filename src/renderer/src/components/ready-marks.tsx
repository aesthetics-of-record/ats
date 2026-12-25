import { CircleCheck, CircleX, Clock, LoaderCircle, Zap } from 'lucide-react'
import {
  describeCondition,
  enabledSignalCount,
  READY_SESSIONS,
  type ReadyAnalysis,
  type ReadyCheck,
  type ReadyRules,
  type ReadySignal,
  type ReadyStance,
  type ReadyState,
  SIGNAL_LABELS,
} from '../../../shared/ready'
import { WATCH_TIER_LABELS, type WatchStock, type WatchTier } from '../../../shared/watchlist'
import { cn } from '../lib/utils'

/** "12:03" for an ISO time, in Korean time. */
export function clockOf(value?: string, seconds = false) {
  return value
    ? new Date(value).toLocaleTimeString('ko-KR', {
        timeZone: 'Asia/Seoul',
        hour: '2-digit',
        minute: '2-digit',
        ...(seconds ? { second: '2-digit' } : {}),
        hour12: false,
      })
    : '—'
}
/** Distinguish monitoring the market from waiting for a stock to pass its daily limits. */
export function signalStatus(state: ReadyState | undefined, stocks: WatchStock[]) {
  if (!state) return { label: '—', detail: undefined, active: false }
  const {
    settings: { signals },
    monitor,
  } = state
  if (!signals.enabled)
    return { label: '꺼짐', detail: '분봉 특이점 알림을 받지 않습니다', active: false }
  if (!stocks.length)
    return { label: '대기', detail: '준비된 종목을 등록하면 시작합니다', active: false }
  const missing = stocks.filter((stock) => !stock.signalConditions).length
  const enabled = stocks.filter((stock) => enabledSignalCount(stock.signalConditions) > 0)
  const missingLabel = missing ? `감지 조건 미설정 · ${missing}종목` : undefined
  if (!enabled.some((stock) => stock.buyLimits)) {
    if (missingLabel) return { label: '설정 필요', detail: missingLabel, active: false }
    if (!enabled.length)
      return { label: '감지 꺼짐', detail: '켜 둔 감지 조건이 없습니다', active: false }
    return {
      label: '설정 필요',
      detail: `당일 매수 조건 미설정 · ${enabled.length}종목`,
      active: false,
    }
  }
  if (!monitor.watching) {
    const session = READY_SESSIONS.find((s) => s.value === signals.session)
    return { label: '감시 대기', detail: missingLabel ?? session?.hint, active: false }
  }
  const active = monitor.checked > 0
  const detail = monitor.lastCheckAt
    ? `${signals.intervalSeconds}초마다 · ${clockOf(monitor.lastCheckAt, true)} 확인`
    : `첫 확인 대기 · ${signals.intervalSeconds}초마다`
  return {
    label: active ? `감시 중 · ${monitor.checked}종목` : '매수 조건 대기',
    detail: missingLabel ?? detail,
    active,
  }
}

/** "12:03" for a minute bar time (KST YYYYMMDDHHmmss). */
export const barClock = (time: string) => `${time.slice(8, 10)}:${time.slice(10, 12)}`

/** One line per condition: what was asked and what the stock showed. */
export function checkLines(check: ReadyCheck, rules?: ReadyRules) {
  return check.results.map((result) => {
    const condition = rules?.conditions.find((item) => item.id === result.id)
    return {
      id: result.id,
      passed: result.passed,
      label: condition ? describeCondition(condition) : result.kind,
      text: result.text,
    }
  })
}

/** Whether a stock meets the registration rules, with the reasons on hover. */
export function EligibilityMark({
  check,
  rules,
  className,
}: {
  check?: ReadyCheck
  rules?: ReadyRules
  className?: string
}) {
  if (check?.state === 'off' || (rules && !rules.enabled)) return null
  if (!check)
    return (
      <span
        title="등록 조건 확인 중"
        className={cn('inline-flex text-muted-foreground', className)}
      >
        <LoaderCircle aria-label="등록 조건 확인 중" className="size-3.5 animate-spin" />
      </span>
    )
  const lines = checkLines(check, rules).map(
    (line) => `${line.passed ? '✓' : '✗'} ${line.label} — ${line.text}`,
  )
  if (check.state === 'pending' || check.state === 'empty' || check.state === 'error') {
    const label =
      check.state === 'pending'
        ? '일봉 준비 중 — 준비되면 자동으로 확인합니다'
        : check.state === 'empty'
          ? '저장된 일봉이 없어 조건을 확인할 수 없습니다'
          : `조건 확인 실패${check.error ? `: ${check.error}` : ''}`
    return (
      <span title={label} className={cn('inline-flex text-muted-foreground', className)}>
        <Clock aria-label={label} className="size-3.5" />
      </span>
    )
  }
  const title = `${check.passed ? '등록 조건 충족' : '등록 조건 미충족'}\n${lines.join('\n')}`
  return (
    <span
      title={title}
      className={cn(
        'inline-flex',
        check.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground/70',
        className,
      )}
    >
      {check.passed ? (
        <CircleCheck aria-label="등록 조건 충족" className="size-3.5" />
      ) : (
        <CircleX aria-label="등록 조건 미충족" className="size-3.5" />
      )}
    </span>
  )
}

const STANCE_STYLES: Record<ReadyStance, string> = {
  '매수 관심': 'bg-red-500/10 text-red-600 dark:bg-red-400/15 dark:text-red-300',
  관망: 'bg-muted text-muted-foreground',
  주의: 'bg-amber-500/12 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300',
  '제외 검토': 'bg-blue-500/10 text-blue-600 dark:bg-blue-400/15 dark:text-blue-300',
}

/** The AI's stance and attention score of the latest analysis. */
export function StanceChip({
  analysis,
  className,
}: {
  analysis?: ReadyAnalysis
  className?: string
}) {
  const result = analysis?.result
  if (!result) return null
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium whitespace-nowrap tabular-nums',
        STANCE_STYLES[result.stance],
        className,
      )}
    >
      {result.stance}
      <span className="opacity-70">{result.score}</span>
    </span>
  )
}

/** A fired anomaly, as a small amber tag. */
export function SignalChip({ signal, className }: { signal: ReadySignal; className?: string }) {
  return (
    <span
      title={`${barClock(signal.time)} ${signal.text}`}
      className={cn(
        'inline-flex h-[18px] items-center gap-0.5 rounded bg-amber-500/12 px-1 text-[10px] font-medium whitespace-nowrap text-amber-700 dark:bg-amber-400/15 dark:text-amber-300',
        className,
      )}
    >
      <Zap className="size-2.5 fill-current" />
      {SIGNAL_LABELS[signal.kind]}
      <span className="font-normal tabular-nums opacity-75">{barClock(signal.time)}</span>
    </span>
  )
}

/** Two-segment switch that puts a stock on the watch list or the ready list. */
export function TierToggle({
  name,
  tier,
  busy,
  onChange,
}: {
  name: string
  /** The list the stock is on; undefined when it is on neither. */
  tier?: WatchTier
  busy?: boolean
  onChange: (tier: WatchTier) => void
}) {
  const segment = (value: WatchTier, label: string, hint: string) => {
    const active = tier === value
    return (
      <button
        type="button"
        aria-pressed={active}
        aria-label={`${name} ${active ? `${WATCH_TIER_LABELS[value]}에 있음` : hint}`}
        title={active ? `${WATCH_TIER_LABELS[value]}에 있음` : hint}
        disabled={busy || active}
        onClick={() => onChange(value)}
        className={cn(
          'h-[22px] rounded-[7px] px-2 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
          active
            ? value === 'ready'
              ? 'bg-primary text-primary-foreground shadow-sm'
              : 'bg-background text-foreground shadow-sm ring-1 ring-border/70'
            : 'text-muted-foreground hover:text-foreground disabled:opacity-50',
        )}
      >
        {label}
      </button>
    )
  }
  return (
    <fieldset
      aria-label={`${name} 분류`}
      className={cn(
        'inline-flex min-w-0 items-center gap-0.5 rounded-[9px] bg-muted/70 p-0.5',
        busy && 'opacity-60',
      )}
    >
      {segment('watch', '관찰', tier === 'ready' ? '관찰종목으로 내리기' : '관찰종목에 추가')}
      {segment('ready', '준비', tier === 'watch' ? '준비된 종목으로 올리기' : '준비된 종목에 추가')}
    </fieldset>
  )
}
