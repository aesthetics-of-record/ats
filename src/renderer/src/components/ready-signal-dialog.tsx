import { Dialog } from '@base-ui/react/dialog'
import { ChevronLeft, LoaderCircle, RotateCcw, X } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import {
  defaultSignalConditions,
  enabledSignalCount,
  parseSignalConditions,
  type ReadySignalConditions,
  SIGNAL_LABELS,
  type SignalKind,
} from '../../../shared/ready'
import type { ReadyBuyLimits } from '../../../shared/ready-buy'
import type { WatchStock } from '../../../shared/watchlist'
import { cn } from '../lib/utils'
import { Segmented } from './settings-fields'
import { SettingsSwitch } from './settings-layout'
import { Button } from './ui/button'

type Conditions = ReadySignalConditions

/** Fields stay blank while editing. An incomplete draft must never turn into a saved default. */
function Threshold({
  label,
  caption,
  unit,
  value,
  set,
  integer = false,
}: {
  label: string
  caption: string
  unit: string
  value: number
  set: (next: number) => void
  integer?: boolean
}) {
  return (
    <label className="min-w-0 flex-1">
      <span className="mb-1 block truncate text-[11px] text-muted-foreground">{caption}</span>
      <span className="relative block">
        <input
          type="number"
          inputMode={integer ? 'numeric' : 'decimal'}
          aria-label={label}
          autoComplete="off"
          min="0"
          step={integer ? 1 : 0.01}
          value={Number.isFinite(value) ? value : ''}
          className="block h-8 w-full min-w-0 appearance-none rounded-lg border border-input bg-background pr-7 pl-1.5 text-right text-[13px] font-medium tabular-nums outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 [&::-webkit-inner-spin-button]:appearance-none"
          onChange={(e) => set(e.currentTarget.valueAsNumber)}
        />
        <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-[11px] text-muted-foreground">
          {unit}
        </span>
      </span>
    </label>
  )
}

function CandleChoice({
  kind,
  bullish,
  set,
}: {
  kind: Exclude<SignalKind, 'priceMove'>
  bullish: boolean
  set: (value: boolean) => void
}) {
  return (
    <Segmented
      label={`${SIGNAL_LABELS[kind]} 봉 방향`}
      value={bullish ? 'bullish' : 'any'}
      onChange={(value) => set(value === 'bullish')}
      options={[
        { value: 'bullish', label: '양봉만' },
        { value: 'any', label: '모든 봉' },
      ]}
    />
  )
}

function ConditionRow({
  kind,
  enabled,
  toggle,
  direction,
  children,
}: {
  kind: SignalKind
  enabled: boolean
  toggle: (next: boolean) => void
  direction: ReactNode
  children: ReactNode
}) {
  const title = SIGNAL_LABELS[kind]
  return (
    <div className="signal-condition">
      <div className="flex items-center gap-2.5">
        <SettingsSwitch aria-label={`${title} 감지`} checked={enabled} onCheckedChange={toggle} />
        <span className="whitespace-nowrap text-[13px] font-semibold">{title}</span>
      </div>
      <div className={cn('signal-parameters', !enabled && 'opacity-50')}>
        <div className="flex min-w-0 flex-1 items-end gap-2">{children}</div>
        {direction}
      </div>
    </div>
  )
}

