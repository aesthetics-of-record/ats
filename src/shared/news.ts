import { type AgentId, isAgentId } from './agents.ts'
import type { ModelConfig } from './models.ts'

/** 급등일보 public Telegram channel (t.me/FastStockNews). */
export const NEWS_DEFAULT_CHANNEL = 'FastStockNews'
export const NEWS_POLL_MS = 1000
/** Messages kept in the pushed state; older ones are paged on request. */
export const NEWS_STATE_LIMIT = 200
export const NEWS_PAGE_LIMIT = 100
/** A newly seen post is analysed automatically only when it was posted this recently. */
export const NEWS_AUTO_WINDOW_MS = 10 * 60_000
export const NEWS_PROMPT_LIMIT = 20_000
/** Choices for the minimum strength that raises a notification; 0 notifies every analysed post. */
export const NEWS_NOTIFY_STRENGTHS = [0, 40, 50, 60, 70, 80] as const

export const NEWS_ROLES = ['직접', '수혜', '테마', '피해', '언급'] as const
export type NewsRole = (typeof NEWS_ROLES)[number]
export const NEWS_SENTIMENTS = ['호재', '악재', '중립'] as const
export type NewsSentiment = (typeof NEWS_SENTIMENTS)[number]
export const NEWS_FRESHNESS = ['신규', '후속', '재탕'] as const
export type NewsFreshness = (typeof NEWS_FRESHNESS)[number]

export interface QuoteSnap {
  price: number | null
  ratio: number | null
  tradeValue: number | null
}

export interface NewsStock {
  code: string
  name: string
  role: NewsRole
  reason: string
  /** Naver cache quote when the analysis finished. */
  at?: QuoteSnap
}

export interface NewsThemeStock {
  code: string
  name: string
  /** Named by the AI as a leading stock of the theme (others come from Kiwoom theme data). */
  pick: boolean
  at?: QuoteSnap
}

export interface NewsTheme {
  name: string
  reason: string
  /** Matched Kiwoom (Infostock) theme whose constituents were added. */
  kiwoom?: { code: string; name: string }
  stocks: NewsThemeStock[]
}

export interface NewsResult {
  headline: string
  summary: string
  points: string[]
  sentiment: NewsSentiment
  category: string
  freshness: NewsFreshness
  /** Short-term price impact, 0-100. */
  strength: number
  /** Trend fit and persistence, 0-100. */
  trend: number
  rationale: string
  checkpoints: string[]
  stocks: NewsStock[]
  themes: NewsTheme[]
}

export interface NewsAnalysis {
  status: 'queued' | 'running' | 'done' | 'error'
  requestedAt: string
  startedAt?: string
  finishedAt?: string
  agentId: AgentId
  model?: string
  effort?: string
  error?: string
  /** Data notes, such as a Kiwoom theme lookup that failed. */
  notes?: string[]
  result?: NewsResult
}

export interface NewsPreview {
  url?: string
  site?: string
  title?: string
  description?: string
}

export interface NewsMessage {
  id: number
  channel: string
  /** Posting time (ISO). */
  date: string
  text: string
  links: string[]
  preview?: NewsPreview
  media?: boolean
  edited?: boolean
  forwardedFrom?: string
  firstSeenAt: string
  analysis?: NewsAnalysis
}

export interface NewsSettings {
  /** Poll the channel every second. */
  enabled: boolean
  channel: string
  /** Analyse each newly posted message. */
  autoAnalyze: boolean
  agentId: AgentId
  /** ACP session config values by config id (model, reasoning level, ...). */
  config: Record<string, string>
  /** Editable analysis guidelines; the app appends the data and the fixed output format. */
  prompt: string
  /** Add Kiwoom theme names and constituents when the broker is connected. */
  kiwoomThemes: boolean
  /** Desktop notification once the automatic analysis of a new post finishes. */
  notify: boolean
  /** Only analyses at least this strong notify; 0 also notifies failed analyses. */
  notifyMinStrength: number
  notifySound: boolean
}

/** A desktop notification for one analysed post. */
export interface NewsNotice {
  channel: string
  id: number
  title: string
  subtitle: string
  body: string
  silent: boolean
}

export interface NewsFeedStatus {
  status: 'off' | 'starting' | 'live' | 'error'
  title?: string
  lastPostAt?: string
  error?: string
  retryAt?: string
}

