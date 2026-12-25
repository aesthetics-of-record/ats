import { ChevronRight, Pencil, Search } from 'lucide-react'
import { useState } from 'react'
import { type ReadySignalConditions, SIGNAL_KINDS, SIGNAL_LABELS } from '../../../shared/ready'
import { BUY_STATUS_LABELS, checkReadyBuy } from '../../../shared/ready-buy'
import type { WatchStock } from '../../../shared/watchlist'
import { useWatchMarket } from '../lib/use-market-context'
import { useQuotes } from '../lib/use-quotes'
import { cn } from '../lib/utils'
import { SignalDialog } from './ready-signal-dialog'
import { Input } from './ui/input'

function Summary({ value }: { value: ReadySignalConditions }) {
  const { volumeSpike: a, valueBurst: b, priceMove: c, dayHigh: d } = value
  const candle = (bullish: boolean) => (bullish ? '양봉만' : '모든 봉')
  const values = {
    volumeSpike: [`${a.window}분 · ${a.multiple}배`, `${a.minAmount}억 · ${candle(a.bullishOnly)}`],
    valueBurst: [`${b.minutes}분 · ${b.amount}억`, candle(b.bullishOnly)],
    priceMove: [
      `${c.minutes}분 · ${c.ratio}%`,
      { up: '상승', down: '하락', both: '상승·하락' }[c.direction],
    ],
    dayHigh: [`${d.quietMinutes}분 · ${d.minRatio}%`, candle(d.bullishOnly)],
  }
  return (
    <span className="col-span-2 grid grid-cols-2 gap-2 tabular-nums @min-[570px]/settings:col-span-1 @min-[570px]/settings:grid-cols-4">
      {SIGNAL_KINDS.map((kind) => (
        <span key={kind} className="min-w-0">
          <span className="mb-0.5 block text-[10px] text-muted-foreground @min-[570px]/settings:hidden">
            {SIGNAL_LABELS[kind]}
          </span>
          {value[kind].enabled ? (
            <>
              <span className="block break-keep">{values[kind][0]}</span>
              <span className="mt-0.5 block text-[11px] break-keep text-muted-foreground">
                {values[kind][1]}
              </span>
            </>
          ) : (
            <span className="text-muted-foreground">꺼짐</span>
          )}
        </span>
      ))}
    </span>
  )
}

export function SignalList({
  stocks,
  onSave,
}: {
  stocks: WatchStock[]
  onSave: (symbol: string, conditions: ReadySignalConditions) => Promise<string | undefined>
}) {
  const [query, setQuery] = useState('')
  const [missingOnly, setMissingOnly] = useState(false)
  const [editing, setEditing] = useState<string>()
  const quotes = useQuotes(stocks.map((stock) => stock.symbol))
  const market = useWatchMarket()
  const term = query.trim().toLowerCase()
  const matches = stocks.filter((stock) =>
    [stock.name, stock.symbol].some((value) => value.toLowerCase().includes(term)),
  )
  const missing = matches.filter((s) => !s.signalConditions)
  const shown = missingOnly ? missing : matches
  const current = stocks.find((s) => s.symbol === editing)
  const next = !current?.signalConditions ? missing.find((s) => s.symbol !== editing) : undefined
  const now = Date.now()
  const columns = 'grid-cols-[minmax(0,1fr)_auto] @min-[570px]/settings:grid-cols-[1.12fr_4fr_16px]'
  return (
    <section aria-label="종목별 특이점 감지 조건" className="mt-5">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="text-[13px] font-semibold">종목별 감지 조건</h3>
        <div className="flex gap-1 text-xs">
          {[false, true].map((flag) => (
            <button
              key={String(flag)}
              type="button"
              aria-pressed={missingOnly === flag}
              className={cn(
                'rounded-md px-2 py-1.5',
                missingOnly === flag
                  ? 'bg-muted font-medium'
                  : 'text-muted-foreground hover:bg-muted/60',
              )}
              onClick={() => setMissingOnly(flag)}
            >
              {flag ? '설정 필요' : '전체'}{' '}
              <span className="ml-1 text-[11px] tabular-nums">
                {flag ? missing.length : matches.length}
              </span>
            </button>
          ))}
        </div>
        <div className="relative ml-auto w-40">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground" />
          <Input
            aria-label="특이점 감지 종목 검색"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="종목명 또는 코드"
            className="h-8 pl-8 text-xs"
          />
        </div>
      </div>
      <div className="settings-card">
        <div
          className={cn(
            'hidden items-center gap-3 bg-muted/35 px-4 py-2.5 text-[11px] text-muted-foreground @min-[570px]/settings:grid',
            columns,
          )}
        >
          <span>종목 · 매수 조건</span>
          <span className="grid grid-cols-4 gap-2">
            {SIGNAL_KINDS.map((kind) => (
              <span key={kind}>{SIGNAL_LABELS[kind]}</span>
            ))}
          </span>
        </div>
        {shown.map((stock) => {
          const code = stock.symbol
          const buy = checkReadyBuy(
            stock,
            quotes[code],
            market?.stats[code],
            market?.peaks[code],
            now,
          )
          return (
            <button
              key={code}
              type="button"
              aria-label={`${stock.name} 특이점 감지 조건 편집`}
              className={cn(
                'grid w-full items-center gap-3 px-4 py-3 text-left text-xs outline-offset-[-3px] hover:bg-muted/35',
                columns,
              )}
              onClick={() => setEditing(code)}
            >
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium" title={stock.name}>
                  {stock.name}
                </span>
                <span
                  className={cn(
                    'mt-0.5 block text-[11px]',
                    buy.status === 'passed'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-muted-foreground',
                  )}
                  title={buy.reason}
                >
                  {buy.status === 'unset'
                    ? '매수 조건 미설정'
                    : `매수 조건 ${BUY_STATUS_LABELS[buy.status]}`}
                </span>
              </span>
              {stock.signalConditions ? (
                <Summary value={stock.signalConditions} />
              ) : (
                <span className="inline-flex w-fit items-center gap-1.5 rounded-md bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                  <Pencil className="size-3" />
                  감지 설정 필요
                </span>
              )}
              <ChevronRight className="col-start-2 row-start-1 size-3.5 text-muted-foreground @min-[570px]/settings:col-auto @min-[570px]/settings:row-auto" />
            </button>
          )
        })}
        {!shown.length && (
          <p className="p-6 text-center text-xs text-muted-foreground">
            {!stocks.length
              ? '준비된 종목에 등록할 때 감지 조건을 먼저 확인하세요.'
              : missingOnly && !term
                ? '모든 종목의 감지 조건을 설정했습니다.'
                : '해당하는 종목이 없습니다.'}
          </p>
        )}
      </div>
      {current && (
        <SignalDialog
          key={current.symbol}
          stock={current}
          initial={current.signalConditions}
          nextName={next?.name}
          onClose={() => setEditing(undefined)}
          onSave={async (conditions, advance) => {
            const failure = await onSave(current.symbol, conditions)
            if (!failure && advance) setEditing(next?.symbol)
            if (!failure && missingOnly && missing.length === 1) setMissingOnly(false)
            return failure
          }}
        />
      )}
    </section>
  )
}
