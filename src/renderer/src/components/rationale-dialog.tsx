import { useEffect, useState } from 'react'
import {
  currentRationale,
  MAX_RATIONALE,
  MIN_RATIONALE,
  type RationaleRecord,
  rationaleLength,
} from '../../../shared/rationale'
import type { WatchCommand, WatchStock } from '../../../shared/watchlist'
import { useTradingSettings } from '../lib/use-trading-settings'
import { cn } from '../lib/utils'
import { RationaleRule } from './rationale-rule'
import { Button } from './ui/button'
import { Textarea } from './ui/textarea'
import { PanelDialog } from './watch-stock-dialog'

const dateLabel = (day: string) => `${day.slice(0, 4)}.${day.slice(4, 6)}.${day.slice(6)}`
const clock = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

export function RationaleDialog({
  stock,
  day,
  run,
  onClose,
}: {
  stock: WatchStock
  day: string
  run: (command: WatchCommand) => Promise<string | undefined>
  onClose: () => void
}) {
  const trading = useTradingSettings()
  const saved = currentRationale(stock.rationale, Date.now())
  const [text, setText] = useState(saved?.text ?? '')
  const [verdict, setVerdict] = useState(saved?.verdict)
  const [history, setHistory] = useState<RationaleRecord[]>()
  const [historyError, setHistoryError] = useState(false)
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const count = rationaleLength(text)
  const unchanged = saved?.text === text.trim() && verdict === saved?.verdict
  useEffect(() => {
    let active = true
    window.desktop
      .getRationaleHistory(stock.symbol)
      .then((rows) => {
        if (active) setHistory(rows)
      })
      .catch(() => {
        if (active) setHistoryError(true)
      })
    return () => {
      active = false
    }
  }, [stock.symbol])
  async function submit() {
    if (saving || !verdict || count < MIN_RATIONALE || unchanged) return
    setSaving(true)
    const failure = await run({ type: 'rationale', symbol: stock.symbol, day, text, verdict })
    if (failure) {
      setError(failure)
      setSaving(false)
    } else onClose()
  }
  return (
    <PanelDialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose()
      }}
      title={`${stock.name} · 오늘의 명분`}
      description={`${dateLabel(day)} · 매일 한국 시각 0시에 새로 작성합니다.`}
    >
      <div className="space-y-4">
        <RationaleRule className="rounded-md border" />
        <div>
          <div className="mb-2 flex items-center justify-between">
            <label htmlFor="ready-rationale" className="text-sm font-medium">
              신선한 재료
            </label>
            <span className="text-xs text-muted-foreground tabular-nums">
              공백 제외 {count}자 · 최소 {MIN_RATIONALE}자
            </span>
          </div>
          <Textarea
            id="ready-rationale"
            className="min-h-24 max-h-52 resize-y text-sm leading-6"
            disabled={saving}
            maxLength={MAX_RATIONALE}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="오늘 새로 나온 소식과 이 종목에 미칠 영향을 적어 주세요."
          />
        </div>
        <fieldset disabled={saving} className="grid grid-cols-2 gap-2">
          <legend className="sr-only">오늘의 명분 판단</legend>
          {(['O', 'X'] as const).map((choice) => (
            <Button
              key={choice}
              type="button"
              variant="outline"
              className={cn(
                'h-9',
                verdict === choice &&
                  (choice === 'O'
                    ? 'border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                    : 'border-red-500 bg-red-500/10 text-red-600 dark:text-red-400'),
              )}
              aria-pressed={verdict === choice}
              onClick={() => setVerdict(choice)}
            >
              {choice === 'O' ? 'O · 명분 있음' : 'X · 명분 없음'}
            </Button>
          ))}
        </fieldset>
        <div className="space-y-1 text-xs leading-5 break-keep text-muted-foreground">
          <p>O로 저장해야 매수할 수 있습니다. 다른 매수 조건과 감시 알림은 그대로 유지됩니다.</p>
          {trading.state?.forceSell.enabled && (
            <p className="text-amber-700 dark:text-amber-400">
              강제 매도 켜짐 · X 또는 미작성 상태에서 앱 밖에서 새로 주문한 현금 매수 체결분은 자동
              매도 대상입니다.
            </p>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </div>
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">
            현재 적용 · {saved?.verdict ?? '미작성'}
          </span>
          <Button
            type="button"
            disabled={saving || !verdict || count < MIN_RATIONALE || unchanged}
            onClick={() => void submit()}
          >
            명분 저장
          </Button>
        </div>
        <details className="border-t pt-3 text-xs">
          <summary className="cursor-pointer font-medium">
            명분 기록 {history?.length ?? ''}
          </summary>
          {historyError ? (
            <p role="alert">기록을 불러오지 못했습니다.</p>
          ) : !history?.length ? (
            <p className="pt-3 text-muted-foreground">
              {history ? '저장된 기록이 없습니다.' : '불러오는 중…'}
            </p>
          ) : (
            <ol className="mt-2 divide-y">
              {history.map((record) => (
                <li key={record.id} className="space-y-1 py-2">
                  <div className="flex items-center gap-2 text-muted-foreground tabular-nums">
                    <strong
                      className={record.verdict === 'O' ? 'text-emerald-600' : 'text-red-500'}
                    >
                      {record.verdict}
                    </strong>
                    {dateLabel(record.day)} {clock.format(new Date(record.savedAt))}
                  </div>
                  <p className="leading-5 whitespace-pre-wrap break-all">{record.text}</p>
                </li>
              ))}
            </ol>
          )}
        </details>
      </div>
    </PanelDialog>
  )
}
