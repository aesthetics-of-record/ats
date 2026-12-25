import { Dialog } from '@base-ui/react/dialog'
import {
  ArrowDownToLine,
  ArrowUpToLine,
  CircleCheck,
  CircleX,
  LoaderCircle,
  Sparkles,
  X,
} from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import type { MinutePeak, WatchDailyStats, WatchMinuteStatus } from '../../../shared/market-context'
import {
  enabledSignalCount,
  type ReadyAnalysis,
  type ReadyCheck,
  type ReadyRules,
  type ReadySignal,
  SIGNAL_LABELS,
} from '../../../shared/ready'
import { checkReadyBuy } from '../../../shared/ready-buy'
import type { StockQuote } from '../../../shared/stock-cache'
import {
  koreaDay,
  NOTE_LIMIT,
  STOCK_COMMENT_LIMIT,
  type UserNote,
  WATCH_TIER_LABELS,
  type WatchStock,
  type WatchTier,
} from '../../../shared/watchlist'
import { brokerNumber, receivedTime, trendClass } from '../lib/market-format'
import { peakRange, shortWon } from '../lib/watch-sort'
import { NoteEditor } from './note-editor'
import { BuyStatus } from './ready-buy'
import { barClock, checkLines, clockOf, StanceChip } from './ready-marks'
import { Button } from './ui/button'
import { priceVsHigh, recordPercent, WatchTurnover } from './watch-metrics'

