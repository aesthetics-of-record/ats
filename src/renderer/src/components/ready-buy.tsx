import { Dialog } from '@base-ui/react/dialog'
import {
  Check,
  CircleCheck,
  Clock3,
  LoaderCircle,
  Pencil,
  Power,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react'
import { type Ref, useRef, useState } from 'react'
import type { WatchMarketState } from '../../../shared/market-context'
import type { ReadySignalConditions } from '../../../shared/ready'
import {
  BUY_STATUS_LABELS,
  checkReadyBuy,
  type ReadyBuyCheck,
  type ReadyBuyLimits,
  validReadyBuyLimit,
} from '../../../shared/ready-buy'
import type { StockQuote } from '../../../shared/stock-cache'
import type { WatchStock } from '../../../shared/watchlist'
import { useWatchMarket } from '../lib/use-market-context'
import { useQuotes } from '../lib/use-quotes'
import { useTradingSettings } from '../lib/use-trading-settings'
import { cn } from '../lib/utils'
import { barClock } from './ready-marks'
import { SignalDialog } from './ready-signal-dialog'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Switch } from './ui/switch'

type Stock = Pick<WatchStock, 'name' | 'symbol' | 'buyLimits'>
const fields = ['yearPercent', 'peakEok'] as const
type Field = (typeof fields)[number]
type Draft = Record<Field, string> & { enabled: boolean }
const labels = { yearPercent: '3년 최고 거래량 대비', peakEok: '3분봉 최고' }
const units = { yearPercent: '%', peakEok: '억 원' }
const toDraft = (limits?: ReadyBuyLimits): Draft => ({
  enabled: limits?.enabled !== false,
  yearPercent: String(limits?.yearPercent ?? ''),
  peakEok: String(limits?.peakEok ?? ''),
})

function validField(raw: string) {
  return /^\d+(?:\.\d{1,2})?$/.test(raw.trim()) && validReadyBuyLimit(Number(raw))
}
function readDraft(draft: Draft): ReadyBuyLimits | undefined {
  if (!fields.every((key) => validField(draft[key])))
    return draft.enabled ? undefined : { enabled: false }
  const pair = { yearPercent: Number(draft.yearPercent), peakEok: Number(draft.peakEok) }
  return draft.enabled ? pair : { ...pair, enabled: false }
}
function hasChange(draft: Draft, saved?: ReadyBuyLimits) {
  const next = readDraft(draft)
  if (!next) return !!saved || !!draft.yearPercent || !!draft.peakEok
  return (
    draft.enabled !== (saved?.enabled !== false) || fields.some((key) => next[key] !== saved?.[key])
  )
}

function LimitSwitch({
  stock,
  draft,
  saving,
  onChange,
}: {
  stock: Stock
  draft: Draft
  saving: boolean
  onChange: (next: Draft) => void
}) {
  return (
    <Switch
      aria-label={`${stock.name} 당일 매수 조건 사용`}
      checked={draft.enabled}
      disabled={saving}
      onCheckedChange={(enabled) => {
        // Never replace a saved pair with a partial edit when switching off.
        const values = !enabled && !readDraft(draft) ? toDraft(stock.buyLimits) : draft
        onChange({ ...values, enabled })
      }}
    />
  )
}

// Rounding up could show a threshold as reached before it actually is.
const decimal = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2, roundingMode: 'trunc' })
const display = (n: number) => (n > 0 && n < 0.01 ? '<0.01' : decimal.format(n))
const hints = (check: ReadyBuyCheck) => ({
  yearPercent: check.maxVolume3y
    ? `3년 최고 ${display(check.maxVolume3y.volume)}주${check.currentVolume !== undefined ? ` · 오늘 ${display(check.currentVolume)}주` : ''}`
    : '오늘을 제외한 직전 3년 일봉 거래량 기준',
  peakEok: check.peakTime
    ? `오늘 ${barClock(check.peakTime)}부터 3분간 · 추정`
    : '오늘 3분봉 중 가장 큰 거래대금',
})

