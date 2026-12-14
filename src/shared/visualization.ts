export const CHART_TYPES = ['area', 'bar', 'line', 'pie', 'radar', 'radial'] as const
export type ChartType = (typeof CHART_TYPES)[number]
export interface ChartSpec {
  version: 1
  title: string
  description?: string
  type: ChartType
  xKey: string
  series: { key: string; label: string; color?: string }[]
  data: Record<string, string | number | null>[]
  stacked?: boolean
  horizontal?: boolean
  donut?: boolean
  labels?: boolean
  dots?: boolean
  grid?: boolean
  legend?: boolean
  curve?: 'linear' | 'monotone' | 'step'
  unit?: string
  source?: string
  sourceUrl?: string
}

export const MAX_ARTIFACT_LENGTH = 500_000
const keyPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
function validKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    keyPattern.test(value) &&
    !['constructor', 'prototype', '__proto__', 'fill'].includes(value)
  )
}
function shortString(value: unknown, max = 300): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max
}

export function parseChart(source: string): ChartSpec {
  if (source.length > MAX_ARTIFACT_LENGTH) throw new Error('차트 데이터가 너무 큽니다.')
  const value: unknown = JSON.parse(source)
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('차트 객체가 필요합니다.')
  const spec = value as ChartSpec
  if (
    spec.version !== 1 ||
    !CHART_TYPES.includes(spec.type) ||
    !shortString(spec.title) ||
    !validKey(spec.xKey)
  )
    throw new Error('차트 버전, 종류, 제목 또는 가로축을 확인해 주세요.')
  if (
    !Array.isArray(spec.series) ||
    spec.series.length < 1 ||
    spec.series.length > 12 ||
    spec.series.some(
      (s) =>
        !s ||
        !validKey(s.key) ||
        !shortString(s.label, 100) ||
        (s.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(s.color)),
    ) ||
    new Set(spec.series.map((s) => s.key)).size !== spec.series.length
  )
    throw new Error('차트 계열 형식이 올바르지 않습니다.')
  if (
    !Array.isArray(spec.data) ||
    !spec.data.length ||
    spec.data.length > 2000 ||
    spec.data.some(
      (row) =>
        !row ||
        typeof row !== 'object' ||
        Array.isArray(row) ||
        Object.keys(row).length > 30 ||
        Object.values(row).some(
          (v) =>
            v !== null &&
            !(typeof v === 'number' && Number.isFinite(v)) &&
            !(typeof v === 'string' && v.length <= 500),
        ) ||
        !['string', 'number'].includes(typeof row[spec.xKey]) ||
        spec.series.some(
          (s) =>
            row[s.key] !== null && (typeof row[s.key] !== 'number' || !Number.isFinite(row[s.key])),
        ),
    )
  )
    throw new Error('차트 데이터는 최대 2,000행이며 계열 값은 숫자 또는 null이어야 합니다.')
  if (
    ['pie', 'radial'].includes(spec.type) &&
    (spec.series.length !== 1 ||
      spec.data.length > 50 ||
      spec.data.some((row) => Number(row[spec.series[0].key]) < 0))
  )
    throw new Error('파이·방사형 차트는 음수가 없는 한 계열, 최대 50개 항목을 사용해 주세요.')
  for (const field of [
    'stacked',
    'horizontal',
    'donut',
    'labels',
    'dots',
    'grid',
    'legend',
  ] as const)
    if (spec[field] !== undefined && typeof spec[field] !== 'boolean')
      throw new Error(`${field} 값은 true 또는 false여야 합니다.`)
  if (spec.curve !== undefined && !['linear', 'monotone', 'step'].includes(spec.curve))
    throw new Error('지원하지 않는 곡선입니다.')
  for (const field of ['description', 'unit', 'source', 'sourceUrl'] as const)
    if (spec[field] !== undefined && !shortString(spec[field], 2000))
      throw new Error(`${field} 형식이 올바르지 않습니다.`)
  if (spec.sourceUrl) webUrl(spec.sourceUrl)
  return spec
}

export function webUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 8192)
    throw new Error('올바른 웹 주소를 입력해 주세요.')
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    throw new Error('HTTP 또는 HTTPS 웹 주소만 열 수 있습니다.')
  return url.href
}

export type ArtifactKind = 'chart' | 'html' | 'ui' | 'react'
export type VisualBlock = {
  kind: 'markdown' | ArtifactKind
  source: string
  complete: boolean
  offset: number
}
// Read only top-level fenced blocks. Ordinary code samples (including nested fences) stay code.
export function visualizationBlocks(text: string): VisualBlock[] {
  const blocks: VisualBlock[] = []
  const pattern = /^ {0,3}(`{3,}|~{3,})([^\n]*)\n/gm
  let cursor = 0
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const fence = match[1]
    const endPattern = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*(?:\\n|$)`, 'gm')
    endPattern.lastIndex = pattern.lastIndex
    const end = endPattern.exec(text)
    const language = match[2].trim()
    const kind = ['ats-chart', 'ats-html', 'ats-ui', 'ats-react'].includes(language)
      ? (language.slice(4) as ArtifactKind)
      : undefined
    if (kind) {
      if (match.index > cursor)
        blocks.push({
          kind: 'markdown',
          source: text.slice(cursor, match.index),
          complete: true,
          offset: cursor,
        })
      blocks.push({
        kind,
        source: text.slice(pattern.lastIndex, end?.index ?? text.length),
        complete: Boolean(end),
        offset: match.index,
      })
      cursor = end ? endPattern.lastIndex : text.length
    }
    if (!end) break
    pattern.lastIndex = endPattern.lastIndex
  }
  if (cursor < text.length)
    blocks.push({ kind: 'markdown', source: text.slice(cursor), complete: true, offset: cursor })
  return blocks
}

export interface BrowserState {
  url: string
  title: string
  loading: boolean
  canBack: boolean
  canForward: boolean
  error?: string
}
export interface PreviewBounds {
  x: number
  y: number
  width: number
  height: number
}
export type BrowserCommand =
  | { type: 'open'; url: string }
  | { type: 'back' | 'forward' | 'reload' | 'close' }
  | { type: 'bounds'; bounds: PreviewBounds | null }