/** Centered dialog used for a stock's details and the market note. */
export function PanelDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children: ReactNode
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px] dark:bg-black/55" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-48px)] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border bg-background shadow-xl outline-none">
          <header className="flex items-start gap-3 border-b px-5 pt-5 pb-4">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
              {description && (
                <Dialog.Description className="mt-1 text-xs text-muted-foreground">
                  {description}
                </Dialog.Description>
              )}
            </div>
            <Dialog.Close
              render={
                <Button variant="ghost" size="icon-sm" aria-label="닫기" className="-mt-1 -mr-1" />
              }
            >
              <X className="size-4" />
            </Dialog.Close>
          </header>
          <div className="min-h-0 overflow-y-auto px-5 py-4">{children}</div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function compact(value: number) {
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)}억`
  if (value >= 1e4) return `${Math.round(value / 1e4).toLocaleString('ko-KR')}만`
  return value.toLocaleString('ko-KR')
}
function shortDate(value: string) {
  return `${value.slice(2, 4)}.${value.slice(4, 6)}.${value.slice(6, 8)}`
}

/** Details of one watchlist stock: today's numbers, daily records, comment and actions. */
export function WatchStockDialog({
  stock,
  quote,
  stats,
  minutes,
  peak,
  check,
  rules,
  analysis,
  signals,
  moving,
  open,
  onOpenChange,
  onComment,
  onSelect,
  onRemove,
  onMove,
  onBuyLimits,
  onRationale,
  onSignals,
  onAnalyze,
  onCancelAnalysis,
}: {
  stock: WatchStock
  quote?: StockQuote
  stats?: WatchDailyStats
  minutes?: WatchMinuteStatus
  peak?: MinutePeak
  /** How the stock stands against the ready-list registration rules. */
  check?: ReadyCheck
  rules?: ReadyRules
  analysis?: ReadyAnalysis
  /** Today's anomalies of this stock, newest first. */
  signals?: ReadySignal[]
  moving?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onComment: (text: string) => Promise<boolean>
  onSelect: () => void
  onRemove: () => void
  onMove: (tier: WatchTier) => void
  onBuyLimits: () => void
  onRationale: () => void
  onSignals: () => void
  onAnalyze: () => void
  onCancelAnalysis: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  useEffect(() => {
    if (!open) setConfirming(false)
  }, [open])
  const buy = checkReadyBuy(stock, quote, stats, peak, Date.now())
  const ready = stock.tier === 'ready'
  const signalCount = enabledSignalCount(stock.signalConditions)
  const lines = check && check.state !== 'off' ? checkLines(check, rules) : []
  const item = (label: string, value: ReactNode, note?: ReactNode) => (
    <div className="min-w-0 rounded-lg bg-muted/45 px-3 py-2">
      <dt className="text-[10px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 truncate text-[13px] font-medium tabular-nums">{value}</dd>
      {note !== undefined && (
        <dd className="truncate text-[10px] text-muted-foreground tabular-nums">{note || ' '}</dd>
      )}
    </div>
  )
  return (
    <PanelDialog
      open={open}
      onOpenChange={onOpenChange}
      title={
        <>
          {stock.name}
          <span className="ml-2 text-xs font-normal text-muted-foreground tabular-nums">
            {stock.symbol}
          </span>
          <span
            className={`ml-2 inline-flex h-5 items-center rounded-md px-1.5 align-middle text-[11px] font-medium ${
              ready ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
            }`}
          >
            {WATCH_TIER_LABELS[stock.tier]}
          </span>
        </>
      }
      description={
        ready && stock.readyAt
          ? `${monthDay(stock.readyAt)} 준비된 종목 등록 · ${monthDay(stock.addedAt)} 관심종목에 추가`
          : `${monthDay(stock.addedAt)} 관심종목에 추가`
      }
    >
      <section aria-label="오늘 요약">
        <dl className="grid grid-cols-3 gap-1.5">
          {item(
            '현재가',
            quote?.price == null ? '—' : `${brokerNumber(quote.price)}원`,
            <span className={trendClass(quote?.ratio)}>
              {quote?.ratio == null
                ? ''
                : `${quote.ratio > 0 ? '+' : ''}${quote.ratio.toFixed(2)}%`}
            </span>,
          )}
          {item(
            '거래대금',
            <WatchTurnover value={quote?.tradeValue} volumePercent={buy.yearPercent} />,
            quote?.volume == null ? '' : `거래량 ${compact(quote.volume)}주`,
          )}
          {item(
            '3분 최고 거래대금',
            peak ? shortWon(peak.value) : '—',
            peak ? `${peakRange(peak.time, peak.size)} · 추정` : '분봉 수집 대기',
          )}
        </dl>
      </section>
      {ready && (
        <button
          type="button"
          className="mt-3 flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs hover:bg-muted/50"
          onClick={onRationale}
        >
          <span className="shrink-0 font-medium">오늘의 명분</span>
          <strong>{stock.rationale?.verdict ?? '미작성'}</strong>
          <span className="truncate text-muted-foreground">
            {stock.rationale?.text ?? 'O로 저장해야 매수 가능'}
          </span>
          <span className="ml-auto shrink-0 text-muted-foreground">작성·기록 ›</span>
        </button>
      )}
      {ready && (
        <button
          type="button"
          onClick={onBuyLimits}
          className="mt-3 flex w-full flex-wrap items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs hover:bg-muted/50"
        >
          <span className="font-medium">당일 매수 조건</span>
          <BuyStatus check={buy} />
          {stock.buyLimits && stock.buyLimits.enabled !== false && (
            <span className="text-muted-foreground">
              3년 최고 거래량 대비 {stock.buyLimits.yearPercent}% · 3분봉 최고{' '}
              {stock.buyLimits.peakEok}억 원 이상
            </span>
          )}
          <span className="ml-auto text-muted-foreground">설정 ›</span>
        </button>
      )}
      {ready && (
        <button
          type="button"
          onClick={onSignals}
          className="mt-1.5 flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs hover:bg-muted/50"
        >
          특이점 감지
          {stock.signalConditions ? (
            <span className="text-muted-foreground">
              {signalCount ? `${signalCount}개 켜짐` : '꺼짐'}
            </span>
          ) : (
            <span className="text-amber-700 dark:text-amber-300">설정 필요</span>
          )}
          <span className="ml-auto text-muted-foreground">설정 ›</span>
        </button>
      )}
      {ready && (
        <AnalysisSection analysis={analysis} onAnalyze={onAnalyze} onCancel={onCancelAnalysis} />
      )}
      {ready && signals && signals.length > 0 && (
        <section aria-label="오늘 특이점" className="mt-4">
          <h3 className="mb-1.5 text-xs font-medium">오늘 특이점</h3>
          <ul className="divide-y divide-border/60 rounded-lg bg-muted/45 px-3 text-[11px]">
            {signals.slice(0, 6).map((signal) => (
              <li key={signal.id} className="flex items-baseline gap-2 py-1.5">
                <span className="w-9 shrink-0 text-muted-foreground tabular-nums">
                  {barClock(signal.time)}
                </span>
                <span className="shrink-0 font-medium">{SIGNAL_LABELS[signal.kind]}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{signal.text}</span>
                <span className="shrink-0 tabular-nums">{brokerNumber(signal.price)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {lines.length > 0 && check && (
        <section aria-label="등록 조건" className="mt-4">
          <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-medium">
            준비된 종목 등록 조건
            <span
              className={
                check.passed
                  ? 'font-normal text-emerald-600 dark:text-emerald-400'
                  : 'font-normal text-muted-foreground'
              }
            >
              {check.state === 'pending'
                ? '일봉 준비 중'
                : check.passed
                  ? '충족'
                  : rules?.match === 'any'
                    ? '미충족 · 하나 이상 필요'
                    : '미충족'}
            </span>
          </h3>
          <ul className="space-y-1 rounded-lg bg-muted/45 px-3 py-2 text-[11px] leading-5">
            {lines.map((line) => (
              <li key={line.id} className="flex items-start gap-1.5">
                {line.passed ? (
                  <CircleCheck className="mt-[3px] size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <CircleX className="mt-[3px] size-3.5 shrink-0 text-muted-foreground/70" />
                )}
                <span className="min-w-0 flex-1">
                  {line.label}
                  <span className="ml-1.5 text-muted-foreground">{line.text}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label="일봉 기록" className="mt-4">
        <h3 className="mb-1.5 text-xs font-medium">일봉 기록</h3>
        <StockRecords
          stats={stats}
          minutes={minutes}
          price={quote?.price ?? null}
          volumePercent={buy.yearPercent}
        />
      </section>
      <section aria-label="코멘트" className="mt-4">
        <h3 className="mb-1.5 text-xs font-medium">코멘트</h3>
        <NoteEditor
          id={`watch-comment-${stock.symbol}`}
          label={`${stock.name} 코멘트`}
          value={stock.comment}
          updatedAt={stock.commentUpdatedAt}
          limit={STOCK_COMMENT_LIMIT}
          placeholder="이 종목을 보는 이유, 매수·매도 조건, 체크할 가격대 등"
          onSave={onComment}
        />
      </section>
      <footer className="mt-5 flex items-center justify-between gap-2 border-t pt-4">
        <span className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              onSelect()
              onOpenChange(false)
            }}
          >
            차트·호가 보기
          </Button>
          <Button
            size="sm"
            variant={ready ? 'outline' : 'default'}
            disabled={moving}
            onClick={() => onMove(ready ? 'watch' : 'ready')}
          >
            {moving ? (
              <LoaderCircle className="animate-spin" />
            ) : ready ? (
              <ArrowDownToLine />
            ) : (
              <ArrowUpToLine />
            )}
            {ready ? '관찰종목으로 내리기' : '준비된 종목으로 올리기'}
          </Button>
        </span>
        {confirming ? (
          <span className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">관심종목에서 삭제할까요?</span>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              취소
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => {
                onRemove()
                onOpenChange(false)
              }}
            >
              삭제
            </Button>
          </span>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
            관심종목에서 삭제
          </Button>
        )}
      </footer>
    </PanelDialog>
  )
}

const monthDay = (iso: string) => {
  const day = koreaDay(Date.parse(iso))
  return `${day.slice(4, 6)}.${day.slice(6, 8)}`
}

const TRIGGERS: Record<ReadyAnalysis['trigger'], string> = {
  schedule: '주기 분석',
  manual: '직접 실행',
  signal: '특이점 발생',
}

/** The latest AI analysis of a ready stock, with a button to run one now. */
function AnalysisSection({
  analysis,
  onAnalyze,
  onCancel,
}: {
  analysis?: ReadyAnalysis
  onAnalyze: () => void
  onCancel: () => void
}) {
  const result = analysis?.result
  const working = analysis?.status === 'queued' || analysis?.status === 'running'
  const plan = result
    ? (
        [
          ['진입', result.plan.entry],
          ['손절', result.plan.stop],
          ['목표', result.plan.target],
        ] as const
      ).filter(([, text]) => text)
    : []
  return (
    <section aria-label="AI 분석" className="mt-4">
      <div className="mb-1.5 flex items-center gap-2">
        <h3 className="flex items-center gap-1 text-xs font-medium">
          <Sparkles className="size-3.5" />
          AI 분석
        </h3>
        <StanceChip analysis={analysis} />
        <span className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground">
          {working
            ? analysis?.status === 'queued'
              ? '분석 대기 중…'
              : '분석 중…'
            : analysis?.finishedAt
              ? `${clockOf(analysis.finishedAt)} · ${TRIGGERS[analysis.trigger]}${analysis.model ? ` · ${analysis.model}` : ''}${
                  analysis.price ? ` · 당시 ${brokerNumber(analysis.price)}원` : ''
                }`
              : ''}
        </span>
        {working ? (
          <Button size="xs" variant="ghost" onClick={onCancel}>
            <LoaderCircle className="animate-spin" />
            취소
          </Button>
        ) : (
          <Button size="xs" variant="outline" onClick={onAnalyze}>
            {result ? '다시 분석' : '지금 분석'}
          </Button>
        )}
      </div>
      {analysis?.status === 'error' && (
        <p
          role="alert"
          className="mb-1.5 rounded-lg bg-destructive/5 px-3 py-2 text-[11px] leading-5 text-destructive"
        >
          분석 실패: {analysis.error}
        </p>
      )}
      {result ? (
        <div className="space-y-2 rounded-lg bg-muted/45 px-3 py-2.5 text-xs leading-5">
          <p className="font-medium">{result.headline}</p>
          {result.summary && <p className="text-muted-foreground">{result.summary}</p>}
          {result.points.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-muted-foreground">
              {result.points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          )}
          {plan.length > 0 && (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 border-t border-border/60 pt-2 text-[11px]">
              {plan.map(([label, text]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd>{text}</dd>
                </div>
              ))}
            </dl>
          )}
          {result.risks.length > 0 && (
            <p className="border-t border-border/60 pt-2 text-[11px] text-amber-700 dark:text-amber-300">
              유의: {result.risks.join(' · ')}
            </p>
          )}
        </div>
      ) : (
        !working &&
        analysis?.status !== 'error' && (
          <p className="rounded-lg bg-muted/45 px-3 py-2.5 text-[11px] leading-5 text-muted-foreground">
            아직 분석이 없습니다. 지금 분석을 누르거나, 설정 › 준비된 종목 › AI 분석에서 주기 분석을
            켜 주세요.
          </p>
        )
      )}
    </section>
  )
}

/** The market note, written in its own dialog so the list stays compact. */
export function MarketNoteDialog({
  note,
  open,
  onOpenChange,
  onSave,
}: {
  note: UserNote
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (text: string) => Promise<boolean>
}) {
  return (
    <PanelDialog
      open={open}
      onOpenChange={onOpenChange}
      title="시장 메모"
      description="현재 시장에 대한 내 생각. 입력을 멈추거나 다른 곳을 누르면 자동 저장되고, AI 컨텍스트에 함께 전달됩니다."
    >
      <NoteEditor
        id="market-note"
        label="시장 메모"
        value={note.text}
        updatedAt={note.updatedAt}
        limit={NOTE_LIMIT}
        textareaClassName="min-h-56"
        placeholder="예) 지수는 박스권, 반도체 수급 이탈 중. 오늘은 2차전지 테마 위주로만 본다."
        onSave={onSave}
      />
    </PanelDialog>
  )
}

/** Integrated daily records and 1-minute collection status for one watch stock. */
function StockRecords({
  stats,
  minutes,
  price,
  volumePercent,
}: {
  stats?: WatchDailyStats
  minutes?: WatchMinuteStatus
  price: number | null
  volumePercent?: number
}) {
  const ath = stats?.allTimeHigh
  const volume = stats?.maxVolume3y
  const gain = stats?.maxGain3y
  const ready = stats?.state === 'ready'
  const cell = 'min-w-0 rounded-lg bg-muted/45 px-3 py-2'
  return (
    <div className="space-y-1.5">
      <dl className="grid grid-cols-3 gap-1.5 text-[11px] tabular-nums">
        <div className={cell}>
          <dt className="text-[10px] text-muted-foreground">역사적 최고가</dt>
          <dd className="mt-0.5 truncate font-medium">
            {ready && ath ? `${ath.price.toLocaleString('ko-KR')}` : '—'}
            {ready && ath && price ? (
              <span className="ml-1 font-normal text-muted-foreground">
                {recordPercent(priceVsHigh(stats, price))}
              </span>
            ) : null}
          </dd>
          <dd className="truncate text-[10px] text-muted-foreground">
            {ready && ath ? shortDate(ath.date) : ''}
          </dd>
        </div>
        <div className={cell}>
          <dt className="text-[10px] text-muted-foreground">3년 최고 거래량</dt>
          <dd className="mt-0.5 truncate font-medium">
            {ready && volume ? `${compact(volume.volume)}주` : '—'}
          </dd>
          <dd className="truncate text-[10px] text-muted-foreground">
            {ready && volume ? shortDate(volume.date) : ''}
            {ready && volume && volumePercent !== undefined
              ? ` · 오늘 ${recordPercent(volumePercent)}`
              : ''}
          </dd>
        </div>
        <div className={cell}>
          <dt className="text-[10px] text-muted-foreground">3년 최고 상승률</dt>
          <dd className="mt-0.5 truncate font-medium">
            {ready && gain ? `${gain.ratio > 0 ? '+' : ''}${gain.ratio.toFixed(2)}%` : '—'}
          </dd>
          <dd className="truncate text-[10px] text-muted-foreground">
            {ready && gain ? shortDate(gain.date) : ''}
          </dd>
        </div>
      </dl>
      <p className="text-[10px] leading-4 text-muted-foreground">
        {!stats
          ? '일봉 기록 계산 대기'
          : stats.state === 'pending'
            ? '일봉 준비 중 · 준비되면 자동 계산'
            : stats.state === 'empty'
              ? '일봉 없음'
              : stats.state === 'error'
                ? `일봉 기록 오류: ${stats.error}`
                : `통합 일봉 기준${stats.includesToday ? ' · 오늘 포함' : ''} · ${receivedTime(stats.computedAt).slice(-8, -3)} 계산`}
        {' · '}
        {minutes?.error
          ? `1분봉 오류: ${minutes.error}`
          : minutes?.bars
            ? `1분봉 ${minutes.bars}개 · ${minutes.lastTime?.slice(8, 10)}:${minutes.lastTime?.slice(10, 12)}까지${minutes.nxt === 'yes' ? ' · KRX+NXT' : minutes.nxt === 'no' ? ' · KRX' : ''}`
            : '1분봉 수집 대기'}
      </p>
    </div>
  )
}
