import { type ChartSpec, MAX_ARTIFACT_LENGTH, parseChart, webUrl } from './visualization.ts'

export type Tone = 'default' | 'muted' | 'positive' | 'negative'
export type UIElement =
  | { type: 'stack' | 'grid'; columns?: number; children: UIElement[] }
  | { type: 'card'; title?: string; description?: string; children: UIElement[] }
  | { type: 'text'; text: string; tone?: Tone }
  | { type: 'metric'; label: string; value: string; detail?: string; tone?: Tone }
  | { type: 'badge'; text: string; tone?: Tone }
  | { type: 'tabs'; tabs: { label: string; content: UIElement }[] }
  | {
      type: 'table'
      columns: { key: string; label: string }[]
      rows: Record<string, string | number | null>[]
    }
  | { type: 'chart'; spec: ChartSpec }
  | { type: 'sources'; items: { title: string; url: string; description?: string }[] }
  | { type: 'separator' }
export interface UISpec {
  version: 1
  title: string
  description?: string
  body: UIElement
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('UI 객체가 필요합니다.')
  return value as Record<string, unknown>
}
function fields(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new Error('지원하지 않는 UI 속성입니다. 코드·스타일 대신 공통 컴포넌트를 사용해 주세요.')
}
function str(value: unknown, optional = false): string | undefined {
  if (optional && value === undefined) return undefined
  if (typeof value !== 'string' || value.length > 4000 || (!optional && !value.trim()))
    throw new Error('UI 텍스트는 1~4,000자여야 합니다.')
  return value
}
function list(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > max)
    throw new Error(`UI 목록은 1~${max}개여야 합니다.`)
  return value
}
function tone(value: unknown): Tone | undefined {
  if (value === undefined) return undefined
  if (!['default', 'muted', 'positive', 'negative'].includes(String(value)))
    throw new Error('지원하지 않는 의미 색상입니다.')
  return value as Tone
}
export function parseUI(source: string): UISpec {
  if (source.length > MAX_ARTIFACT_LENGTH) throw new Error('UI 데이터가 너무 큽니다.')
  const spec = object(JSON.parse(source))
  fields(spec, ['version', 'title', 'description', 'body'])
  if (spec.version !== 1) throw new Error('지원하지 않는 UI 버전입니다.')
  let count = 0
  function node(input: unknown, depth: number): UIElement {
    if (++count > 150 || depth > 10) throw new Error('UI 구성은 최대 150개, 10단계까지 지원합니다.')
    const n = object(input)
    switch (n.type) {
      case 'stack':
      case 'grid': {
        fields(n, ['type', 'columns', 'children'])
        if (
          n.columns !== undefined &&
          (typeof n.columns !== 'number' || ![1, 2, 3, 4].includes(n.columns))
        )
          throw new Error('열 수는 1~4여야 합니다.')
        return {
          type: n.type,
          columns: n.columns === undefined ? undefined : Number(n.columns),
          children: list(n.children, 50).map((child) => node(child, depth + 1)),
        }
      }
      case 'card':
        fields(n, ['type', 'title', 'description', 'children'])
        return {
          type: 'card',
          title: str(n.title, true),
          description: str(n.description, true),
          children: list(n.children, 50).map((child) => node(child, depth + 1)),
        }
      case 'text':
      case 'badge':
        fields(n, ['type', 'text', 'tone'])
        return { type: n.type, text: str(n.text) as string, tone: tone(n.tone) }
      case 'metric':
        fields(n, ['type', 'label', 'value', 'detail', 'tone'])
        return {
          type: 'metric',
          label: str(n.label) as string,
          value: str(n.value) as string,
          detail: str(n.detail, true),
          tone: tone(n.tone),
        }
      case 'tabs':
        fields(n, ['type', 'tabs'])
        return {
          type: 'tabs',
          tabs: list(n.tabs, 8).map((tab) => {
            const t = object(tab)
            fields(t, ['label', 'content'])
            return { label: str(t.label) as string, content: node(t.content, depth + 1) }
          }),
        }
      case 'table': {
        fields(n, ['type', 'columns', 'rows'])
        const columns = list(n.columns, 12).map((column) => {
          const c = object(column)
          fields(c, ['key', 'label'])
          if (
            typeof c.key !== 'string' ||
            !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(c.key) ||
            ['constructor', 'prototype'].includes(c.key)
          )
            throw new Error('잘못된 표 열 이름입니다.')
          return { key: c.key, label: str(c.label) as string }
        })
        if (new Set(columns.map((c) => c.key)).size !== columns.length)
          throw new Error('표 열 이름이 중복되었습니다.')
        const rows = list(n.rows, 500).map((row) => {
          const r = object(row)
          fields(
            r,
            columns.map((c) => c.key),
          )
          return Object.fromEntries(
            columns.map((c) => {
              const value = r[c.key]
              if (
                !(
                  value === null ||
                  (typeof value === 'number' && Number.isFinite(value)) ||
                  (typeof value === 'string' && value.length <= 4000)
                )
              )
                throw new Error('표 값은 문자·숫자·null이어야 합니다.')
              return [c.key, value]
            }),
          )
        })
        return { type: 'table', columns, rows }
      }
      case 'chart':
        fields(n, ['type', 'spec'])
        return { type: 'chart', spec: parseChart(JSON.stringify(n.spec)) }
      case 'sources':
        fields(n, ['type', 'items'])
        return {
          type: 'sources',
          items: list(n.items, 30).map((item) => {
            const s = object(item)
            fields(s, ['title', 'url', 'description'])
            return {
              title: str(s.title) as string,
              url: webUrl(s.url),
              description: str(s.description, true),
            }
          }),
        }
      case 'separator':
        fields(n, ['type'])
        return { type: 'separator' }
      default:
        throw new Error('지원하지 않는 UI 컴포넌트입니다.')
    }
  }
  return {
    version: 1,
    title: str(spec.title) as string,
    description: str(spec.description, true),
    body: node(spec.body, 0),
  }
}
