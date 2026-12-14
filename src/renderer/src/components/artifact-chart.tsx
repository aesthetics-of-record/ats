import { useMemo, useState } from 'react'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  Radar,
  RadarChart,
  RadialBar,
  RadialBarChart,
  XAxis,
  YAxis,
} from 'recharts'
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import type { ChartSpec } from '../../../shared/visualization'

const colors = [
  '#3b82f6',
  '#14b8a6',
  '#f59e0b',
  '#a78bfa',
  '#f43f5e',
  '#06b6d4',
  '#84cc16',
  '#f97316',
  '#6366f1',
  '#ec4899',
  '#10b981',
  '#64748b',
]
const compact = new Intl.NumberFormat('ko-KR', { notation: 'compact', maximumFractionDigits: 1 })

export function ArtifactChart({ spec }: { spec: ChartSpec }) {
  const [hidden, setHidden] = useState<string[]>([])
  const [table, setTable] = useState(false)
  const config = useMemo(
    () =>
      Object.fromEntries(
        spec.series.map((s, i) => [
          s.key,
          { label: s.label, color: s.color ?? colors[i % colors.length] },
        ]),
      ),
    [spec],
  )
  const series = spec.series.filter((s) => !hidden.includes(s.key))
  const circular = spec.type === 'pie' || spec.type === 'radial'
  const data = useMemo<Record<string, string | number | null>[]>(
    () => spec.data.map((row, i) => ({ ...row, fill: colors[i % colors.length] })),
    [spec],
  )
  const tooltip = <ChartTooltip content={<ChartTooltipContent />} />
  const axes = (
    <>
      {spec.grid !== false && <CartesianGrid vertical={false} />}
      {spec.grid !== false && !spec.horizontal && (
        // 일자(x축 항목)별 경계선: 가로 그리드보다 옅게 표시
        <CartesianGrid horizontal={false} syncWithTicks strokeOpacity={0.45} />
      )}
      <XAxis
        type={spec.horizontal ? 'number' : 'category'}
        dataKey={spec.horizontal ? undefined : spec.xKey}
        tickLine={false}
        axisLine={false}
        tickMargin={10}
        tickFormatter={spec.horizontal ? compact.format : undefined}
      />
      <YAxis
        type={spec.horizontal ? 'category' : 'number'}
        dataKey={spec.horizontal ? spec.xKey : undefined}
        tickLine={false}
        axisLine={false}
        width={spec.horizontal ? 85 : 55}
        tickFormatter={spec.horizontal ? undefined : compact.format}
      />
      {tooltip}
    </>
  )
  const margin = { top: spec.labels ? 25 : 12, right: 16, bottom: 8, left: 0 }
  const layout = spec.horizontal ? 'vertical' : 'horizontal'
  const labels = spec.labels ? (
    <LabelList position={spec.horizontal ? 'right' : 'top'} fontSize={11} />
  ) : null
  const color = (key: string) => config[key].color
  const lineProps = {
    type: spec.curve ?? 'monotone',
    isAnimationActive: false,
    connectNulls: false,
  } as const
  const chart =
    spec.type === 'bar' ? (
      <BarChart accessibilityLayer data={spec.data} layout={layout} margin={margin}>
        {axes}
        {series.map((s) => (
          <Bar
            key={s.key}
            dataKey={s.key}
            name={s.label}
            fill={color(s.key)}
            radius={spec.stacked ? 0 : 4}
            stackId={spec.stacked ? 'total' : undefined}
            isAnimationActive={false}
          >
            {labels}
          </Bar>
        ))}
      </BarChart>
    ) : spec.type === 'area' ? (
      <AreaChart accessibilityLayer data={spec.data} layout={layout} margin={margin}>
        {axes}
        {series.map((s) => (
          <Area
            key={s.key}
            dataKey={s.key}
            name={s.label}
            stroke={color(s.key)}
            fill={color(s.key)}
            fillOpacity={0.16}
            strokeWidth={2}
            stackId={spec.stacked ? 'total' : undefined}
            dot={spec.dots}
            {...lineProps}
          >
            {labels}
          </Area>
        ))}
      </AreaChart>
    ) : spec.type === 'line' ? (
      <LineChart accessibilityLayer data={spec.data} layout={layout} margin={margin}>
        {axes}
        {series.map((s) => (
          <Line
            key={s.key}
            dataKey={s.key}
            name={s.label}
            stroke={color(s.key)}
            strokeWidth={2}
            dot={spec.dots ?? false}
            {...lineProps}
          >
            {labels}
          </Line>
        ))}
      </LineChart>
    ) : spec.type === 'pie' ? (
      <PieChart accessibilityLayer>
        {tooltip}
        <Pie
          data={data}
          dataKey={spec.series[0].key}
          nameKey={spec.xKey}
          innerRadius={spec.donut ? '55%' : 0}
          outerRadius="78%"
          paddingAngle={2}
          label={spec.labels}
          isAnimationActive={false}
        >
          {data.map((row, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: Rows belong to one immutable completed artifact; labels may repeat.
            <Cell key={`${String(row[spec.xKey])}-${i}`} fill={colors[i % colors.length]} />
          ))}
        </Pie>
      </PieChart>
    ) : spec.type === 'radar' ? (
      <RadarChart accessibilityLayer data={spec.data} outerRadius="72%">
        {spec.grid !== false && <PolarGrid />}
        <PolarAngleAxis dataKey={spec.xKey} />
        {tooltip}
        {series.map((s) => (
          <Radar
            key={s.key}
            dataKey={s.key}
            name={s.label}
            stroke={color(s.key)}
            fill={color(s.key)}
            fillOpacity={0.18}
            dot={spec.dots}
            isAnimationActive={false}
          />
        ))}
      </RadarChart>
    ) : (
      <RadialBarChart
        accessibilityLayer
        data={data}
        innerRadius="20%"
        outerRadius="95%"
        startAngle={90}
        endAngle={-270}
      >
        {tooltip}
        <RadialBar
          dataKey={spec.series[0].key}
          name={spec.series[0].label}
          background
          cornerRadius={6}
          label={spec.labels ? { position: 'insideStart', fill: '#fff' } : false}
          isAnimationActive={false}
        />
      </RadialBarChart>
    )
  return (
    <div className="artifact-chart not-prose">
      <ChartContainer
        config={config}
        className="h-[300px] min-h-[260px] w-full aspect-auto"
        aria-label={`${spec.title}${spec.unit ? ` (${spec.unit})` : ''}`}
      >
        {chart}
      </ChartContainer>
      {spec.legend !== false && (
        <div className="mt-3 flex flex-wrap justify-center gap-x-4 gap-y-2 text-xs">
          {circular
            ? data.map((row, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: Completed artifact rows have stable positions, including duplicate labels.
                <span key={`${String(row[spec.xKey])}-${i}`} className="flex items-center gap-1.5">
                  <span
                    className="size-2 rounded-full"
                    style={{ background: colors[i % colors.length] }}
                  />
                  {String(row[spec.xKey])}
                </span>
              ))
            : spec.series.map((s) => (
                <button
                  type="button"
                  key={s.key}
                  aria-pressed={!hidden.includes(s.key)}
                  className="flex items-center gap-1.5 disabled:opacity-40"
                  style={{ opacity: hidden.includes(s.key) ? 0.4 : 1 }}
                  onClick={() =>
                    setHidden((old) =>
                      old.includes(s.key)
                        ? old.filter((key) => key !== s.key)
                        : old.length < spec.series.length - 1
                          ? [...old, s.key]
                          : old,
                    )
                  }
                >
                  <span className="size-2 rounded-full" style={{ background: color(s.key) }} />
                  {s.label}
                </button>
              ))}
        </div>
      )}
      <div className="mt-4 flex items-center justify-between text-[11px] text-muted-foreground">
        <span>{spec.unit ? `단위: ${spec.unit}` : ''}</span>
        <button
          type="button"
          aria-expanded={table}
          onClick={() => setTable((value) => !value)}
          className="hover:text-foreground"
        >
          {table ? '데이터 접기' : '데이터 보기'}
        </button>
      </div>
      {table && (
        <div className="mt-3 max-h-64 overflow-auto rounded-lg border">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">{spec.title} 원본 데이터</caption>
            <thead className="sticky top-0 bg-muted">
              <tr>
                <th className="p-2">항목</th>
                {spec.series.map((s) => (
                  <th key={s.key} className="p-2 text-right">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {spec.data.map((row, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: Read-only snapshot; duplicate labels are valid.
                <tr key={`${String(row[spec.xKey])}-${i}`} className="border-t">
                  <td className="p-2">{row[spec.xKey]}</td>
                  {spec.series.map((s) => (
                    <td key={s.key} className="p-2 text-right tabular-nums">
                      {row[s.key] === null ? '—' : Number(row[s.key]).toLocaleString('ko-KR')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
