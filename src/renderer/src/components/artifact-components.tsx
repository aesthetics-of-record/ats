import { ArrowDown, ArrowUp, ExternalLink, Search } from 'lucide-react'
import { type ReactNode, useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { Tone } from '../../../shared/artifact-ui'
import { type ChartSpec, parseChart } from '../../../shared/visualization'
import { ArtifactChart } from './artifact-chart'

export const toneClass = {
  default: 'text-foreground',
  muted: 'text-muted-foreground',
  positive: 'text-red-500 dark:text-red-400',
  negative: 'text-blue-600 dark:text-blue-400',
}
export function MetricCard({
  label,
  value,
  detail,
  tone = 'default',
}: {
  label: string
  value: string | number
  detail?: string
  tone?: Tone
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
      </CardHeader>
      <CardContent>
        <p className={`text-2xl font-semibold tracking-tight tabular-nums ${toneClass[tone]}`}>
          {value}
        </p>
        {detail && <p className="mt-2 text-xs text-muted-foreground">{detail}</p>}
      </CardContent>
    </Card>
  )
}
export function DashboardGrid({
  columns = 2,
  children,
}: {
  columns?: number
  children: ReactNode
}) {
  return (
    <div
      className="artifact-grid"
      style={{
        gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, max(180px, calc((100% - ${(columns - 1) * 16}px) / ${columns}))), 1fr))`,
      }}
    >
      {children}
    </div>
  )
}
export function StatusBadge({ children, tone = 'default' }: { children: ReactNode; tone?: Tone }) {
  return (
    <Badge variant="secondary" className={toneClass[tone]}>
      {children}
    </Badge>
  )
}
export function Chart({ spec }: { spec: ChartSpec }) {
  const checked = useMemo(() => parseChart(JSON.stringify(spec)), [spec])
  return (
    <div className="min-w-0">
      <p className="mb-3 text-sm font-medium">{checked.title}</p>
      <ArtifactChart spec={checked} />
    </div>
  )
}
export interface TableData {
  columns: { key: string; label: string }[]
  rows: Record<string, string | number | null>[]
}
export function DataTable({ columns, rows }: TableData) {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<{ key: string; descending: boolean }>()
  const filtered = useMemo(() => {
    const result = rows.filter((row) =>
      columns.some((c) =>
        String(row[c.key] ?? '')
          .toLocaleLowerCase()
          .includes(query.toLocaleLowerCase()),
      ),
    )
    if (sort)
      result.sort((a, b) => {
        const av = a[sort.key],
          bv = b[sort.key]
        const difference =
          typeof av === 'number' && typeof bv === 'number'
            ? av - bv
            : String(av ?? '').localeCompare(String(bv ?? ''), 'ko', { numeric: true })
        return sort.descending ? -difference : difference
      })
    return result
  }, [columns, rows, query, sort])
  return (
    <div className="space-y-3">
      <div className="relative max-w-64">
        <Search className="absolute top-2.5 left-3 size-3.5 text-muted-foreground" />
        <Input
          aria-label="표 검색"
          placeholder="항목 검색"
          className="pl-9"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="max-h-80 overflow-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              {columns.map((column) => (
                <TableHead
                  key={column.key}
                  aria-sort={
                    sort?.key === column.key
                      ? sort.descending
                        ? 'descending'
                        : 'ascending'
                      : 'none'
                  }
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setSort({
                        key: column.key,
                        descending: sort?.key === column.key ? !sort.descending : false,
                      })
                    }
                  >
                    {column.label}
                    {sort?.key === column.key && (sort.descending ? <ArrowDown /> : <ArrowUp />)}
                  </Button>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((row) => (
              <TableRow key={rows.indexOf(row)}>
                {columns.map((column) => (
                  <TableCell key={column.key} className="tabular-nums">
                    {row[column.key] === null
                      ? '—'
                      : typeof row[column.key] === 'number'
                        ? Number(row[column.key]).toLocaleString('ko-KR')
                        : row[column.key]}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {!filtered.length && (
        <p className="text-xs text-muted-foreground">일치하는 항목이 없습니다.</p>
      )}
    </div>
  )
}
export function SourceList({
  items,
  onOpen,
}: {
  items: { title: string; url: string; description?: string }[]
  onOpen?: (url: string) => void
}) {
  return (
    <div className="divide-y divide-border">
      {items.map((item) => (
        <div key={`${item.url}:${item.title}`} className="py-3">
          <a
            href={item.url}
            className="flex items-center gap-2 text-sm font-medium hover:underline"
            onClick={
              onOpen
                ? (event) => {
                    event.preventDefault()
                    onOpen(item.url)
                  }
                : undefined
            }
          >
            {item.title}
            <ExternalLink className="size-3 shrink-0 text-muted-foreground" />
          </a>
          {item.description && (
            <p className="mt-1 text-xs text-muted-foreground">{item.description}</p>
          )}
        </div>
      ))}
    </div>
  )
}
