import { useEffect, useState } from 'react'
import { SELL_ROUTE_LABELS } from '../../../shared/force-sell'
import {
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
      <OrderRules />
    </>
  )
}

function OrderRules() {
  const { state, error, save } = useTradingSettings()
  const [percent, setPercent] = useState('')
  const [hours, setHours] = useState({ start: '', end: '' })
  const [windowError, setWindowError] = useState<string>()
  useEffect(() => {
    if (!state) return
    setPercent(String(state.pyramiding.maxBuyPercent))
    setHours({ start: state.buyWindow.start, end: state.buyWindow.end })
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
  const commitWindow = (next: { start: string; end: string }) => {
    setHours(next)
    if (!/^\d\d:\d\d$/.test(next.start) || !/^\d\d:\d\d$/.test(next.end)) return
    if (next.start >= next.end) {
      setWindowError('시작 시각이 끝 시각보다 빨라야 합니다.')
      return
    }
    setWindowError(undefined)
    if (next.start !== state.buyWindow.start || next.end !== state.buyWindow.end)
      update({ buyWindow: { ...state.buyWindow, ...next } })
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
        caption="앱(호가창·AI 에이전트 CLI)에서 내는 새 주문은 조건에 맞지 않으면 키움으로 보내기 전에 거절합니다. 폰·HTS에서 낸 매수는 미리 막을 수 없으므로 아래 강제 매도로 지킵니다. 미체결 주문의 취소는 막지 않으며, 매수 주문의 정정은 매수 가능 시간에만 할 수 있습니다. 켜 둔 조건은 AI 컨텍스트의 매매원칙에도 함께 전달됩니다."
      >
        <SettingRow
          label="매수 가능 종목"
          htmlFor="rule-buy-symbols"
          description="준비된 종목만 고르면 매매하기로 올려 둔 종목만 매수할 수 있습니다. 관심종목은 준비된 종목과 관찰종목을 합친 것이고, 후보군은 오늘 조회순위 1~5위에 든 종목입니다."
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
        <SettingRow
          label="매수 가능 시간"
          htmlFor="rule-buy-window"
          description={
            windowError ??
            '이 시간에만 매수할 수 있고, 그 외 시간의 새 매수와 매수 정정은 막습니다(한국 시각, 끝 시각 미포함). 매도는 시간과 관계없이 할 수 있습니다. 예) 09:10~11:30'
          }
        >
          <div className="flex items-center gap-1.5">
            <Input
              type="time"
              aria-label="매수 가능 시작 시각"
              value={hours.start}
              onChange={(event) => commitWindow({ ...hours, start: event.target.value })}
              className="h-8 w-34 tabular-nums"
            />
            <span className="text-xs text-muted-foreground">~</span>
            <Input
              type="time"
              aria-label="매수 가능 끝 시각"
              value={hours.end}
              onChange={(event) => commitWindow({ ...hours, end: event.target.value })}
              className="h-8 w-34 tabular-nums"
            />
            <SettingsSwitch
              id="rule-buy-window"
              checked={state.buyWindow.enabled}
              onCheckedChange={(enabled) => update({ buyWindow: { ...state.buyWindow, enabled } })}
            />
          </div>
        </SettingRow>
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
        caption={`앱에서 내는 주문은 위 조건으로 보내기 전에 막으므로 여기서 다시 판정하지 않습니다. 앱 밖 매수는 처음 확인한 순간의 조건(관심종목·시간·추정자산)으로 주문마다 한 번만 판정하므로, 나중에 설정을 바꿔도 지난 매수를 다시 판정하지 않습니다. 매도는 시간대에 맞춰 냅니다. 08:30~15:30은 KRX 시장가, NXT 거래 종목은 프리마켓(08:00~08:50)과 애프터마켓(15:30~20:00)에 하한가 지정가(시장가처럼 매수 호가에 바로 체결), 그 밖의 종목은 15:40~16:00 KRX 장후 시간외종가입니다. 그날 팔지 못한 위반 수량은 다음 거래일 첫 거래 시간에 이어서 팝니다. 매도 가능 종목 조건은 적용하지 않습니다. 신용 매수와 강제 매도를 켜기 전에 확인된 매수는 매도하지 않습니다. PC에서 ATS가 실행 중이고 키움이 연결되어 있어야 동작하며, 켜 두면 평일 08:00~20:00에는 맥이 유휴 상태로 잠들지 않게 합니다(덮개를 닫으면 잠듭니다).`}
      >
        <SettingRow
          label="원칙 위반 매수 강제 매도"
          htmlFor="rule-force-sell"
          description={
            state.forceSell.enabled && !forceSellActive(value)
              ? '매수 가능 종목, 매수 가능 시간, 피라미딩 중 하나 이상을 켜야 동작합니다.'
              : '폰·HTS 등 앱 밖에서 낸 매수는 미리 막을 수 없으므로 10초마다 확인해 즉시 매도합니다(정규장은 시장가, 프리·애프터마켓은 바로 체결되는 지정가). 매수 시점(주문 시각)에 매수 가능 시간 밖이었거나 매수 가능 종목이 아니었으면 산 수량 전부를, 1회 매수 한도(피라미딩)를 넘었으면 넘은 수량만 매도합니다. 규칙대로 산 종목은 시간이 지나거나 다음 날이 되어도 매도하지 않습니다.'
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
                    : '매수 가능 종목 아님'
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