export function BuyStatus({ check }: { check: ReadyBuyCheck }) {
  const { status } = check
  const Icon =
    status === 'disabled'
      ? Power
      : status === 'passed'
        ? CircleCheck
        : status === 'unset'
          ? Pencil
          : Clock3
  return (
    <span
      title={check.reason}
      className={cn(
        'inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[11px] font-medium',
        status === 'passed'
          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
          : status === 'unset'
            ? 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
            : 'bg-muted text-muted-foreground',
      )}
    >
      <Icon className="size-3" />
      {BUY_STATUS_LABELS[status]}
    </span>
  )
}

function LimitField({
  stock,
  field,
  draft,
  check,
  onChange,
  disabled,
  inputRef,
  detailed = false,
}: {
  stock: Stock
  field: Field
  draft: Draft
  check: ReadyBuyCheck
  onChange: (draft: Draft) => void
  disabled: boolean
  inputRef?: Ref<HTMLInputElement>
  detailed?: boolean
}) {
  const current = check[field]
  const raw = draft[field]
  const valid = validField(raw)
  const reached = draft.enabled && current !== undefined && valid && current >= Number(raw)
  const unit = units[field]
  return (
    <div className="min-w-0">
      <div
        className={cn('mb-1.5 text-xs font-medium', !detailed && '@min-[520px]/settings:hidden')}
      >
        {detailed
          ? field === 'yearPercent'
            ? '3년 최고 거래량 대비'
            : '오늘 3분봉 최고 거래대금'
          : labels[field]}
      </div>
      <div className="relative">
        <Input
          ref={inputRef}
          aria-label={`${stock.name} ${labels[field]} 최소값(${unit})`}
          inputMode="decimal"
          autoComplete="off"
          className={cn(
            'h-8 w-full text-right text-[13px] tabular-nums md:text-[13px]',
            detailed
              ? field === 'yearPercent'
                ? 'pr-14'
                : 'pr-[68px]'
              : field === 'yearPercent'
                ? 'pr-7'
                : 'pr-11',
          )}
          value={raw}
          placeholder={draft.enabled ? '입력' : '—'}
          aria-invalid={!!raw && !valid}
          disabled={disabled || !draft.enabled}
          onChange={(event) => onChange({ ...draft, [field]: event.target.value })}
        />
        <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-[11px] text-muted-foreground">
          {unit}
          {detailed && ' 이상'}
        </span>
      </div>
      <div
        title={hints(check)[field]}
        className={cn(
          'mt-1.5 flex items-center gap-1 text-[11px] leading-4 tabular-nums',
          raw && !valid
            ? 'text-destructive'
            : reached
              ? 'text-emerald-700 dark:text-emerald-400'
              : 'text-muted-foreground',
        )}
      >
        {raw && !valid ? (
          '입력값 확인'
        ) : current === undefined ? (
          '자료 대기'
        ) : (
          <>
            {reached && <Check className="size-3" aria-label="충족" />}
            현재 {display(current)}
            {unit}
          </>
        )}
      </div>
    </div>
  )
}

const invalid = '두 값 모두 0.01~1,000,000 사이로 소수 둘째 자리까지 입력해 주세요.'

