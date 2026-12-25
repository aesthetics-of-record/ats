import { isDailyDate, kstDate } from './daily-bars.ts'

export const MIN_RATIONALE = 15
export const MAX_RATIONALE = 5000
export interface Rationale {
  day: string
  text: string
  verdict: 'O' | 'X'
  savedAt: string
}
export type RationaleRecord = Rationale & { id: number }
export type RationaleInput = Omit<Rationale, 'savedAt'>
const segmenter = new Intl.Segmenter('ko', { granularity: 'grapheme' })
export function rationaleLength(text: string) {
  let count = 0
  for (const { segment } of segmenter.segment(text)) {
    if (/[^\s\p{C}\p{M}]/u.test(segment)) count++
  }
  return count
}
export function parseRationale({
  day,
  text,
  verdict,
}: {
  day?: unknown
  text?: unknown
  verdict?: unknown
}): RationaleInput {
  if (!isDailyDate(day)) throw new Error('명분 작성 날짜를 확인해 주세요.')
  if (
    typeof text !== 'string' ||
    text.length > MAX_RATIONALE ||
    rationaleLength(text) < MIN_RATIONALE
  )
    throw new Error('명분을 공백 제외 15자 이상 입력해 주세요.')
  if (verdict !== 'O' && verdict !== 'X') throw new Error('명분이 있는지 O 또는 X를 선택해 주세요.')
  return { day, text: text.trim(), verdict }
}
export function currentRationale(value: Rationale | undefined, now: number) {
  if (!value || value.day !== kstDate(now)) return
  const saved = Date.parse(value.savedAt)
  if (!Number.isFinite(saved) || saved > now || kstDate(saved) !== value.day) return
  try {
    return { ...parseRationale(value), savedAt: value.savedAt }
  } catch {
    return undefined
  }
}