function SignalEditor({
  value,
  onChange,
}: {
  value: Conditions
  onChange: (value: Conditions) => void
}) {
  const update = <K extends SignalKind>(kind: K, changes: Partial<Conditions[K]>) =>
    onChange({ ...value, [kind]: { ...value[kind], ...changes } })
  const { volumeSpike: spike, valueBurst: burst, priceMove: move, dayHigh: high } = value
  const candle = (kind: Exclude<SignalKind, 'priceMove'>) => (
    <CandleChoice
      kind={kind}
      bullish={value[kind].bullishOnly}
      set={(bullishOnly) => update(kind, { bullishOnly })}
    />
  )
  return (
    <section
      aria-label="감지 조건"
      className="signal-editor overflow-hidden rounded-xl border border-border/75"
    >
      <ConditionRow
        kind="volumeSpike"
        enabled={spike.enabled}
        toggle={(enabled) => update('volumeSpike', { enabled })}
        direction={candle('volumeSpike')}
      >
        <Threshold
          label="비교 구간(분)"
          caption="직전 평균"
          unit="분"
          integer
          value={spike.window}
          set={(window) => update('volumeSpike', { window })}
        />
        <Threshold
          label="거래량 배수"
          caption="1분 거래량 ≥"
          unit="배"
          value={spike.multiple}
          set={(multiple) => update('volumeSpike', { multiple })}
        />
        <Threshold
          label="최소 1분 거래대금(억원)"
          caption="1분 거래대금 ≥"
          unit="억"
          value={spike.minAmount}
          set={(minAmount) => update('volumeSpike', { minAmount })}
        />
      </ConditionRow>
      <ConditionRow
        kind="valueBurst"
        enabled={burst.enabled}
        toggle={(enabled) => update('valueBurst', { enabled })}
        direction={candle('valueBurst')}
      >
        <Threshold
          label="거래대금 구간(분)"
          caption="최근 구간"
          unit="분"
          integer
          value={burst.minutes}
          set={(minutes) => update('valueBurst', { minutes })}
        />
        <Threshold
          label="거래대금 기준(억원)"
          caption="거래대금 합계 ≥"
          unit="억"
          value={burst.amount}
          set={(amount) => update('valueBurst', { amount })}
        />
      </ConditionRow>
      <ConditionRow
        kind="priceMove"
        enabled={move.enabled}
        toggle={(enabled) => update('priceMove', { enabled })}
        direction={
          <Segmented
            label="등락 방향"
            value={move.direction}
            onChange={(direction) => update('priceMove', { direction })}
            options={[
              { value: 'up', label: '상승' },
              { value: 'down', label: '하락' },
              { value: 'both', label: '상승·하락' },
            ]}
          />
        }
      >
        <Threshold
          label="등락 구간(분)"
          caption="최근 구간"
          unit="분"
          integer
          value={move.minutes}
          set={(minutes) => update('priceMove', { minutes })}
        />
        <Threshold
          label="등락률(%)"
          caption="변동 폭 ≥"
          unit="%"
          value={move.ratio}
          set={(ratio) => update('priceMove', { ratio })}
        />
      </ConditionRow>
      <ConditionRow
        kind="dayHigh"
        enabled={high.enabled}
        toggle={(enabled) => update('dayHigh', { enabled })}
        direction={candle('dayHigh')}
      >
        <Threshold
          label="고가 유지 시간(분)"
          caption="직전 고가 유지 ≥"
          unit="분"
          integer
          value={high.quietMinutes}
          set={(quietMinutes) => update('dayHigh', { quietMinutes })}
        />
        <Threshold
          label="당일 고가 최소 등락률(%)"
          caption="전일 종가 대비 ≥"
          unit="%"
          value={high.minRatio}
          set={(minRatio) => update('dayHigh', { minRatio })}
        />
      </ConditionRow>
    </section>
  )
}

