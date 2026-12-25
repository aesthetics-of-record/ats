import { Plus, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { SELL_ROUTE_LABELS } from '../../../shared/force-sell'
import {
  type BuyWindow,
  buildBuyWindow,
  buyPeriods,
  forceSellActive,
  SYMBOL_SCOPE_LABELS,
  SYMBOL_SCOPES,
  type SymbolScope,
  type TradingSettings,
  type TradingSettingsInput,
} from '../../../shared/trading-settings'
import { NOTE_LIMIT } from '../../../shared/watchlist'
import { useForceSell } from '../lib/use-force-sell'
import { useTradingSettings } from '../lib/use-trading-settings'
import { useWatchlist } from '../lib/use-watchlist'
import { NoteEditor } from './note-editor'
import { SettingRow, SettingsGroup, SettingsHeader, SettingsSwitch } from './settings-layout'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

/**
 * Trading principles: the written rules the AI receives, plus the order rules the app enforces
 * on order-book and agent orders (symbol scope, buy window, forced sell, pyramiding, confirmation).
 */
export function TradingPrinciplesSettings() {
  const { state, error, command } = useWatchlist()
  if (!state) return <p className="text-sm text-muted-foreground">매매원칙을 불러오는 중…</p>
  return (
    <>
      <SettingsHeader
        title="매매원칙"
        description="모든 매매 판단의 기준입니다. 글로 쓴 원칙은 AI에게 핵심 지침으로 전달하고, 아래 주문 조건은 앱이 직접 지킵니다."
      />
      <SettingsGroup
        title="나의 매매원칙"
        caption="입력을 멈추거나 다른 곳을 누르면 자동 저장됩니다. 짧고 구체적인 규칙일수록 AI가 그대로 따르기 쉽습니다."
      >
        <div className="settings-card-body">
          <NoteEditor
            id="trading-principles"
            label="매매원칙"
            value={state.principles.text}
            updatedAt={state.principles.updatedAt}
            limit={NOTE_LIMIT}
            textareaClassName="min-h-56"
            placeholder={
              '예)\n1. 손절은 매수가 대비 -3%, 예외 없이 지킨다.\n2. 한 종목 비중은 계좌의 20%를 넘기지 않는다.\n3. 09:00~09:10 시초가 추격 매수는 하지 않는다.\n4. 거래대금이 없는 종목은 매수하지 않는다.'
            }
            onSave={(text) => command({ type: 'principles', text })}
          />
        </div>
      </SettingsGroup>
      {error && (
        <p role="alert" className="mt-4 text-xs text-destructive">
          {error}
        </p>
      )}
      <OrderRules hasReady={state.stocks.some((stock) => stock.tier === 'ready')} />
    </>
  )
}

/** Stage edits together so an incomplete time cannot briefly open an unintended interval. */
function BuyHours({
  window,
  save,
}: {
  window: BuyWindow
  save: (window: BuyWindow) => Promise<boolean>
}) {
  const saved = buyPeriods(window)
  const [rows, setRows] = useState(() => saved.map((period, id) => ({ ...period, id })))
  const nextId = useRef(rows.length)
  const [saving, setSaving] = useState(false)
  const dirty =
    rows.length !== saved.length ||
    rows.some(({ start, end }, i) => start !== saved[i].start || end !== saved[i].end)
  let next: BuyWindow | undefined
  let error: string | undefined
  try {
    next = buildBuyWindow(window.enabled, rows)
  } catch (cause) {
    error = cause instanceof Error ? cause.message : '시간을 확인해 주세요.'
  }
  const apply = async (hours: BuyWindow) => {
    setSaving(true)
    try {
      if (await save(hours)) setRows(buyPeriods(hours).map((period, id) => ({ ...period, id })))
    } finally {
      setSaving(false)
    }
  }
  return (
    <section aria-label="매수 가능 시간 설정">
      <SettingRow
        label="매수 가능 시간"
        htmlFor="rule-buy-window"
        description={
          window.enabled
            ? '지정한 구간에만 매수·매수 정정이 가능합니다. 매도는 시간 제한이 없습니다.'
            : '꺼짐 · 매수 시간 제한이 없습니다. 저장한 구간은 켜면 적용됩니다.'
        }
      >
        <SettingsSwitch
          id="rule-buy-window"
          checked={window.enabled}
          disabled={saving || dirty}
          onCheckedChange={(enabled) => void apply({ ...window, enabled })}
        />
      </SettingRow>
      <div className="space-y-2 px-4 pb-4 @min-[520px]/settings:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">한국 시각 · 시작 포함, 종료 제외</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={saving || rows.some((r) => !r.start || !r.end)}
            onClick={() => {
              const id = nextId.current++
              setRows([...rows, { id, start: '', end: '' }])
            }}
          >
            <Plus />
            시간 추가
          </Button>
        </div>
        {rows.map((row, i) => (
          <div key={row.id} className="flex items-center gap-2">
            {(['start', 'end'] as const).map((field) => (
              <div key={field} className="flex min-w-0 flex-1 items-center gap-2">
                {field === 'end' && (
                  <span aria-hidden="true" className="text-xs text-muted-foreground">
                    ~
                  </span>
                )}
                <Input
                  type="time"
                  aria-label={`매수 가능 ${i + 1}구간 ${field === 'start' ? '시작' : '끝'} 시각`}
                  disabled={saving}
                  value={row[field]}
                  onChange={(event) => {
                    const value = event.target.value
                    setRows(rows.map((r) => (r.id === row.id ? { ...r, [field]: value } : r)))
                  }}
                  className="min-w-0 flex-1 tabular-nums"
                />
              </div>
            ))}
            {rows.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`매수 가능 ${i + 1}구간 삭제`}
                title="구간 삭제"
                disabled={saving}
                onClick={() => setRows(rows.filter((r) => r.id !== row.id))}
              >
                <X />
              </Button>
            )}
          </div>
        ))}
        {dirty && (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <span
              role="status"
              className={`mr-auto text-xs ${error ? 'text-destructive' : 'text-muted-foreground'}`}
            >
              {error ?? '저장 전에는 기존 설정이 유지됩니다.'}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => setRows(saved.map((period, id) => ({ ...period, id })))}
            >
              취소
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!next || saving}
              onClick={() => next && void apply(next)}
            >
              시간 저장
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}