/** Shared by registration and quick edits from the ready list. Both fields commit together. */
export function BuyLimitsDialog({
  stock,
  registering,
  quote,
  market,
  onClose,
  onSave,
}: {
  stock: Stock
  registering: boolean
  quote?: StockQuote
  market?: WatchMarketState
  onClose: () => void
  onSave: (
    limits: ReadyBuyLimits,
    signalConditions?: ReadySignalConditions,
  ) => Promise<string | undefined>
}) {
  const [signalStep, setSignalStep] = useState(false)
  const [signalDraft, setSignalDraft] = useState<ReadySignalConditions>()
  const firstInput = useRef<HTMLInputElement>(null)
  const trading = useTradingSettings()
  const [draft, setDraft] = useState(() => toDraft(stock.buyLimits))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const limits = readDraft(draft)
  const check = checkReadyBuy(
    { ...stock, buyLimits: limits },
    quote,
    market?.stats[stock.symbol],
    market?.peaks[stock.symbol],
    Date.now(),
  )
  const changed = hasChange(draft, stock.buyLimits)
  const submit = async () => {
    if (!limits || !changed || saving) return
    if (registering) {
      setSignalStep(true)
      return
    }
    setSaving(true)
    const failure = await onSave(limits)
    if (!failure) onClose()
    else {
      setError(failure)
      setSaving(false)
    }
  }
  if (registering && signalStep && limits)
    return (
      <SignalDialog
        stock={stock}
        initial={signalDraft}
        registering={limits}
        onBack={(draft) => {
          setSignalDraft(draft)
          setSignalStep(false)
        }}
        onClose={onClose}
        onSave={(conditions) => onSave(limits, conditions)}
      />
    )
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-[70] bg-black/25 dark:bg-black/55" />
        <Dialog.Popup
          initialFocus={stock.buyLimits?.enabled === false ? undefined : firstInput}
          className="fixed left-1/2 top-1/2 z-[70] max-h-[90dvh] w-[min(480px,calc(100vw-40px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border/60 bg-background p-6 text-foreground shadow-xl outline-none"
        >
          <div className="flex items-center gap-2">
            <Dialog.Title className="text-base font-semibold">
              {stock.name} · 당일 매수 조건
            </Dialog.Title>
            <span className="text-xs text-muted-foreground">{stock.symbol}</span>
            {registering && (
              <span className="ml-auto text-xs font-medium text-muted-foreground">1 / 2</span>
            )}
            <Dialog.Close
              render={
                <Button
                  className={cn(!registering && 'ml-auto')}
                  variant="ghost"
                  size="icon-sm"
                  disabled={saving}
                  aria-label="당일 매수 조건 닫기"
                />
              }
            >
              <X />
            </Dialog.Close>
          </div>
          <div className="mt-4 flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium">당일 매수 조건 사용</span>
            <LimitSwitch
              stock={stock}
              draft={draft}
              saving={saving}
              onChange={(next) => {
                setDraft(next)
                setError(undefined)
              }}
            />
          </div>
          <Dialog.Description className="mt-1.5 text-xs leading-5 break-keep text-muted-foreground">
            {draft.enabled
              ? '거래량과 3분봉 거래대금 기준은 매수와 알림에 적용됩니다. 매수에는 오늘의 명분 O도 필요합니다.'
              : '두 거래 기준을 끄더라도 매수하려면 오늘의 명분을 O로 저장해야 합니다.'}
          </Dialog.Description>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <div className="mt-5 grid grid-cols-2 gap-5">
              {fields.map((field) => (
                <LimitField
                  key={field}
                  field={field}
                  draft={draft}
                  stock={stock}
                  check={check}
                  inputRef={field === 'yearPercent' ? firstInput : undefined}
                  onChange={(next) => {
                    setDraft(next)
                    setError(undefined)
                  }}
                  disabled={saving}
                  detailed
                />
              ))}
            </div>
            <div className="mt-4 rounded-xl bg-muted/50 px-4 py-3 text-xs leading-5">
              <div className="flex items-center justify-between gap-3 font-medium">
                오늘 거래량과 거래대금
                {limits && <BuyStatus check={check} />}
              </div>
              <p className="mt-1 text-muted-foreground">{hints(check).yearPercent}</p>
              <p className="text-muted-foreground">{hints(check).peakEok}</p>
            </div>
            <p className="mt-3 text-[11px] leading-5 text-muted-foreground">
              {error ? (
                <span role="alert" className="text-destructive">
                  {error}
                </span>
              ) : !limits && draft.yearPercent && draft.peakEok ? (
                invalid
              ) : !draft.enabled ? (
                '기준값은 보존됩니다. 이 두 기준으로는 강제 매도하지 않습니다.'
              ) : registering ? (
                '오늘 기준에 못 미쳐도 등록할 수 있습니다. 다음 단계에서 감지 조건을 확인하세요.'
              ) : (
                '매수 시간과 한도는 매매원칙을 따릅니다.'
              )}
            </p>
            {draft.enabled && trading.state?.forceSell.enabled && (
              <p className="mt-2 flex items-start gap-1.5 text-xs leading-5 break-keep text-amber-800 dark:text-amber-300">
                <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
                강제 매도 켜짐 · 기준 미달 시 앱 밖에서 새로 매수한 현금 체결분은 자동 매도
                대상입니다.
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <Dialog.Close
                render={<Button type="button" size="sm" variant="outline" disabled={saving} />}
              >
                취소
              </Dialog.Close>
              <Button type="submit" size="sm" disabled={!limits || !changed || saving}>
                {saving && <LoaderCircle className="animate-spin" />}
                {registering ? '다음 · 특이점 감지' : '조건 저장'}
              </Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** Edit several stocks in place without activating a half-entered pair of thresholds. */
export function BuyLimitsSettings({
  stocks,
  onSave,
  onPrinciples,
}: {
  stocks: WatchStock[]
  onSave: (limits: Record<string, ReadyBuyLimits>) => Promise<string | undefined>
  onPrinciples: () => void
}) {
  const quotes = useQuotes(stocks.map((stock) => stock.symbol))
  const market = useWatchMarket()
  const trading = useTradingSettings()
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [filter, setFilter] = useState<'all' | 'unset' | 'passed' | 'disabled'>('all')
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const now = Date.now()
  const changes: Record<string, ReadyBuyLimits> = {}
  const incomplete: string[] = []
  const rows = stocks.map((stock) => {
    const { symbol, buyLimits } = stock
    const draft = drafts[symbol] ?? toDraft(buyLimits)
    const next = readDraft(draft)
    const dirty = hasChange(draft, buyLimits)
    if (dirty) {
      if (next) changes[symbol] = next
      else incomplete.push(stock.name)
    }
    const check = checkReadyBuy(
      stock,
      quotes[symbol],
      market?.stats[symbol],
      market?.peaks[symbol],
      now,
    )
    return { stock, draft, check, dirty }
  })
  const count = Object.keys(changes).length
  const dirty = count > 0 || incomplete.length > 0
  const term = query.trim().toLowerCase()
  const shown = rows.filter(
    ({ stock, check }) =>
      (filter === 'all' || check.status === filter) &&
      (!term ||
        stock.name.toLowerCase().includes(term) ||
        stock.symbol.toLowerCase().includes(term)),
  )
  const save = async () => {
    if (!count || incomplete.length || saving) return
    setSaving(true)
    const failure = await onSave(changes)
    setSaving(false)
    setError(failure)
    if (!failure) setDrafts({})
  }
  return (
    <section aria-label="종목별 당일 매수 조건" className="mt-6">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">종목별 당일 매수 조건</h3>
        <button
          type="button"
          className="ml-auto flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
          onClick={onPrinciples}
        >
          <ShieldCheck className="size-3.5" />
          외부 매수 강제 매도{' '}
          {trading.state ? (trading.state.forceSell.enabled ? '켜짐' : '꺼짐') : '확인 중'} ›
        </button>
      </div>
      <p className="mt-2 break-keep text-xs leading-5 text-muted-foreground">
        켠 종목만 거래량과 3분봉 거래대금 기준을 모두 충족해야 매수와 특이점·AI 알림이 가능합니다.
        꺼도 저장값은 보존됩니다. 매수에는 별도로 오늘의 명분 O가 필요하며 알림은 명분과 관계없이
        유지됩니다.
      </p>
      {trading.state?.forceSell.enabled && stocks.length > 0 && (
        <p className="mt-2 text-xs leading-5 break-keep text-amber-800 dark:text-amber-300">
          명분이 X·미작성 또는 켜 둔 거래 기준이 미충족인 종목을 앱 밖에서 새로 현금 매수하면 해당
          체결분을 자동 매도합니다.
        </p>
      )}
      {!stocks.length ? (
        <div className="mt-5 rounded-2xl border border-dashed p-8 text-center text-xs leading-6 text-muted-foreground">
          관심종목에서 ‘준비’를 눌러 종목별로 설정하세요.
        </div>
      ) : (
        <>
          <div className="mt-5 mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1 text-xs">
              {(['all', 'unset', 'disabled', 'passed'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={filter === key}
                  onClick={() => setFilter(key)}
                  className={cn(
                    'rounded-lg px-2.5 py-1.5 font-medium',
                    filter === key
                      ? 'bg-muted text-foreground'
                      : 'text-muted-foreground hover:bg-muted/60',
                  )}
                >
                  {key === 'all' ? '전체' : BUY_STATUS_LABELS[key]}
                  <span className="ml-1.5 text-[11px] tabular-nums opacity-75">
                    {key === 'all'
                      ? rows.length
                      : rows.filter((row) => row.check.status === key).length}
                  </span>
                </button>
              ))}
            </div>
            <div className="relative w-44">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
              <Input
                aria-label="당일 매수 조건 종목 검색"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="종목명 또는 코드"
                className="h-8 pl-8 text-xs md:text-xs"
              />
            </div>
          </div>
          <div className="settings-card">
            <div className="hidden grid-cols-[1.15fr_1fr_1fr_5.5rem] items-center gap-4 bg-muted/40 px-5 py-3 text-[11px] font-medium text-muted-foreground @min-[520px]/settings:grid">
              <span>종목</span>
              <span title="당일 누적 거래량 ÷ 오늘을 제외한 직전 3년 일봉 최고 거래량 × 100">
                3년 최고 거래량 대비(%)
              </span>
              <span>3분봉 최고 (억 원)</span>
              <span className="text-right">조건 사용</span>
            </div>
            {shown.map(({ stock, draft, check, dirty }) => (
              <div
                key={stock.symbol}
                className={cn(
                  'grid grid-cols-2 items-center gap-3 px-5 py-3 @min-[520px]/settings:grid-cols-[1.15fr_1fr_1fr_5.5rem] @min-[520px]/settings:gap-4',
                  dirty && 'bg-blue-500/[0.035]',
                )}
              >
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium" title={stock.name}>
                    {stock.name}
                  </p>
                  <span className="mt-0.5 block text-[11px] tabular-nums text-muted-foreground">
                    {stock.symbol}
                  </span>
                </div>
                {fields.map((field) => (
                  <LimitField
                    key={field}
                    field={field}
                    draft={draft}
                    stock={stock}
                    check={check}
                    disabled={saving}
                    onChange={(next) => {
                      setDrafts((prev) => ({ ...prev, [stock.symbol]: next }))
                      setError(undefined)
                    }}
                  />
                ))}
                <div className="col-start-2 row-start-1 flex items-center justify-end gap-2 text-right @min-[520px]/settings:col-auto @min-[520px]/settings:row-auto @min-[520px]/settings:flex-col @min-[520px]/settings:items-end @min-[520px]/settings:gap-1.5">
                  <LimitSwitch
                    stock={stock}
                    draft={draft}
                    saving={saving}
                    onChange={(next) => {
                      setDrafts((prev) => ({ ...prev, [stock.symbol]: next }))
                      setError(undefined)
                    }}
                  />
                  {dirty ? (
                    <span className="text-[11px] font-medium text-blue-600 dark:text-blue-400">
                      {draft.enabled ? '수정 중' : '끄기 예정'}
                    </span>
                  ) : (
                    <BuyStatus check={check} />
                  )}
                </div>
              </div>
            ))}
            {!shown.length && (
              <p className="p-8 text-center text-xs text-muted-foreground">
                해당하는 종목이 없습니다.
              </p>
            )}
          </div>
          <p className="settings-caption">
            오늘 누적 거래량을 오늘 제외 직전 3년의 일봉 최고 거래량과 비교합니다. 3분봉 최고는 오늘
            통합 분봉으로 추정한 3분 구간 거래대금의 최댓값입니다. 조건을 끈 종목 외에는
            미설정이거나 자료가 부족하면 매수와 알림을 보류합니다.
          </p>
          {dirty && (
            <div className="settings-savebar" role="status">
              <span className="min-w-0 flex-1 break-keep">
                {error ||
                  (incomplete.length
                    ? `${incomplete[0]} · ${invalid}`
                    : `${count}종목의 설정을 저장하면 바로 적용됩니다.`)}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() => {
                  setDrafts({})
                  setError(undefined)
                }}
              >
                되돌리기
              </Button>
              <Button
                size="sm"
                disabled={saving || !!incomplete.length}
                onClick={() => void save()}
              >
                {saving && <LoaderCircle className="animate-spin" />}조건 저장
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