export interface NewsAnalyzerStatus {
  status: 'idle' | 'connecting' | 'ready' | 'error'
  error?: string
  queued: number
  running: number
}

export interface NewsState {
  revision: number
  settings: NewsSettings
  feed: NewsFeedStatus
  analyzer: NewsAnalyzerStatus
  /** Options offered by the last model lookup, per agent. */
  models: Partial<Record<AgentId, { options: ModelConfig[]; checkedAt: string }>>
  /** Ascending by id. */
  messages: NewsMessage[]
  hasOlder: boolean
}

export type NewsCommand =
  | { type: 'settings'; settings: Partial<NewsSettings> }
  | { type: 'analyze'; id: number }
  | { type: 'cancel'; id: number }
  | { type: 'refresh' }
  | { type: 'test-notify' }

export const DEFAULT_NEWS_PROMPT = `당신은 한국 주식 단기매매(데이트레이딩·스윙)를 돕는 시황 애널리스트입니다.
텔레그램 '급등일보' 채널에 방금 올라온 뉴스 한 건을 분석해, 지금 매매 판단에 바로 쓸 수 있게 정리합니다.

[분석 원칙]
1. 사실과 추정을 구분합니다. 뉴스에 없는 수치·계약 규모·일정을 지어내지 않습니다.
2. 관련 종목은 국내 상장(코스피·코스닥) 종목만, 정확한 정식 종목명으로 연관성이 높은 순서대로 최대 8개 고릅니다.
   - 직접: 뉴스의 당사자(발표·수주·개발·인수 주체)
   - 수혜: 공급망·고객사·경쟁 반사이익 등 실적에 직접 연결되는 종목
   - 테마: 같은 재료로 시장에서 함께 움직이는 테마 대장주·관련주
   - 피해: 이 뉴스로 불리해지는 종목
3. 테마는 시장에서 실제로 통용되는 테마로 최대 3개, 각 테마의 대표 종목을 대장주부터 최대 6개 고릅니다.
   키움 테마 목록이 제공되면 그 목록에서 가장 맞는 테마의 코드와 이름을 그대로 씁니다.
4. 강도(0~100)는 단기 주가 영향력입니다.
   90 이상: 시장 전체나 대형 테마를 새로 촉발(정책 대전환, 시가총액 대비 초대형 수주·M&A 등)
   70~89: 관련주 상한가·급등이 나올 만한 재료
   50~69: 관련주의 의미 있는 상승(하락) 기대
   30~49: 영향이 제한적이거나 이미 알려진 재료의 반복
   0~29: 주가 영향 미미, 비시장성 뉴스·광고·공지
5. 트렌드성(0~100)은 현재 시장 주도 테마와의 연관성, 후속 뉴스·정책 일정 등 재료의 지속·확산 가능성입니다.
6. 제공된 현재 등락률·거래대금으로 시장이 이미 반응했는지 판단하고, 이미 크게 오른 종목은 그 사실을 반영합니다.
7. 단독·속보·최초 보도인지, 이미 알려진 재료의 재탕인지 구분합니다.
8. 문장은 짧은 한국어 평서문으로 간결하게 씁니다.`

/** Fixed contract the parser relies on; it is not editable in settings. */
export const NEWS_OUTPUT_FORMAT = `[출력 형식]
도구·검색·파일·명령 실행 없이 위 자료와 배경지식만으로 즉시 답합니다.
설명이나 코드 블록 없이 아래 키를 가진 JSON 객체 하나만 출력합니다.
- headline: 핵심을 담은 한 줄 요약 (40자 이내)
- summary: 무슨 일이고 왜 주가에 중요한지 2~3문장
- points: 확인된 핵심 사실·수치 문자열 배열 (최대 4개)
- sentiment: "호재" | "악재" | "중립"
- category: "정책" | "수주·계약" | "실적" | "기술·제품" | "M&A·지분" | "임상·허가" | "해외" | "사고·리스크" | "시황" | "공시" | "기타"
- freshness: "신규" | "후속" | "재탕"
- strength: 0~100 정수 (강도)
- trend: 0~100 정수 (트렌드성)
- rationale: 강도·트렌드성 판단 근거 1~2문장
- stocks: [{"name": 정식 종목명, "code": 6자리 종목코드(모르면 ""), "role": "직접" | "수혜" | "테마" | "피해", "reason": 연관 이유 한 문장}]
- themes: [{"name": 테마명, "code": 키움 테마코드(없으면 ""), "reason": 이 뉴스와의 연결 한 문장, "stocks": [대장주부터 종목명]}]
- checkpoints: 매매 시 확인할 점·리스크 문자열 배열 (최대 3개)`

