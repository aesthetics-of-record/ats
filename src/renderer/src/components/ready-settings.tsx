import { Eye, LoaderCircle, RefreshCw } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { AGENT_IDS, AGENTS, type AgentId, type AgentSetupState } from '../../../shared/agents'
import { MINUTE_SIZES, type MinuteDetail, type MinuteSize } from '../../../shared/market-context'
import type { ModelConfig } from '../../../shared/models'
import {
  DEFAULT_READY_PROMPT,
  READY_AI_INTERVALS,
  READY_DAILY_BARS,
  READY_OUTPUT_FORMAT,
  READY_PROMPT_LIMIT,
  READY_SESSIONS,
  type ReadyAiInclude,
  type ReadyAiSettings,
  type ReadyPromptPreview,
  type ReadySession,
  type ReadySignalSettings,
  type ReadyState,
  SIGNAL_INTERVALS,
} from '../../../shared/ready'
import { ipcError, useReady } from '../lib/use-ready'
import { useWatchlist } from '../lib/use-watchlist'
import { clockOf } from './ready-marks'
import { ReadyRulesSettings } from './ready-rules-settings'
import { NumberField, Segmented, ToggleTile } from './settings-fields'
import { SettingRow, SettingsGroup, SettingsHeader, SettingsSwitch } from './settings-layout'
import { Button } from './ui/button'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Textarea } from './ui/textarea'

type Tab = 'rules' | 'signals' | 'ai'

/** Settings of the ready list: registration rules, the anomaly monitor and the AI analysis. */
export function ReadySettings({
  setup,
  onAlertSettings,
}: {
  setup?: AgentSetupState
  onAlertSettings: () => void
}) {
  const { state, error, setError, command } = useReady()
  const watch = useWatchlist()
  const [tab, setTab] = useState<Tab>('rules')
  if (!state) return <p className="text-sm text-muted-foreground">설정을 불러오는 중…</p>
  return (
    <>
      <SettingsHeader
        title="준비된 종목"
        description="매매할 종목만 올리는 목록입니다. 어떤 종목을 올릴 수 있는지, 올린 종목에서 어떤 움직임을 알릴지, AI가 무엇을 보고 분석할지 정합니다."
      />
      <Segmented
        label="준비된 종목 설정 항목"
        className="mb-7"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'rules', label: '등록 조건' },
          { value: 'signals', label: '특이점 감지' },
          { value: 'ai', label: 'AI 분석' },
        ]}
      />
      {error && (
        <p
          role="alert"
          className="mb-6 rounded-lg bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive"
        >
          {error}
        </p>
      )}
      {tab === 'rules' ? (
        <ReadyRulesSettings
          saved={state.settings.rules}
          watch={watch.state}
          onSave={(rules) => command({ type: 'rules', rules })}
        />
      ) : tab === 'signals' ? (
        <SignalSettings
          state={state}
          onSave={(signals) => void command({ type: 'signals', signals })}
          onAlertSettings={onAlertSettings}
        />
      ) : (
        <AiSettings
          state={state}
          setup={setup}
          ready={watch.state?.stocks.filter((stock) => stock.tier === 'ready') ?? []}
          setError={setError}
          onSave={(ai) => command({ type: 'ai', ai })}
          onAlertSettings={onAlertSettings}
        />
      )}
    </>
  )
}