/** The registration wizard and later per-stock edits use the same validated form. */
export function SignalDialog({
  stock,
  initial,
  registering,
  onBack,
  onClose,
  onSave,
  nextName,
}: {
  stock: Pick<WatchStock, 'name' | 'symbol' | 'buyLimits'>
  initial?: Conditions
  registering?: ReadyBuyLimits
  onBack?: (draft: Conditions) => void
  onClose: () => void
  onSave: (conditions: Conditions, next: boolean) => Promise<string | undefined>
  nextName?: string
}) {
  const [draft, setDraft] = useState(() => initial ?? defaultSignalConditions())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  let parsed: Conditions | undefined
  let invalid: string | undefined
  try {
    parsed = parseSignalConditions(draft)
  } catch (cause) {
    invalid = cause instanceof Error ? cause.message : '감지 조건을 확인해 주세요.'
  }
  const submit = async (next = false) => {
    if (!parsed || saving) return
    setSaving(true)
    const failure = await onSave(parsed, next)
    if (!failure) {
      if (!next) onClose()
      return
    }
    setError(failure)
    setSaving(false)
  }
  const count = enabledSignalCount(draft)
  const limits = registering ?? stock.buyLimits
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-[75] bg-black/30 dark:bg-black/60" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-[75] flex max-h-[92dvh] w-[min(716px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border/65 bg-background text-foreground shadow-2xl outline-none">
          <header className="shrink-0 px-5 pt-4 pb-3">
            <div className="flex items-center gap-2">
              <Dialog.Title className="truncate text-base font-semibold">
                {stock.name} · 특이점 감지
              </Dialog.Title>
              <span className="text-xs text-muted-foreground">{stock.symbol}</span>
              <span className="ml-auto text-xs font-medium text-muted-foreground">
                {registering ? '2 / 2' : count ? `감지 ${count}개` : '감지 꺼짐'}
              </span>
              <Dialog.Close
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={saving}
                    aria-label="특이점 감지 닫기"
                  />
                }
              >
                <X />
              </Dialog.Close>
            </div>
            <Dialog.Description className="mt-1.5 text-xs leading-5 break-keep text-muted-foreground">
              {limits?.enabled === false
                ? '당일 매수 조건이 꺼져 있습니다. 켜 둔 감지 조건 중 하나라도 맞으면 알립니다.'
                : limits
                  ? `3년 최고 거래량 대비 ${limits.yearPercent}% · 3분봉 최고 ${limits.peakEok}억 원을 모두 충족한 뒤, 켜 둔 조건 중 하나라도 맞으면 알립니다.`
                  : '당일 매수 조건이 미설정입니다. 매수 기준을 설정하거나 명시적으로 꺼야 감지할 수 있습니다.'}
            </Dialog.Description>
          </header>
          <div className="min-h-0 overflow-y-auto px-5 pb-3">
            <fieldset disabled={saving} className="min-w-0">
              <SignalEditor
                value={draft}
                onChange={(next) => {
                  setError(undefined)
                  setDraft(next)
                }}
              />
            </fieldset>
            <p className="mt-3 text-[11px] leading-5 break-keep text-muted-foreground">
              거래대금은 통합 분봉 추정치입니다. 거래대금 집중의 양봉 여부는 구간 전체로 판단합니다.
              고가 돌파는 직전 고가가 두 기준을 충족한 뒤 그 가격을 넘을 때 알립니다.
            </p>
          </div>
          <footer className="shrink-0 border-t border-border/60 px-5 py-3">
            {(invalid || error) && (
              <p role="alert" className="mb-2 text-xs text-destructive">
                {error || invalid}
              </p>
            )}
            {count === 0 && (
              <p className="mb-2 text-xs text-amber-700 dark:text-amber-300">
                모두 꺼져 있어 이 종목의 특이점 알림이 울리지 않습니다.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() => {
                  setDraft(defaultSignalConditions())
                  setError(undefined)
                }}
              >
                <RotateCcw className="size-3.5" />
                기본값
              </Button>
              <span className="flex-1" />
              {onBack ? (
                <Button size="sm" variant="outline" disabled={saving} onClick={() => onBack(draft)}>
                  <ChevronLeft />
                  이전
                </Button>
              ) : (
                <Dialog.Close render={<Button variant="outline" size="sm" disabled={saving} />}>
                  취소
                </Dialog.Close>
              )}
              {nextName && (
                <Button
                  size="sm"
                  variant="outline"
                  title={`저장하고 ${nextName} 설정`}
                  disabled={!parsed || saving}
                  onClick={() => void submit(true)}
                >
                  저장 후 다음
                </Button>
              )}
              <Button size="sm" disabled={!parsed || saving} onClick={() => void submit()}>
                {saving && <LoaderCircle className="animate-spin" />}
                {registering ? '확인 후 등록' : '감지 조건 저장'}
              </Button>
            </div>
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