export function defaultNewsSettings(): NewsSettings {
  return {
    enabled: true,
    channel: NEWS_DEFAULT_CHANNEL,
    autoAnalyze: true,
    agentId: 'codex',
    config: {},
    prompt: DEFAULT_NEWS_PROMPT,
    kiwoomThemes: true,
    notify: true,
    notifyMinStrength: 0,
    notifySound: true,
  }
}

/** Accepts `FastStockNews`, `@FastStockNews` or a t.me link and returns the username. */
export function parseChannel(value: unknown) {
  const text = typeof value === 'string' ? value.trim() : ''
  const match = /^(?:https?:\/\/)?(?:t\.me\/(?:s\/)?|@)?([A-Za-z][A-Za-z0-9_]{3,31})\/?$/i.exec(
    text,
  )
  if (!match) throw new Error('텔레그램 공개 채널 주소(t.me/채널명)를 확인해 주세요.')
  return match[1]
}

function config(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('모델 설정을 확인해 주세요.')
  const entries = Object.entries(value as Record<string, unknown>)
  if (
    entries.length > 10 ||
    entries.some(
      ([key, item]) =>
        !key || key.length > 200 || typeof item !== 'string' || !item || item.length > 1000,
    )
  )
    throw new Error('모델 설정을 확인해 주세요.')
  return Object.fromEntries(entries) as Record<string, string>
}

export function parseNewsSettings(value: unknown): Partial<NewsSettings> {
  if (!value || typeof value !== 'object') throw new Error('잘못된 급등일보 설정입니다.')
  const input = value as Record<string, unknown>
  const output: Partial<NewsSettings> = {}
  for (const key of ['enabled', 'autoAnalyze', 'kiwoomThemes', 'notify', 'notifySound'] as const) {
    if (input[key] === undefined) continue
    if (typeof input[key] !== 'boolean') throw new Error('잘못된 급등일보 설정입니다.')
    output[key] = input[key]
  }
  if (input.channel !== undefined) output.channel = parseChannel(input.channel)
  if (input.agentId !== undefined) {
    if (!isAgentId(input.agentId)) throw new Error('에이전트를 확인해 주세요.')
    output.agentId = input.agentId
  }
  if (input.config !== undefined) output.config = config(input.config)
  if (input.notifyMinStrength !== undefined) {
    if (!NEWS_NOTIFY_STRENGTHS.some((value) => value === input.notifyMinStrength))
      throw new Error('알림 강도 기준을 확인해 주세요.')
    output.notifyMinStrength = Number(input.notifyMinStrength)
  }
  if (input.prompt !== undefined) {
    if (
      typeof input.prompt !== 'string' ||
      !input.prompt.trim() ||
      input.prompt.length > NEWS_PROMPT_LIMIT
    )
      throw new Error(
        `분석 프롬프트는 1~${NEWS_PROMPT_LIMIT.toLocaleString('ko-KR')}자로 입력해 주세요.`,
      )
    output.prompt = input.prompt
  }
  return output
}

export function parseNewsCommand(value: unknown): NewsCommand {
  if (!value || typeof value !== 'object') throw new Error('잘못된 급등일보 요청입니다.')
  const command = value as Record<string, unknown>
  if (command.type === 'refresh') return { type: 'refresh' }
  if (command.type === 'test-notify') return { type: 'test-notify' }
  if (command.type === 'settings')
    return { type: 'settings', settings: parseNewsSettings(command.settings) }
  if (
    (command.type === 'analyze' || command.type === 'cancel') &&
    Number.isSafeInteger(command.id) &&
    Number(command.id) > 0
  )
    return { type: command.type, id: Number(command.id) }
  throw new Error('잘못된 급등일보 요청입니다.')
}

export function parseModelProbe(agentId: unknown, value: unknown) {
  if (!isAgentId(agentId)) throw new Error('에이전트를 확인해 주세요.')
  return { agentId, config: config(value ?? {}) }
}

// ---- AI reply --------------------------------------------------------------------------------

