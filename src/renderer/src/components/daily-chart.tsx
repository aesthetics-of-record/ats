import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  addTick,
  aggregateCandles,
  type CandleInterval,
  type ChartPreference,
  type ChartViewport,
  type ChartZoom,
  candleLabels,
  chartBars,
  clampViewport,
  DAILY_INTERVALS,
  dailyWindow,
  EMPTY_TAPE,
  isMinuteInterval,
  kstStamp,
  MINUTE_INTERVALS,
  type MinuteInterval,
  mergeLiveCandles,
  mergeLiveMinutes,
  minuteRows,
  movingAverages,
  parseChartPreference,
  zoomViewport,
} from '@/lib/daily-chart'
import { cn } from '@/lib/utils'
import type { DailyBar, DailyResult, HistorySeries } from '../../../shared/daily-bars'
import type { MinuteHistory } from '../../../shared/market-context'
import { CandlePlot } from './candle-plot'

/**
 * The last interval and per-interval zoom, kept in localStorage so the next stock (the chart
 * remounts per symbol) and the next launch open the same way. Sidebar and window keep their own.
 */
const preferenceKey = (compact: boolean) => `ats:chart-view:${compact ? 'sidebar' : 'window'}`
function readPreference(compact: boolean) {
  try {
    return parseChartPreference(localStorage.getItem(preferenceKey(compact)))
  } catch {
    return parseChartPreference(null)
  }
}
function writePreference(compact: boolean, value: ChartPreference) {
  try {
    localStorage.setItem(preferenceKey(compact), JSON.stringify(value))
  } catch {
    // Storage full or unavailable: the preference just won't survive.
  }
}

