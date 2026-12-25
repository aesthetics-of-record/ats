import { useEffect, useId, useRef, useState } from 'react'
import {
  type CandleInterval,
  type ChartBar,
  candleLabels,
  chartDate,
  chartNumber,
  type MovingAverage,
} from '@/lib/daily-chart'

/**
 * Moving-average strokes: hues kept clear of the red/blue candles (checked for colour-blind
 * separation); the slowest line is neutral. The legend's period numbers carry identity too.
 */
const AVERAGE_STROKE: Record<number, string> = {
  5: 'stroke-[#c0369f]',
  20: 'stroke-[#d48a00] dark:stroke-[#c98500]',
  60: 'stroke-[#0f9f6e]',
  120: 'stroke-current opacity-70',
}

function averagePath(
  values: (number | null)[],
  x: (i: number) => number,
  y: (v: number) => number,
) {
  let path = ''
  let drawing = false
  values.forEach((value, i) => {
    if (value === null) {
      drawing = false
      return
    }
    path += `${drawing ? 'L' : 'M'}${x(i).toFixed(1)} ${y(value).toFixed(1)}`
    drawing = true
  })
  return path
}

export function CandlePlot({
  bars,
  averages = [],
  interval,
  onZoom,
  onPan,
  height: preferredHeight = 370,
  compact = false,
}: {
  bars: ChartBar[]
  /** Moving averages aligned with `bars` (null where the window is not full yet). */
  averages?: MovingAverage[]
  interval: CandleInterval
  onZoom: (factor: number, anchor: number) => void
  onPan: (delta: number) => void
  /** Plot height in px; price and volume panes keep their proportions. */
  height?: number
  /** Fit the remaining sidebar height, keeping the selected candle summary in view. */
  compact?: boolean
}) {
  const [availableHeight, setAvailableHeight] = useState<number>()
  const height = compact ? (availableHeight ?? preferredHeight) : preferredHeight
  const plot = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; id: number } | undefined>(undefined)
  const wheelDelta = useRef(0)
  const [width, setWidth] = useState(560)
  const [index, setIndex] = useState<number>()
  const clip = `ma-clip-${useId().replace(/[^\w-]/g, '')}`
  useEffect(() => {
    const element = plot.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      setWidth(Math.max(280, element.clientWidth))
      if (compact) setAvailableHeight(Math.max(80, element.clientHeight))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [compact])
  const rangeKey = `${interval}:${bars[0]?.date}:${bars.at(-1)?.date}:${bars.length}`
  useEffect(() => {
    if (rangeKey) setIndex(undefined)
  }, [rangeKey])
  useEffect(() => {
    const element = plot.current
    if (!element) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      wheelDelta.current +=
        event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1)
      if (Math.abs(wheelDelta.current) < 12) return
      const delta = Math.max(-240, Math.min(240, wheelDelta.current))
      wheelDelta.current = 0
      const point = event.clientX - element.getBoundingClientRect().left
      onZoom(Math.exp(delta * 0.003), Math.max(0, Math.min(1, (point - 8) / (width - 84))))
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [onZoom, width, height])
  if (!bars.length) return null
  const left = 8,
    right = width - 76,
    top = 20,
    bottom = Math.round(height * (compact && height < 145 ? 0.6 : 0.67)),
    volumeTop = Math.round(height * (compact && height < 145 ? 0.66 : 0.757)),
    volumeBottom = compact ? height - 19 : Math.round(height * 0.919)
  const tickCount = height < 145 ? 3 : height < 185 ? 4 : 5
  const min = Math.min(...bars.map((row) => Number(row.low)))
  const max = Math.max(...bars.map((row) => Number(row.high)))
  const padding = Math.max((max - min) * 0.08, max * 0.005, 1)
  const floor = Math.max(0, min - padding),
    ceiling = max + padding
  const y = (value: number) => bottom - ((value - floor) / (ceiling - floor)) * (bottom - top)
  const step = (right - left) / bars.length
  const x = (i: number) => left + (i + 0.5) * step
  const barWidth = Math.max(0.7, Math.min(10, step * 0.65))
  const maxVolume = Math.max(1, ...bars.map((row) => Number(row.volume ?? 0)))
  const selected = bars[index ?? bars.length - 1] ?? bars[bars.length - 1]
  const up = Number(selected.close) >= Number(selected.open)
  // Legend: period and the hovered (or last) candle's average; values drop when too narrow.
  const lines = averages.filter((line) => line.values.some((value) => value !== null))
  const legend = lines.map((line) => {
    const value = line.values[index ?? bars.length - 1]
    return {
      ...line,
      label: String(line.period),
      value: value === null || value === undefined ? '—' : chartNumber(Math.round(value)),
    }
  })
  const entryWidth = (entry: (typeof legend)[number], withValue: boolean) =>
    13 + entry.label.length * 6 + (withValue ? 4 + entry.value.length * 6 : 0) + 10
  const showValues =
    legend.reduce((sum, entry) => sum + entryWidth(entry, true), 0) <=
    width - (compact && height < 145 ? 76 : 16)
  let legendX = left
  const legendItems = legend.map((entry) => {
    const item = { ...entry, x: legendX }
    legendX += entryWidth(entry, showValues)
    return item
  })
  return (
    <div className={compact ? 'flex min-h-0 flex-1 flex-col' : undefined}>
      <div
        className={
          compact
            ? 'market-chart-summary h-[42px] shrink-0 space-y-0.5 overflow-hidden px-1 tabular-nums'
            : 'min-h-22 space-y-2 px-1 pb-4 tabular-nums'
        }
      >
        <div className="flex items-baseline gap-3">
          <strong
            className={`${compact ? 'text-[15px] leading-5' : 'text-2xl'} font-semibold ${up ? 'text-red-500' : 'text-blue-500'}`}
          >
            {chartNumber(selected.close)}
            <span className="ml-1 text-xs font-normal">원</span>
          </strong>
          <span
            className={
              compact
                ? 'truncate text-[10px] text-muted-foreground'
                : 'text-[11px] text-muted-foreground'
            }
          >
            {chartDate(selected.date)}
            {selected.endDate && selected.endDate !== selected.date
              ? selected.date.length >= 12 && selected.endDate.startsWith(selected.date.slice(0, 8))
                ? `~${selected.endDate.slice(8, 10)}:${selected.endDate.slice(10, 12)}`
                : ` — ${chartDate(selected.endDate)}`
              : ''}
            {selected.provisional ? ' · 진행 중' : ''}
          </span>
        </div>
        <dl
          className={
            compact
              ? 'flex flex-nowrap justify-between gap-x-1.5 overflow-hidden text-[10px] whitespace-nowrap'
              : 'flex flex-wrap gap-x-4 gap-y-1 text-[11px]'
          }
        >
          {(
            [
              ['시', selected.open],
              ['고', selected.high],
              ['저', selected.low],
              ['거래량', selected.volume],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className={compact ? 'flex gap-1' : 'flex gap-1.5'}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd>
                {chartNumber(value)}
                {label === '거래량' ? '주' : ''}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <div
        ref={plot}
        role="slider"
        aria-valuemin={1}
        aria-valuemax={bars.length}
        aria-valuenow={(index ?? bars.length - 1) + 1}
        aria-valuetext={chartDate(selected.date)}
        tabIndex={0}
        aria-label={`${candleLabels[interval]}봉과 거래량 차트. 좌우 방향키로 날짜 이동`}
        className="min-h-0 flex-1 touch-none cursor-crosshair rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        onKeyDown={(event) => {
          if (['+', '=', '-', 'PageUp', 'PageDown'].includes(event.key)) {
            event.preventDefault()
            if (event.key === 'PageUp' || event.key === 'PageDown')
              onPan(Math.round(bars.length / 2) * (event.key === 'PageUp' ? 1 : -1))
            else onZoom(event.key === '-' ? 1.25 : 0.8, 0.5)
            return
          }
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            setIndex((value) =>
              Math.max(
                0,
                Math.min(
                  bars.length - 1,
                  (value ?? bars.length - 1) + (event.key === 'ArrowLeft' ? -1 : 1),
                ),
              ),
            )
          }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          event.currentTarget.focus()
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { x: event.clientX, id: event.pointerId }
        }}
        onPointerUp={(event) => {
          drag.current = undefined
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId)
        }}
        onPointerCancel={() => {
          drag.current = undefined
        }}
        onLostPointerCapture={() => {
          drag.current = undefined
        }}
        onPointerMove={(event) => {
          if (drag.current?.id === event.pointerId) {
            const delta = Math.trunc((event.clientX - drag.current.x) / step)
            if (delta) {
              drag.current.x += delta * step
              onPan(delta)
            }
            return
          }
          const box = event.currentTarget.getBoundingClientRect()
          const point = event.clientX - box.left
          setIndex(
            point >= left && point <= right
              ? Math.max(0, Math.min(bars.length - 1, Math.floor((point - left) / step)))
              : undefined,
          )
        }}
        onPointerLeave={() => setIndex(undefined)}
      >
        <svg
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${bars.length}개 ${candleLabels[interval]}봉과 거래량`}
          className="select-none text-muted-foreground"
        >
          <title>
            시가·고가·저가·종가, 이동평균선과 거래량. 마우스 또는 방향키로 일별 수치를 확인하세요.
          </title>
          <defs>
            <clipPath id={clip}>
              <rect x={left} y={top} width={right - left} height={bottom - top} />
            </clipPath>
          </defs>
          {Array.from({ length: tickCount }, (_, i) => {
            const value = ceiling - ((ceiling - floor) * i) / (tickCount - 1)
            return (
              <g key={value}>
                <line
                  x1={left}
                  x2={right}
                  y1={y(value)}
                  y2={y(value)}
                  stroke="currentColor"
                  opacity={0.12}
                />
                <text x={right + 9} y={y(value) + 4} fill="currentColor" fontSize={10}>
                  {chartNumber(Math.round(value))}
                </text>
              </g>
            )
          })}
          <text
            x={compact ? right + 9 : left}
            y={compact ? (volumeTop + volumeBottom) / 2 + 3 : volumeTop - 9}
            fill="currentColor"
            fontSize={10}
          >
            거래량
          </text>
          <line
            x1={left}
            x2={right}
            y1={volumeBottom}
            y2={volumeBottom}
            stroke="currentColor"
            opacity={0.12}
          />
          {bars.map((row, i) => {
            const color = Number(row.close) >= Number(row.open) ? '#ef4444' : '#3b82f6'
            const bodyTop = y(Math.max(Number(row.open), Number(row.close)))
            const bodyBottom = y(Math.min(Number(row.open), Number(row.close)))
            const volumeHeight = (Number(row.volume ?? 0) / maxVolume) * (volumeBottom - volumeTop)
            return (
              <g key={row.date} data-candle={row.date}>
                <line
                  x1={x(i)}
                  x2={x(i)}
                  y1={y(Number(row.high))}
                  y2={y(Number(row.low))}
                  stroke={color}
                />
                <rect
                  x={x(i) - barWidth / 2}
                  y={bodyTop}
                  width={barWidth}
                  height={Math.max(1, bodyBottom - bodyTop)}
                  fill={color}
                />
                <rect
                  x={x(i) - barWidth / 2}
                  y={volumeBottom - volumeHeight}
                  width={barWidth}
                  height={volumeHeight}
                  fill={color}
                  opacity={0.6}
                />
              </g>
            )
          })}
          {/* Thin moving averages over the candles, clipped to the price pane. */}
          <g clipPath={`url(#${clip})`} fill="none" strokeWidth={1} strokeLinejoin="round">
            {lines.map((line) => (
              <path
                key={line.period}
                data-ma={line.period}
                d={averagePath(line.values, x, y)}
                className={AVERAGE_STROKE[line.period] ?? 'stroke-current'}
              />
            ))}
          </g>
          {legendItems.length > 0 && (
            <g fontSize={10}>
              {legendItems.map((item) => (
                <g key={item.period} data-ma-legend={item.period}>
                  <line
                    x1={item.x}
                    x2={item.x + 10}
                    y1={9}
                    y2={9}
                    strokeWidth={2}
                    className={AVERAGE_STROKE[item.period] ?? 'stroke-current'}
                  />
                  <text x={item.x + 13} y={12.5} fill="currentColor">
                    {item.label}
                    {showValues && (
                      <tspan dx={4} className="fill-foreground/80">
                        {item.value}
                      </tspan>
                    )}
                  </text>
                </g>
              ))}
            </g>
          )}
          {[0, Math.floor((bars.length - 1) / 2), bars.length - 1]
            .filter((v, i, a) => a.indexOf(v) === i)
            .map((i) => (
              <text
                key={i}
                x={x(i)}
                y={height - (compact ? 5 : 10)}
                textAnchor={i === 0 ? 'start' : i === bars.length - 1 ? 'end' : 'middle'}
                fill="currentColor"
                fontSize={10}
              >
                {chartDate(bars[i].date)}
              </text>
            ))}
          {index !== undefined && bars[index] && (
            <line
              x1={x(index)}
              x2={x(index)}
              y1={top}
              y2={volumeBottom}
              stroke="currentColor"
              opacity={0.6}
              strokeDasharray="3 3"
            />
          )}
        </svg>
      </div>
    </div>
  )
}