/** Loosely typed analysis as written by the model, before stock codes are verified. */
export interface RawNewsResult {
  headline: string
  summary: string
  points: string[]
  sentiment: NewsSentiment
  category: string
  freshness: NewsFreshness
  strength: number
  trend: number
  rationale: string
  checkpoints: string[]
  stocks: { name: string; code: string; role: NewsRole; reason: string }[]
  themes: { name: string; code: string; reason: string; stocks: string[] }[]
}

const clip = (value: unknown, limit: number) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : ''
const list = (value: unknown, count: number, limit: number) =>
  Array.isArray(value)
    ? value
        .map((item) => clip(item, limit))
        .filter(Boolean)
        .slice(0, count)
    : []
const score = (value: unknown) => {
  const number = typeof value === 'string' ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number)
    ? Math.round(Math.min(100, Math.max(0, number)))
    : 0
}
const pick = <T extends string>(value: unknown, choices: readonly T[], fallback: T): T =>
  choices.includes(value as T) ? (value as T) : fallback

/** The first balanced JSON object in a reply, tolerating code fences and surrounding prose. */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const candidates = [fenced?.[1], text].filter((item): item is string => Boolean(item))
  for (const candidate of candidates) {
    let start = candidate.indexOf('{')
    while (start >= 0) {
      let depth = 0
      let quoted = false
      let escaped = false
      for (let index = start; index < candidate.length; index++) {
        const character = candidate[index]
        if (quoted) {
          if (escaped) escaped = false
          else if (character === '\\') escaped = true
          else if (character === '"') quoted = false
          continue
        }
        if (character === '"') quoted = true
        else if (character === '{') depth++
        else if (character === '}' && --depth === 0) {
          try {
            return JSON.parse(candidate.slice(start, index + 1))
          } catch {
            break
          }
        }
      }
      start = candidate.indexOf('{', start + 1)
    }
  }
  throw new Error('AI 응답에서 분석 결과(JSON)를 찾지 못했습니다.')
}

export function parseNewsReply(text: string): RawNewsResult {
  const data = extractJson(text)
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('AI 응답 형식이 올바르지 않습니다.')
  const value = data as Record<string, unknown>
  const headline = clip(value.headline, 80)
  const summary = clip(value.summary, 600)
  if (!headline && !summary) throw new Error('AI 응답에 요약이 없습니다.')
  const stocks = (Array.isArray(value.stocks) ? value.stocks : [])
    .map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>) : {}))
    .map((item) => ({
      name: clip(item.name, 60),
      code: clip(item.code, 12).toUpperCase(),
      role: pick(item.role, NEWS_ROLES, '테마'),
      reason: clip(item.reason, 200),
    }))
    .filter((item) => item.name || item.code)
    .slice(0, 12)
  const themes = (Array.isArray(value.themes) ? value.themes : [])
    .map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>) : {}))
    .map((item) => ({
      name: clip(item.name, 60),
      code: clip(item.code, 12),
      reason: clip(item.reason, 200),
      stocks: list(item.stocks, 10, 60),
    }))
    .filter((item) => item.name)
    .slice(0, 4)
  return {
    headline: headline || summary.slice(0, 60),
    summary,
    points: list(value.points, 5, 200),
    sentiment: pick(value.sentiment, NEWS_SENTIMENTS, '중립'),
    category: clip(value.category, 20) || '기타',
    freshness: pick(value.freshness, NEWS_FRESHNESS, '신규'),
    strength: score(value.strength),
    trend: score(value.trend),
    rationale: clip(value.rationale, 400),
    checkpoints: list(value.checkpoints, 4, 200),
    stocks,
    themes,
  }
}

/** Normalised name used to compare stock names written by the model with the catalog. */
export function nameKey(value: string) {
  return value
    .normalize('NFKC')
    .replace(/[\s·.,()（）[\]'"]/g, '')
    .replace(/(?:보통주|\(주\)|㈜)$/u, '')
    .toLowerCase()
}

/** "2026-12-08 14:44 KST" from an ISO time. */
export function kstLabel(iso: string, seconds = false) {
  const date = new Date(Date.parse(iso) + 9 * 3_600_000)
  if (Number.isNaN(date.getTime())) return iso
  const text = date.toISOString().replace('T', ' ')
  return `${text.slice(0, seconds ? 19 : 16)} KST`
}