export function DailyChart({
  code,
  series,
  controls,
  compact = false,
}: {
  code: string
  series: HistorySeries
  controls?: ReactNode
  /** Sidebar layout: smaller plot, no period presets or scroll slider. */
  compact?: boolean
}) {
  const [result, setResult] = useState<DailyResult>()
  const [current, setCurrent] = useState<DailyBar[]>([])
  const [error, setError] = useState<string>()
  const [preference, setPreference] = useState(() => readPreference(compact))
  const [interval, setIntervalState] = useState<CandleInterval>(preference.interval)
  const save = (update: (value: ChartPreference) => ChartPreference) =>
    setPreference((value) => {
      const next = update(value)
      writePreference(compact, next)
      return next
    })
  const setInterval = (value: CandleInterval) => {
    save((current) => ({ ...current, interval: value }))
    setIntervalState(value)
  }
  const saveZoom = (zoom: ChartZoom) =>
    save((current) => ({ ...current, zooms: { ...current.zooms, [interval]: zoom } }))
  const minute = isMinuteInterval(interval)
  const [minutes, setMinutes] = useState<MinuteHistory>()
  // Session pan/zoom of this stock; undefined = the saved zoom at the latest candles.
  const [viewport, setViewport] = useState<ChartViewport>()
  const [revision, setRevision] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision is the explicit retry action.
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    setResult(undefined)
    setError(undefined)
    setViewport(undefined)
    const load = async (prepare: boolean) => {
      try {
        if (prepare) await window.desktop.getDailyBars({ kind: 'prepare', code, series })
        const next = await window.desktop.getDailyBars({
          kind: 'history',
          code,
          series,
          limit: 20000,
        })
        if (!active) return
        setResult(next)
        setError(undefined)
        const ready = ['ready', 'empty'].includes(next.readiness?.state ?? '')
        timer = setTimeout(
          () => {
            void load(!ready)
          },
          ready ? 60000 : 3000,
        )
      } catch (cause) {
        if (!active) return
        setError(cause instanceof Error ? cause.message : '일봉을 불러오지 못했습니다.')
        timer = setTimeout(() => {
          void load(false)
        }, 10000)
      }
    }
    void load(true)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [code, series, revision])
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    setCurrent([])
    const update = async () => {
      const start = performance.now()
      try {
        const next = await window.desktop.getDailyBars({ kind: 'today', code, series })
        if (active) setCurrent(next.data)
      } catch {
        // Preserve the last snapshot on a transient IPC failure.
      } finally {
        if (active)
          timer = setTimeout(() => void update(), Math.max(1, 1000 - (performance.now() - start)))
      }
    }
    void update()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [code, series])
  // Watchlist minute bars (collected from Naver, about a week); refreshed while shown.
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const next = await window.desktop.getWatchMinutes(code, series)
        if (active) setMinutes(next)
      } catch {
        // Keep the last bars on a transient IPC failure.
      } finally {
        if (active && minute) timer = setTimeout(() => void load(), 3000)
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [code, series, minute])
  // Live minute bars from the 1-second current price (last trade time, price, cumulative volume).
  const [tape, setTape] = useState(EMPTY_TAPE)
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new symbol starts a new tape.
  useEffect(() => setTape(EMPTY_TAPE), [code, series])
  useEffect(() => {
    const row = current.find((item) => item.code === code && item.series === series)
    const at = Date.parse(row?.quoteAt ?? '')
    if (!row || !Number.isFinite(at)) return
    setTape((value) => addTick(value, { time: kstStamp(at), price: row.close, volume: row.volume }))
  }, [current, code, series])
  // Non-watchlist stocks have no minute bars: show daily candles for them, keep the preference.
  useEffect(() => {
    if (minute && minutes && !minutes.available) {
      setIntervalState('day')
      setViewport(undefined)
    }
  }, [minute, minutes])
  const bars = useMemo(
    () =>
      minute
        ? chartBars(
            minuteRows(
              // Stored bars (refreshed every 3s) plus the live minutes from 1-second prices.
              mergeLiveMinutes(
                minutes?.bars ?? [],
                minutes?.available ? tape : EMPTY_TAPE,
                Date.now(),
              ),
              code,
              series,
            ),
          )
        : chartBars(mergeLiveCandles(result?.data ?? [], current, code, series)),
    [minute, minutes?.bars, minutes?.available, tape, result?.data, current, code, series],
  )
  const candles = useMemo(() => aggregateCandles(bars, interval), [bars, interval])
  const defaultCount = minute
    ? Math.min(candles.length, 120)
    : interval === 'day'
      ? dailyWindow(bars, 3, 0).length
      : interval === 'week'
        ? 104
        : interval === 'month'
          ? 120
          : candles.length
  // The saved zoom of this interval: a period preset is re-measured on this stock's dates.
  const saved = preference.zooms[interval] ?? (interval === 'day' ? { months: 3 } : undefined)
  const months = !minute && saved && 'months' in saved ? saved.months : undefined
  const savedCount =
    months !== undefined
      ? dailyWindow(candles, months, 0).length
      : saved && 'count' in saved
        ? saved.count
        : defaultCount
  const view = clampViewport(candles.length, viewport ?? { count: savedCount, offset: 0 })
  // Latest view for wheel/drag events that arrive before the next render.
  const latest = useRef(view)
  latest.current = view
  const start = candles.length - view.offset - view.count,
    end = candles.length - view.offset
  const visible = candles.slice(start, end)
  const allAverages = useMemo(() => movingAverages(candles), [candles])
  const averages = allAverages.map((line) => ({ ...line, values: line.values.slice(start, end) }))
  const move = (next: ChartViewport) => {
    latest.current = next
    setViewport(next)
  }
  const zoom = (factor: number, anchor = 0.5) => {
    const next = zoomViewport(candles.length, latest.current, factor, anchor)
    if (next.count !== latest.current.count) saveZoom({ count: next.count })
    move(next)
  }
  const pan = (delta: number) =>
    move(
      clampViewport(candles.length, { ...latest.current, offset: latest.current.offset + delta }),
    )
  const ready = minute
    ? minutes && !minutes.available
      ? 'unavailable'
      : bars.length
        ? 'ready'
        : 'collecting'
    : result?.readiness?.state
  const periods =
    interval === 'day'
      ? [
          [1, '1개월'],
          [3, '3개월'],
          [6, '6개월'],
          [12, '1년'],
          [36, '3년'],
        ]
      : interval === 'week'
        ? [
            [6, '6개월'],
            [12, '1년'],
            [36, '3년'],
            [60, '5년'],
            [120, '10년'],
          ]
        : interval === 'month'
          ? [
              [12, '1년'],
              [36, '3년'],
              [60, '5년'],
              [120, '10년'],
              [240, '20년'],
            ]
          : [
              [60, '5년'],
              [120, '10년'],
              [240, '20년'],
              [360, '30년'],
            ]
  const message =
    ready === 'unavailable'
      ? '분봉은 관심종목만 볼 수 있습니다. 관심종목에 추가하면 네이버에서 최근 약 1주일 분봉을 모읍니다.'
      : ready === 'collecting'
        ? '분봉을 모으고 있습니다…'
        : ready === 'paused'
          ? '설정에서 데이터 수집을 켜주세요.'
          : ready === 'retrying'
            ? '데이터 재시도 대기 중'
            : ready === 'empty'
              ? '표시할 차트가 없습니다.'
              : '차트 준비 중…'
  return (
    <section className={compact ? 'flex h-full flex-col' : 'p-4'} aria-label="저장된 일봉 차트">
      <div
        className={cn(
          'flex flex-wrap items-center gap-y-2',
          compact ? 'mb-1 shrink-0 gap-x-1.5' : 'mb-3 gap-x-4',
        )}
      >
        {compact && <h3 className="text-xs font-semibold">차트</h3>}
        {controls}
        <fieldset aria-label="봉 주기" className="flex gap-1 rounded-lg bg-muted/60 p-0.5">
          <select
            aria-label="분봉 주기"
            title={
              minutes?.available === false
                ? '분봉은 관심종목만 볼 수 있습니다'
                : '분봉 · 관심종목 최근 약 1주일'
            }
            disabled={minutes?.available === false}
            value={minute ? interval : ''}
            onChange={(event) => {
              const value = event.target.value as MinuteInterval
              if (!value) return
              setInterval(value)
              setViewport(undefined)
            }}
            className={cn(
              'h-6 rounded-md border-0 bg-transparent px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40',
              minute ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground',
            )}
          >
            <option value="" disabled>
              분
            </option>
            {MINUTE_INTERVALS.map((value) => (
              <option key={value} value={value}>
                {candleLabels[value]}
              </option>
            ))}
          </select>
          {DAILY_INTERVALS.map((value) => (
            <Button
              key={value}
              size="xs"
              variant={interval === value ? 'secondary' : 'ghost'}
              aria-pressed={interval === value}
              onClick={() => {
                setInterval(value)
                setViewport(undefined)
              }}
            >
              {candleLabels[value]}
            </Button>
          ))}
        </fieldset>
        <div className="ml-auto flex items-center gap-1">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="차트 축소"
            disabled={!candles.length || view.count >= Math.min(1200, candles.length)}
            onClick={() => zoom(1.25)}
          >
            −
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="차트 확대"
            disabled={view.count <= 5}
            onClick={() => zoom(0.8)}
          >
            +
          </Button>
        </div>
      </div>
      <div
        className={cn(
          'mb-5 flex flex-wrap items-center justify-between gap-2',
          (compact || minute) && 'hidden',
        )}
      >
        <fieldset className="flex rounded-lg bg-muted/60 p-0.5" aria-label="차트 기간">
          {periods.map(([value, label]) => (
            <Button
              key={value}
              size="xs"
              variant={months === value ? 'secondary' : 'ghost'}
              disabled={!candles.length}
              aria-pressed={months === value}
              onClick={() => {
                saveZoom({ months: Number(value) })
                setViewport(undefined)
              }}
            >
              {label}
            </Button>
          ))}
        </fieldset>
      </div>
      {/* Compact: fixed-size body so loading, empty and loaded states never move neighbours. */}
      <div
        className={compact ? 'relative flex min-h-0 flex-1 flex-col overflow-hidden' : undefined}
      >
        {error && (
          <p role="alert" className="mb-3 text-xs text-destructive">
            {error}
            <Button variant="ghost" size="xs" onClick={() => setRevision((value) => value + 1)}>
              다시 확인
            </Button>
          </p>
        )}
        {visible.length ? (
          <>
            <CandlePlot
              bars={visible}
              averages={averages}
              interval={interval}
              onZoom={zoom}
              onPan={pan}
              height={compact ? 230 : 370}
              compact={compact}
            />
            <div className={cn('mt-3 flex items-center gap-3', compact && 'hidden')}>
              <span className="shrink-0 text-[10px] text-muted-foreground">과거</span>
              <input
                type="range"
                aria-label="차트 과거 구간 이동"
                min={0}
                max={Math.max(0, candles.length - view.count)}
                value={Math.max(0, candles.length - view.count - view.offset)}
                onChange={(event) =>
                  setViewport({
                    ...view,
                    offset: Math.max(0, candles.length - view.count - Number(event.target.value)),
                  })
                }
                className="h-1 w-full accent-foreground"
              />
              <Button variant="ghost" size="xs" onClick={() => setViewport({ ...view, offset: 0 })}>
                최근
              </Button>
            </div>
            {ready !== 'ready' && !compact && (
              <p role="status" className="mt-3 text-xs text-muted-foreground">
                {message}
              </p>
            )}
          </>
        ) : (
          <div
            role="status"
            className={cn(
              'flex flex-col items-center justify-center gap-4 rounded-xl bg-muted/15 px-7 text-center',
              compact ? 'h-full' : 'min-h-80',
            )}
          >
            {!result && !error && (
              <div
                className="flex h-20 items-end gap-2 opacity-30 motion-safe:animate-pulse"
                aria-hidden="true"
              >
                {[32, 44, 36, 60, 52, 70, 58].map((height) => (
                  <span
                    key={height}
                    className="w-2 rounded-sm bg-muted-foreground"
                    style={{ height }}
                  />
                ))}
              </div>
            )}
            <p className="max-w-xs text-xs leading-6 text-muted-foreground">
              {ready === 'ready' && result?.data.length
                ? '가격 범위가 올바른 일봉이 없습니다. 원본 데이터를 확인해 주세요.'
                : message}
            </p>
          </div>
        )}
      </div>
    </section>
  )
}