function SessionSelect({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string
  value: ReadySession
  disabled?: boolean
  onChange: (value: ReadySession) => void
}) {
  return (
    <NativeSelect
      id={id}
      size="sm"
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value as ReadySession)}
    >
      {READY_SESSIONS.map((item) => (
        <NativeSelectOption key={item.value} value={item.value}>
          {item.label} · {item.hint}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  )
}

/** One anomaly rule: a switch and a sentence with editable numbers. */
function SignalCard({
  title,
  hint,
  enabled,
  disabled,
  onToggle,
  children,
}: {
  title: string
  hint: string
  enabled: boolean
  disabled: boolean
  onToggle: (enabled: boolean) => void
  children: ReactNode
}) {
  return (
    <div className="rule-card" data-off={!enabled || disabled}>
      <div className="rule-card-head flex items-center gap-2">
        <span className="text-[13px] font-semibold">{title}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{hint}</span>
        <SettingsSwitch
          aria-label={`${title} 감지`}
          checked={enabled}
          disabled={disabled}
          onCheckedChange={onToggle}
        />
      </div>
      <div className="rule-sentence mt-3">{children}</div>
    </div>
  )
}

const COOLDOWNS = [3, 5, 10, 15, 30, 60]

function SignalSettings({
  state,
  onSave,
  onAlertSettings,
}: {
  state: ReadyState
  onSave: (signals: ReadySignalSettings) => void
  onAlertSettings: () => void
}) {
  const settings = state.settings.signals
  const save = (next: Partial<ReadySignalSettings>) => onSave({ ...settings, ...next })
  const off = !settings.enabled
  const monitor = state.monitor
  return (
    <>
      <SettingsGroup
        title="감시"
        caption={
          <>
            앱이 실행 중일 때 준비된 종목의 네이버 1분봉(KRX+NXT 합성)을 확인합니다. 분봉은 종목마다
            몇 초~수십 초 간격으로 갱신되어 실제 체결보다 조금 늦을 수 있습니다. 알림을 어디로
            보낼지는{' '}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={onAlertSettings}
            >
              설정 › 알림
            </button>
            에서 정합니다.
          </>
        }
      >
        <SettingRow
          label="특이점 감시"
          htmlFor="ready-signals-enabled"
          description={
            off
              ? '준비된 종목의 분봉 특이점을 알리지 않습니다.'
              : monitor.watching
                ? `감시 중 · ${monitor.checked}종목 · 마지막 확인 ${clockOf(monitor.lastCheckAt, true)}`
                : '감시 시간대가 되고 준비된 종목이 있으면 시작합니다.'
          }
        >
          <SettingsSwitch
            id="ready-signals-enabled"
            checked={settings.enabled}
            onCheckedChange={(enabled) => save({ enabled })}
          />
        </SettingRow>
        <SettingRow
          label="확인 주기"
          htmlFor="ready-signals-interval"
          description="준비된 종목 전체의 분봉을 이 간격으로 다시 봅니다."
        >
          <NativeSelect
            id="ready-signals-interval"
            size="sm"
            disabled={off}
            value={settings.intervalSeconds}
            onChange={(event) => save({ intervalSeconds: Number(event.target.value) })}
          >
            {[...new Set([...SIGNAL_INTERVALS, settings.intervalSeconds])]
              .sort((a, b) => a - b)
              .map((seconds) => (
                <NativeSelectOption key={seconds} value={seconds}>
                  {seconds >= 60 ? `${seconds / 60}분` : `${seconds}초`}마다
                </NativeSelectOption>
              ))}
          </NativeSelect>
        </SettingRow>
        <SettingRow label="감시 시간대" htmlFor="ready-signals-session">
          <SessionSelect
            id="ready-signals-session"
            value={settings.session}
            disabled={off}
            onChange={(session) => save({ session })}
          />
        </SettingRow>
        <SettingRow
          label="같은 신호 다시 알리기까지"
          htmlFor="ready-signals-cooldown"
          description="한 종목에서 같은 종류의 특이점이 이어질 때 알림이 반복되지 않게 합니다."
        >
          <NativeSelect
            id="ready-signals-cooldown"
            size="sm"
            disabled={off}
            value={settings.cooldownMinutes}
            onChange={(event) => save({ cooldownMinutes: Number(event.target.value) })}
          >
            {[...new Set([...COOLDOWNS, settings.cooldownMinutes])]
              .sort((a, b) => a - b)
              .map((minutes) => (
                <NativeSelectOption key={minutes} value={minutes}>
                  {minutes}분
                </NativeSelectOption>
              ))}
          </NativeSelect>
        </SettingRow>
        <SettingRow
          label="동시호가 봉 제외"
          htmlFor="ready-signals-auction"
          description="09:00 시가와 15:30 종가 동시호가 봉은 거래가 한꺼번에 몰리므로 거래량 급증으로 보지 않습니다."
        >
          <SettingsSwitch
            id="ready-signals-auction"
            checked={settings.excludeAuction}
            disabled={off}
            onCheckedChange={(excludeAuction) => save({ excludeAuction })}
          />
        </SettingRow>
      </SettingsGroup>

      <section className="settings-group" aria-label="감지 조건">
        <h3 className="settings-group-title">감지 조건</h3>
        <div className="space-y-2.5">
          <SignalCard
            title="거래량 급증"
            hint="조용하던 종목에 1분 거래량이 갑자기 붙을 때"
            enabled={settings.volumeSpike.enabled}
            disabled={off}
            onToggle={(enabled) => save({ volumeSpike: { ...settings.volumeSpike, enabled } })}
          >
            1분 거래량이 직전
            <NumberField
              label="비교 구간(분)"
              value={settings.volumeSpike.window}
              min={3}
              max={120}
              integer
              suffix="분 평균의"
              className="w-12"
              onCommit={(window) => save({ volumeSpike: { ...settings.volumeSpike, window } })}
            />
            <NumberField
              label="거래량 배수"
              value={settings.volumeSpike.multiple}
              min={1.5}
              max={1000}
              suffix="배 이상이고, 그 1분 거래대금이"
              className="w-14"
              onCommit={(multiple) => save({ volumeSpike: { ...settings.volumeSpike, multiple } })}
            />
            <NumberField
              label="최소 1분 거래대금(억원)"
              value={settings.volumeSpike.minAmount}
              min={0}
              max={100_000}
              suffix="억 원 이상"
              className="w-14"
              onCommit={(minAmount) =>
                save({ volumeSpike: { ...settings.volumeSpike, minAmount } })
              }
            />
          </SignalCard>
          <SignalCard
            title="거래대금 집중"
            hint="짧은 시간에 큰돈이 들어올 때"
            enabled={settings.valueBurst.enabled}
            disabled={off}
            onToggle={(enabled) => save({ valueBurst: { ...settings.valueBurst, enabled } })}
          >
            최근
            <NumberField
              label="거래대금 구간(분)"
              value={settings.valueBurst.minutes}
              min={1}
              max={60}
              integer
              suffix="분 동안 거래대금이"
              className="w-12"
              onCommit={(minutes) => save({ valueBurst: { ...settings.valueBurst, minutes } })}
            />
            <NumberField
              label="거래대금 기준(억원)"
              value={settings.valueBurst.amount}
              min={0.1}
              max={1_000_000}
              suffix="억 원 이상"
              className="w-16"
              onCommit={(amount) => save({ valueBurst: { ...settings.valueBurst, amount } })}
            />
          </SignalCard>
          <SignalCard
            title="급등락"
            hint="가격이 짧은 시간에 크게 움직일 때"
            enabled={settings.priceMove.enabled}
            disabled={off}
            onToggle={(enabled) => save({ priceMove: { ...settings.priceMove, enabled } })}
          >
            최근
            <NumberField
              label="등락 구간(분)"
              value={settings.priceMove.minutes}
              min={1}
              max={60}
              integer
              suffix="분 동안"
              className="w-12"
              onCommit={(minutes) => save({ priceMove: { ...settings.priceMove, minutes } })}
            />
            <NumberField
              label="등락률(%)"
              value={settings.priceMove.ratio}
              min={0.5}
              max={30}
              suffix="% 이상"
              className="w-14"
              onCommit={(ratio) => save({ priceMove: { ...settings.priceMove, ratio } })}
            />
            <Segmented
              label="등락 방향"
              value={settings.priceMove.direction}
              onChange={(direction) => save({ priceMove: { ...settings.priceMove, direction } })}
              options={[
                { value: 'up', label: '상승' },
                { value: 'down', label: '하락' },
                { value: 'both', label: '상승·하락' },
              ]}
            />
          </SignalCard>
          <SignalCard
            title="당일 고가 돌파"
            hint="한동안 넘지 못하던 당일 고가를 새로 넘을 때"
            enabled={settings.dayHigh.enabled}
            disabled={off}
            onToggle={(enabled) => save({ dayHigh: { ...settings.dayHigh, enabled } })}
          >
            <NumberField
              label="고가 유지 시간(분)"
              value={settings.dayHigh.quietMinutes}
              min={1}
              max={390}
              integer
              suffix="분 이상 유지된 당일 고가를 넘으면"
              className="w-12"
              onCommit={(quietMinutes) => save({ dayHigh: { ...settings.dayHigh, quietMinutes } })}
            />
          </SignalCard>
        </div>
        <p className="settings-caption">
          거래대금은 1분봉 거래량 × (시가+고가+저가+종가)/4 로 추정합니다. 한 번의 확인에서 여러
          조건이 함께 걸리면 알림 하나로 묶어 보냅니다.
        </p>
      </section>
    </>
  )
}

const MODEL_LABELS: Record<ModelConfig['category'], string> = {
  model: '모델',
  model_config: '모델 옵션',
  thought_level: '추론 수준',
}
const MODEL_ORDER: Record<ModelConfig['category'], number> = {
  model: 0,
  model_config: 1,
  thought_level: 2,
}
const MINUTES: { value: MinuteDetail; label: string }[] = [
  { value: 'off', label: '포함 안 함' },
  { value: 'summary', label: '요약만' },
  { value: 'recent30', label: '요약 + 최근 30개 봉' },
  { value: 'all', label: '요약 + 당일 전체 봉' },
]
const INCLUDES: {
  key: Exclude<keyof ReadyAiInclude, 'minutes' | 'minuteSize' | 'dailyBars'>
  label: string
  hint: string
}[] = [
  { key: 'quote', label: '현재 시세', hint: '현재가·등락률·거래량·거래대금·시총' },
  { key: 'dailyStats', label: '일봉 기록', hint: '역사적 최고가, 3년 최고 거래량·상승률' },
  { key: 'eligibility', label: '등록 조건 결과', hint: '상한가·거래대금 이력 등 충족 내역' },
  { key: 'signals', label: '오늘 특이점', hint: '오늘 감지된 거래량 급증·급등락' },
  { key: 'news', label: '급등일보 뉴스', hint: '최근 36시간 관련 뉴스의 AI 요약' },
  { key: 'holdings', label: '보유 현황', hint: '보유 수량·평균가·평가손익' },
  { key: 'comment', label: '종목 코멘트', hint: '종목에 적어 둔 내 메모' },
  { key: 'marketNote', label: '시장 메모', hint: '현재 시장에 대한 내 생각' },
  { key: 'principles', label: '매매원칙', hint: '글로 쓴 나의 매매원칙' },
  { key: 'globalMarket', label: '세계 시장', hint: '주요 지수·선물 현황' },
]
const SCORES = [50, 60, 70, 80, 90]

function AiSettings({
  state,
  setup,
  ready,
  setError,
  onSave,
  onAlertSettings,
}: {
  state: ReadyState
  setup?: AgentSetupState
  ready: { symbol: string; name: string }[]
  setError: (error?: string) => void
  onSave: (ai: Partial<ReadyAiSettings>) => Promise<boolean>
  onAlertSettings: () => void
}) {
  const settings = state.settings.ai
  const [prompt, setPrompt] = useState(settings.prompt)
  const [loadingModels, setLoadingModels] = useState(false)
  const [preview, setPreview] = useState<ReadyPromptPreview>()
  const [previewing, setPreviewing] = useState(false)
  const [previewSymbol, setPreviewSymbol] = useState('')
  const savedPrompt = settings.prompt
  useEffect(() => setPrompt(savedPrompt), [savedPrompt])

  const agent = setup?.agents.find((item) => item.id === settings.agentId)
  const options = [...(state.models[settings.agentId]?.options ?? [])].sort(
    (a, b) => MODEL_ORDER[a.category] - MODEL_ORDER[b.category],
  )
  const checkedAt = state.models[settings.agentId]?.checkedAt
  const include = (next: Partial<ReadyAiInclude>) => {
    setPreview(undefined)
    void onSave({ include: { ...settings.include, ...next } })
  }

  async function loadModels(agentId: AgentId, config: Record<string, string>) {
    setLoadingModels(true)
    setError(undefined)
    try {
      await window.desktop.getReadyModels(agentId, config)
    } catch (cause) {
      setError(ipcError(cause, '모델 목록을 불러오지 못했습니다.'))
    } finally {
      setLoadingModels(false)
    }
  }
  async function choose(option: ModelConfig, value: string) {
    const config = { ...settings.config }
    if (value) config[option.id] = value
    else delete config[option.id]
    // A different model can offer different reasoning levels; drop choices it may not support.
    if (option.category === 'model')
      for (const item of options) if (item.category !== 'model') delete config[item.id]
    if (await onSave({ config })) void loadModels(settings.agentId, config)
  }
  async function showPreview() {
    setPreviewing(true)
    setError(undefined)
    try {
      setPreview(await window.desktop.previewReadyPrompt(previewSymbol || undefined))
    } catch (cause) {
      setPreview(undefined)
      setError(ipcError(cause, '미리보기를 만들지 못했습니다.'))
    } finally {
      setPreviewing(false)
    }
  }

  const analyzer = state.analyzer
  const promptChanged = prompt !== settings.prompt
  return (
    <>
      <SettingsGroup
        title="주기 분석"
        caption="분석은 채팅과 별도의 에이전트 프로세스에서 도구 없이 실행되며, 종목마다 하나씩(동시 2건) 분석합니다. 종목 수 × 주기만큼 에이전트 사용량이 듭니다. 꺼 두어도 종목별로 직접 분석할 수 있습니다."
      >
        <SettingRow
          label="준비된 종목 주기 분석"
          htmlFor="ready-ai-enabled"
          description={
            !settings.enabled
              ? '정해진 주기마다 준비된 종목을 모두 분석합니다.'
              : analyzer.status === 'error'
                ? analyzer.error
                : analyzer.running || analyzer.queued
                  ? `분석 중 ${analyzer.running} · 대기 ${analyzer.queued}`
                  : state.monitor.nextAnalysisAt
                    ? `다음 분석 ${clockOf(state.monitor.nextAnalysisAt)}${state.monitor.lastAnalysisAt ? ` · 지난 분석 ${clockOf(state.monitor.lastAnalysisAt)}` : ''}`
                    : '에이전트 준비 중'
          }
        >
          <SettingsSwitch
            id="ready-ai-enabled"
            checked={settings.enabled}
            onCheckedChange={(enabled) => void onSave({ enabled })}
          />
        </SettingRow>
        <SettingRow label="분석 주기" htmlFor="ready-ai-interval">
          <NativeSelect
            id="ready-ai-interval"
            size="sm"
            disabled={!settings.enabled}
            value={settings.intervalMinutes}
            onChange={(event) => void onSave({ intervalMinutes: Number(event.target.value) })}
          >
            {[...new Set([...READY_AI_INTERVALS, settings.intervalMinutes])]
              .sort((a, b) => a - b)
              .map((minutes) => (
                <NativeSelectOption key={minutes} value={minutes}>
                  {minutes >= 60 ? `${minutes / 60}시간` : `${minutes}분`}마다
                </NativeSelectOption>
              ))}
          </NativeSelect>
        </SettingRow>
        <SettingRow
          label="분석 시간대"
          htmlFor="ready-ai-session"
          description="이 시간대 밖에서는 주기 분석을 쉬어 갑니다."
        >
          <SessionSelect
            id="ready-ai-session"
            value={settings.session}
            disabled={!settings.enabled}
            onChange={(session) => void onSave({ session })}
          />
        </SettingRow>
        <SettingRow
          label="특이점 발생 시 바로 분석"
          htmlFor="ready-ai-signal"
          description="특이점이 감지된 종목은 주기를 기다리지 않고 먼저 분석합니다(종목당 3분에 한 번)."
        >
          <SettingsSwitch
            id="ready-ai-signal"
            checked={settings.onSignal}
            disabled={!settings.enabled}
            onCheckedChange={(onSignal) => void onSave({ onSignal })}
          />
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        title="분석 AI"
        caption="로그인은 설정 › 에이전트와 같은 계정을 사용합니다. 급등일보 분석과는 따로 고를 수 있습니다."
      >
        <SettingRow
          label="에이전트"
          htmlFor="ready-ai-agent"
          description={
            agent && !agent.available
              ? `${AGENTS[settings.agentId].name}가 설치되어 있지 않습니다. 설정 › 에이전트에서 설치해 주세요.`
              : analyzer.status === 'error'
                ? analyzer.error
                : analyzer.status === 'ready'
                  ? '연결됨'
                  : analyzer.status === 'connecting'
                    ? '연결 중…'
                    : '분석할 때 연결합니다.'
          }
        >
          <NativeSelect
            id="ready-ai-agent"
            size="sm"
            value={settings.agentId}
            onChange={(event) => void onSave({ agentId: event.target.value as AgentId })}
          >
            {AGENT_IDS.map((id) => (
              <NativeSelectOption key={id} value={id}>
                {AGENTS[id].name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SettingRow>
        {options.map((option) => (
          <SettingRow
            key={option.id}
            label={
              MODEL_LABELS[option.category] === '모델 옵션'
                ? option.name
                : MODEL_LABELS[option.category]
            }
            htmlFor={`ready-config-${option.id}`}
            description={
              option.options.find((item) => item.value === settings.config[option.id])?.description
            }
          >
            <NativeSelect
              id={`ready-config-${option.id}`}
              size="sm"
              disabled={loadingModels}
              value={settings.config[option.id] ?? ''}
              onChange={(event) => void choose(option, event.target.value)}
            >
              <NativeSelectOption value="">
                기본값 (
                {option.options.find((item) => item.value === option.currentValue)?.name ??
                  option.currentValue}
                )
              </NativeSelectOption>
              {option.options.map((item) => (
                <NativeSelectOption key={item.value} value={item.value} title={item.description}>
                  {item.group ? `${item.group} · ` : ''}
                  {item.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </SettingRow>
        ))}
        <SettingRow
          label={options.length ? '모델 목록' : '모델·추론 수준'}
          description={
            options.length
              ? `${checkedAt ? new Date(checkedAt).toLocaleString('ko-KR', { hour12: false }) : ''} 기준. 에이전트가 제공하는 목록입니다.`
              : '에이전트에 연결해 고를 수 있는 모델과 추론 수준을 불러옵니다. 고르지 않으면 에이전트 기본값을 씁니다.'
          }
        >
          <Button
            size="sm"
            variant="outline"
            disabled={loadingModels || (agent ? !agent.available : false)}
            onClick={() => void loadModels(settings.agentId, settings.config)}
          >
            {loadingModels ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
            {options.length ? '새로고침' : '불러오기'}
          </Button>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        title="분석에 넣을 정보"
        caption="고른 정보만 프롬프트에 담깁니다. 자료가 많을수록 판단 근거는 늘지만 분석이 느려지고 사용량이 커집니다."
      >
        <div className="settings-card-body">
          <div className="tile-grid">
            {INCLUDES.map((item) => (
              <ToggleTile
                key={item.key}
                label={item.label}
                hint={item.hint}
                checked={settings.include[item.key]}
                onChange={(checked) => include({ [item.key]: checked })}
              />
            ))}
          </div>
        </div>
        <SettingRow
          label="최근 일봉"
          htmlFor="ready-ai-daily"
          description="날짜별 시가·고가·저가·종가·거래량을 그대로 넣습니다."
        >
          <NativeSelect
            id="ready-ai-daily"
            size="sm"
            value={settings.include.dailyBars}
            onChange={(event) => include({ dailyBars: Number(event.target.value) })}
          >
            {READY_DAILY_BARS.map((count) => (
              <NativeSelectOption key={count} value={count}>
                {count ? `최근 ${count}거래일` : '포함 안 함'}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SettingRow>
        <SettingRow
          label="당일 분봉"
          htmlFor="ready-ai-minutes"
          description="요약은 시가·고가·저가·누적 거래량·근사 VWAP·최대 거래량 봉입니다."
        >
          <NativeSelect
            id="ready-ai-minutes"
            size="sm"
            value={settings.include.minutes}
            onChange={(event) => include({ minutes: event.target.value as MinuteDetail })}
          >
            {MINUTES.map((item) => (
              <NativeSelectOption key={item.value} value={item.value}>
                {item.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            size="sm"
            aria-label="분봉 단위"
            disabled={settings.include.minutes === 'off' || settings.include.minutes === 'summary'}
            value={settings.include.minuteSize}
            onChange={(event) => include({ minuteSize: Number(event.target.value) as MinuteSize })}
          >
            {MINUTE_SIZES.map((size) => (
              <NativeSelectOption key={size} value={size}>
                {size}분봉
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        title="분석 알림"
        caption={
          <>
            주기 분석과 특이점 분석 결과만 알립니다. 직접 실행한 분석은 알리지 않고, 같은 종목은
            점수가 10점 이상 오르거나 1시간이 지나야 다시 알립니다. 알림을 어디로 보낼지는{' '}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={onAlertSettings}
            >
              설정 › 알림
            </button>
            에서 정합니다.
          </>
        }
      >
        <SettingRow
          label="알릴 분석 결과"
          htmlFor="ready-ai-notify"
          description={
            settings.notify.mode === 'off'
              ? '분석 결과는 목록에만 표시합니다.'
              : settings.notify.mode === 'urgent'
                ? 'AI가 지금 바로 확인해야 한다고 판단한 종목만 알립니다.'
                : `점수가 ${settings.notify.minScore}점 이상인 종목을 알립니다.`
          }
        >
          <NativeSelect
            id="ready-ai-notify"
            size="sm"
            value={settings.notify.mode}
            onChange={(event) =>
              void onSave({
                notify: {
                  ...settings.notify,
                  mode: event.target.value as ReadyAiSettings['notify']['mode'],
                },
              })
            }
          >
            <NativeSelectOption value="off">알리지 않음</NativeSelectOption>
            <NativeSelectOption value="urgent">긴급 판단만</NativeSelectOption>
            <NativeSelectOption value="score">점수 기준</NativeSelectOption>
          </NativeSelect>
          {settings.notify.mode === 'score' && (
            <NativeSelect
              size="sm"
              aria-label="알림 점수 기준"
              value={settings.notify.minScore}
              onChange={(event) =>
                void onSave({
                  notify: { ...settings.notify, minScore: Number(event.target.value) },
                })
              }
            >
              {[...new Set([...SCORES, settings.notify.minScore])]
                .sort((a, b) => a - b)
                .map((score) => (
                  <NativeSelectOption key={score} value={score}>
                    {score}점 이상
                  </NativeSelectOption>
                ))}
            </NativeSelect>
          )}
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        title="분석 프롬프트"
        caption="판단 기준·점수 척도·말투를 바꿀 수 있습니다. 위에서 고른 자료와 출력 형식은 앱이 자동으로 덧붙입니다."
      >
        <div className="settings-card-body space-y-3">
          <Textarea
            aria-label="준비된 종목 분석 프롬프트"
            value={prompt}
            maxLength={READY_PROMPT_LIMIT}
            onChange={(event) => setPrompt(event.target.value)}
            className="max-h-[420px] min-h-64 font-mono text-[12px] leading-5 md:text-[12px]"
            spellCheck={false}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {prompt.length.toLocaleString('ko-KR')}자
              {settings.prompt === DEFAULT_READY_PROMPT ? ' · 기본 프롬프트' : ' · 수정한 프롬프트'}
            </span>
            <div className="ml-auto flex gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={prompt === DEFAULT_READY_PROMPT}
                onClick={() => setPrompt(DEFAULT_READY_PROMPT)}
              >
                기본값으로
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!promptChanged}
                onClick={() => setPrompt(settings.prompt)}
              >
                되돌리기
              </Button>
              <Button
                size="sm"
                disabled={!promptChanged || !prompt.trim()}
                onClick={() => {
                  setPreview(undefined)
                  void onSave({ prompt })
                }}
              >
                저장
              </Button>
            </div>
          </div>
        </div>
        <SettingRow
          label="실제로 보내는 프롬프트"
          htmlFor="ready-ai-preview"
          description={
            ready.length
              ? '저장된 설정으로 지금 보낼 내용을 그대로 만들어 봅니다. AI는 호출하지 않습니다.'
              : '준비된 종목을 등록하면 미리볼 수 있습니다.'
          }
        >
          <NativeSelect
            id="ready-ai-preview"
            size="sm"
            disabled={!ready.length}
            value={previewSymbol}
            onChange={(event) => setPreviewSymbol(event.target.value)}
          >
            <NativeSelectOption value="">{ready[0]?.name ?? '종목 없음'}</NativeSelectOption>
            {ready.slice(1).map((stock) => (
              <NativeSelectOption key={stock.symbol} value={stock.symbol}>
                {stock.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button
            size="sm"
            variant="outline"
            disabled={!ready.length || previewing}
            onClick={() => void showPreview()}
          >
            {previewing ? <LoaderCircle className="animate-spin" /> : <Eye />}
            미리보기
          </Button>
        </SettingRow>
        {preview && (
          <div className="settings-card-body">
            <p className="mb-2 text-[11px] text-muted-foreground tabular-nums">
              {preview.name} · {preview.chars.toLocaleString('ko-KR')}자 ·{' '}
              {clockOf(preview.generatedAt, true)} 생성
            </p>
            <pre className="max-h-96 overflow-auto rounded-lg bg-muted/40 p-4 font-mono text-[11px] leading-5 whitespace-pre-wrap">
              {preview.text}
            </pre>
          </div>
        )}
      </SettingsGroup>
      <details className="settings-details mb-8">
        <summary>앱이 덧붙이는 출력 형식 (고정)</summary>
        <pre className="mt-3 overflow-x-auto rounded-lg bg-muted/40 p-4 font-mono text-[11px] leading-5 whitespace-pre-wrap">
          {READY_OUTPUT_FORMAT}
        </pre>
      </details>
    </>
  )
}