function OrderRules({ hasReady }: { hasReady: boolean }) {
  const { state, error, save } = useTradingSettings()
  const [percent, setPercent] = useState('')
  useEffect(() => {
    if (!state) return
    setPercent(String(state.pyramiding.maxBuyPercent))
  }, [state])
  if (!state) return <p className="mt-6 text-sm text-muted-foreground">주문 조건을 불러오는 중…</p>
  const value = input(state)
  const update = (next: Partial<TradingSettingsInput>) => void save({ ...value, ...next })
  const commitPercent = () => {
    const next = Math.round(Number(percent) * 10) / 10
    if (!Number.isFinite(next) || next < 0.1 || next > 100) {
      setPercent(String(state.pyramiding.maxBuyPercent))
      return
    }
    if (next !== state.pyramiding.maxBuyPercent)
      update({ pyramiding: { ...state.pyramiding, maxBuyPercent: next } })
  }
  const scope = (side: 'buy' | 'sell') => (
    <NativeSelect
      id={`rule-${side}-symbols`}
      size="sm"
      value={state.symbols[side]}
      onChange={(event) =>
        update({ symbols: { ...state.symbols, [side]: event.target.value as SymbolScope } })
      }
    >
      {SYMBOL_SCOPES.map((item) => (
        <NativeSelectOption key={item} value={item}>
          {SYMBOL_SCOPE_LABELS[item]}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  )
  return (
    <>
      <SettingsGroup
        title="주문 조건"
        caption="앱(호가창·AI 에이전트 CLI)에서 내는 새 주문은 조건에 맞지 않으면 키움으로 보내기 전에 거절합니다. 폰·HTS에서 낸 매수는 미리 막을 수 없으므로 아래 강제 매도로 지킵니다. 미체결 주문의 취소는 막지 않으며, 매수 정정도 같은 매수 조건을 지켜야 합니다. 켜 둔 조건은 AI 컨텍스트의 매매원칙에도 함께 전달됩니다."
      >
        <SettingRow
          label="매수 가능 종목"
          htmlFor="rule-buy-symbols"
          description="준비된 종목은 오늘의 명분을 O로 저장해야 매수할 수 있습니다. 거래량과 3분봉 거래대금 조건을 꺼도 명분은 필수입니다."
        >
          {scope('buy')}
        </SettingRow>
        <SettingRow
          label="매도 가능 종목"
          htmlFor="rule-sell-symbols"
          description="주의: 범위 밖 종목은 보유 중이어도 매도(손절 포함)할 수 없습니다. 준비된 종목에서 내리거나 관심종목에서 지우기 전에 확인하세요."
        >
          {scope('sell')}
        </SettingRow>
        <BuyHours
          key={JSON.stringify(state.buyWindow)}
          window={state.buyWindow}
          save={(buyWindow) => save({ ...value, buyWindow })}
        />
      </SettingsGroup>
      <SettingsGroup
        title="피라미딩"
        caption="추정자산은 키움 일별잔고수익률(ka01690)의 오늘 추정자산입니다. 앱의 시장가 매수는 네이버 시세 캐시 가격으로, 폰·HTS 매수는 체결가로 금액을 계산합니다. 금현물 주문에는 적용하지 않습니다."
      >
        <SettingRow
          label="피라미딩 전략"
          htmlFor="strategy-pyramiding"
          description="켜면 앱에서는 매수 주문 한 번의 금액이 아래 비율을 넘으면 보내기 전에 막고, 강제 매도를 켜 두면 폰·HTS에서 한 번에 넘게 산 수량은 시장가로 매도합니다."
        >
          <SettingsSwitch
            id="strategy-pyramiding"
            checked={state.pyramiding.enabled}
            onCheckedChange={(enabled) => update({ pyramiding: { ...state.pyramiding, enabled } })}
          />
        </SettingRow>
        <SettingRow
          label="1회 최대 매수 비율"
          htmlFor="strategy-percent"
          description="추정자산 대비 한 번에 매수할 수 있는 최대 금액 비율(0.1~100%)."
        >
          <div className="flex items-center gap-1.5">
            <Input
              id="strategy-percent"
              inputMode="decimal"
              value={percent}
              onChange={(event) =>
                setPercent(event.target.value.replace(/[^\d.]/g, '').slice(0, 5))
              }
              onBlur={commitPercent}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitPercent()
              }}
              className="w-20 text-right tabular-nums"
            />
            <span className="text-xs text-muted-foreground">%</span>
          </div>
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup
        title="강제 매도"
        caption={`앱에서 내는 주문은 위 조건으로 보내기 전에 막으므로 여기서 다시 판정하지 않습니다. 준비된 종목은 외부 주문 시점에 오늘의 명분이 X 또는 미작성일 때도 강제 매도 대상입니다. 이후 변경한 명분은 이전 주문에 적용하지 않습니다. 거래량이나 3분봉 거래대금 자료가 부족하면 해당 조건만 다음 갱신 때 다시 확인합니다. 나중에 바꾼 조건은 지난 매수에 소급하지 않습니다. 매도는 시간대에 맞춰 냅니다. 08:30~15:30은 KRX 시장가, NXT 거래 종목은 프리마켓(08:00~08:50)과 애프터마켓(15:30~20:00)에 하한가 지정가(시장가처럼 매수 호가에 바로 체결), 그 밖의 종목은 15:40~16:00 KRX 장후 시간외종가입니다. 그날 팔지 못한 위반 수량은 다음 거래일 첫 거래 시간에 이어서 팝니다. 매도 가능 종목 조건은 적용하지 않습니다. 신용 매수와 강제 매도를 켜기 전에 확인된 매수는 매도하지 않습니다. PC에서 ATS가 실행 중이고 키움이 연결되어 있어야 동작하며, 켜 두면 평일 08:00~20:00에는 맥이 유휴 상태로 잠들지 않게 합니다(덮개를 닫으면 잠듭니다).`}
      >
        <SettingRow
          label="원칙 위반 매수 강제 매도"
          htmlFor="rule-force-sell"
          description={
            state.forceSell.enabled && !forceSellActive(value, hasReady)
              ? '준비된 종목을 등록하거나 매수 범위·시간·피라미딩을 설정하면 동작합니다.'
              : '폰·HTS 등 앱 밖에서 낸 매수는 미리 막을 수 없으므로 10초마다 확인해 즉시 매도합니다(정규장은 시장가, 프리·애프터마켓은 바로 체결되는 지정가). 매수 시점(주문 시각)에 매수 가능 시간·종목 범위를 벗어나거나 준비된 종목의 오늘 명분이 O가 아니거나 켜 둔 거래 기준을 지키지 않으면 해당 주문의 체결분을, 1회 매수 한도(피라미딩)를 넘었으면 넘은 수량만 매도합니다. 규칙대로 산 종목은 시간이 지나거나 다음 날이 되어도 매도하지 않습니다.'
          }
        >
          <SettingsSwitch
            id="rule-force-sell"
            checked={state.forceSell.enabled}
            onCheckedChange={(enabled) => update({ forceSell: { enabled } })}
          />
        </SettingRow>
        <ForceSellToday />
      </SettingsGroup>
      <SettingsGroup title="주문 확인">
        <SettingRow
          label="주문 확인창"
          htmlFor="strategy-confirm"
          description="호가창에서 더블클릭으로 주문하거나 취소할 때 확인창을 띄웁니다. 끄면 더블클릭 즉시 전송합니다."
        >
          <SettingsSwitch
            id="strategy-confirm"
            checked={state.confirmOrders}
            onCheckedChange={(confirmOrders) => update({ confirmOrders })}
          />
        </SettingRow>
      </SettingsGroup>
      {error && (
        <p role="alert" className="mt-4 text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  )
}

/** Today's rule-breaking buys and the forced sells sent for them. */
function ForceSellToday() {
  const state = useForceSell()
  const violations = Object.values(state?.checks ?? {})
    .filter((check) => check.source !== 'app' && (check.violation || check.excess))
    .sort((a, b) => a.time.localeCompare(b.time))
  if (
    !state ||
    (!violations.length && !state.sells.length && !state.waiting && !state.carried?.length)
  )
    return null
  const clock = (time: string) => `${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}`
  const at = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(11, 19)
  const status = { accepted: '접수', rejected: '거부', unknown: '확인 필요', error: '실패' }
  return (
    <div className="settings-card-body space-y-3 border-t text-xs">
      {state.waiting && (
        <p role="status" className="whitespace-pre-line text-destructive">
          {state.waiting}
        </p>
      )}
      {state.carried && state.carried.length > 0 && (
        <p>
          전날 팔지 못한 위반 수량:{' '}
          {state.carried
            .map((item) => `${item.name}(${item.symbol}) ${item.quantity}주`)
            .join(', ')}
        </p>
      )}
      {violations.length > 0 && (
        <div>
          <p className="mb-1.5 font-medium">오늘 원칙 위반 매수</p>
          <ul className="space-y-1 text-muted-foreground">
            {violations.map((check) => (
              <li key={check.orderNumber} className="tabular-nums">
                {clock(check.time)} {check.name}({check.symbol}) · 주문 {check.orderNumber} ·{' '}
                {check.violation
                  ? check.violation.code === 'BUY_OUTSIDE_WINDOW'
                    ? '매수 가능 시간 밖'
                    : check.violation.code === 'SYMBOL_NOT_ALLOWED'
                      ? '매수 가능 종목 아님'
                      : check.violation.message.replace(/^매매원칙 위반: /, '')
                  : `1회 매수 한도 ${(check.cap ?? 0).toLocaleString('ko-KR')}원 초과 ${check.excess}주`}
                {check.enforced ? ' · 강제 매도 대상' : ` · ${check.note ?? '매도 안 함'}`}
              </li>
            ))}
          </ul>
        </div>
      )}
      {state.sells.length > 0 && (
        <div>
          <p className="mb-1.5 font-medium">오늘 강제 매도 주문</p>
          <ul className="space-y-1 text-muted-foreground">
            {state.sells.map((sell) => (
              <li key={`${sell.at}-${sell.symbol}`} className="tabular-nums">
                {at(sell.at)} {sell.name}({sell.symbol}) {sell.quantity.toLocaleString('ko-KR')}주
                {SELL_ROUTE_LABELS[sell.route ?? 'krx-market']} · {status[sell.status]}
                {sell.orderNumber ? ` · 주문 ${sell.orderNumber}` : ''}
                {sell.status !== 'accepted' && sell.message ? ` · ${sell.message}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function input(state: TradingSettings): TradingSettingsInput {
  const { revision: _revision, ...rest } = state
  return rest
}
