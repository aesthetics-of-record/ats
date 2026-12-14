import { BellRing, LoaderCircle, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { AGENT_IDS, AGENTS, type AgentId, type AgentSetupState } from '../../../shared/agents'
import type { ModelConfig } from '../../../shared/models'
import {
  DEFAULT_NEWS_PROMPT,
  NEWS_DEFAULT_CHANNEL,
  NEWS_NOTIFY_STRENGTHS,
  NEWS_OUTPUT_FORMAT,
  NEWS_PROMPT_LIMIT,
  type NewsSettings as Settings,
} from '../../../shared/news'
import { newsErrorText, useNews } from '../lib/use-news'
import { SettingRow, SettingsGroup, SettingsHeader, SettingsSwitch } from './settings-layout'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
import { Textarea } from './ui/textarea'

const LABELS: Record<ModelConfig['category'], string> = {
  model: '모델',
  model_config: '모델 옵션',
  thought_level: '추론 수준',
}
const ORDER: Record<ModelConfig['category'], number> = {
  model: 0,
  model_config: 1,
  thought_level: 2,
}

export function NewsSettings({ setup }: { setup?: AgentSetupState }) {
  const { state, error, setError, command } = useNews()
  const settings = state?.settings
  const [channel, setChannel] = useState('')
  const [prompt, setPrompt] = useState('')
  const [loadingModels, setLoadingModels] = useState(false)
  const [testing, setTesting] = useState(false)
  // Reset the drafts only when the saved value changes, not on every pushed state.
  const savedChannel = settings?.channel
  const savedPrompt = settings?.prompt
  useEffect(() => {
    if (savedChannel !== undefined) setChannel(savedChannel)
  }, [savedChannel])
  useEffect(() => {
    if (savedPrompt !== undefined) setPrompt(savedPrompt)
  }, [savedPrompt])
  if (!settings || !state)
    return <p className="text-sm text-muted-foreground">설정을 불러오는 중…</p>

  const save = (patch: Partial<Settings>) => command({ type: 'settings', settings: patch })
  const agent = setup?.agents.find((item) => item.id === settings.agentId)
  const options = [...(state.models[settings.agentId]?.options ?? [])].sort(
    (a, b) => ORDER[a.category] - ORDER[b.category],
  )
  const checkedAt = state.models[settings.agentId]?.checkedAt

  async function loadModels(agentId: AgentId, config: Record<string, string>) {
    setLoadingModels(true)
    setError(undefined)
    try {
      await window.desktop.getNewsModels(agentId, config)
    } catch (cause) {
      setError(newsErrorText(cause, '모델 목록을 불러오지 못했습니다.'))
    } finally {
      setLoadingModels(false)
    }
  }

  async function choose(option: ModelConfig, value: string) {
    const config = { ...settings?.config }
    if (value) config[option.id] = value
    else delete config[option.id]
    // A different model can offer different reasoning levels; drop choices it may not support.
    if (option.category === 'model')
      for (const item of options) if (item.category !== 'model') delete config[item.id]
    if (await save({ config })) void loadModels(settings?.agentId ?? 'codex', config)
  }

  async function testNotice() {
    setTesting(true)
    try {
      await command({ type: 'test-notify' })
    } finally {
      setTesting(false)
    }
  }

  const feedStatus =
    state.feed.status === 'live'
      ? `수신 중 · 마지막 글 ${state.feed.lastPostAt ? new Date(state.feed.lastPostAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '없음'}`
      : state.feed.status === 'error'
        ? `오류: ${state.feed.error ?? ''}`
        : state.feed.status === 'starting'
          ? '채널 연결 중'
          : '꺼짐'
  const promptChanged = prompt !== settings.prompt

  return (
    <>
      <SettingsHeader
        title="급등일보"
        description="텔레그램 급등일보 공개 채널을 1초마다 확인해 새 메시지를 저장하고, AI가 관련 종목·테마·강도를 분석합니다. 텔레그램 계정은 필요하지 않습니다."
      />
      {error && (
        <p
          role="alert"
          className="mb-6 rounded-lg bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive"
        >
          {error}
        </p>
      )}
      <SettingsGroup title="수집">
        <SettingRow
          label="실시간 수집"
          htmlFor="news-enabled"
          description={`1초 간격 · ${feedStatus}`}
        >
          <SettingsSwitch
            id="news-enabled"
            checked={settings.enabled}
            onCheckedChange={(enabled) => void save({ enabled })}
          />
        </SettingRow>
        <SettingRow
          label="채널"
          htmlFor="news-channel"
          description="공개 채널 주소 또는 이름. 바꾸면 그 채널의 메시지를 따로 저장합니다."
        >
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              void save({ channel })
            }}
          >
            <Input
              id="news-channel"
              value={channel}
              onChange={(event) => setChannel(event.target.value)}
              className="w-40"
              spellCheck={false}
            />
            {channel !== settings.channel ? (
              <Button type="submit" size="sm">
                저장
              </Button>
            ) : (
              settings.channel !== NEWS_DEFAULT_CHANNEL && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void save({ channel: NEWS_DEFAULT_CHANNEL })}
                >
                  기본값
                </Button>
              )
            )}
          </form>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        title="AI 분석"
        caption="분석은 채팅과 별도의 에이전트 프로세스에서 도구 없이 실행되므로, 채팅 응답을 기다리거나 방해하지 않습니다. 로그인은 설정 → 에이전트와 같은 계정을 사용합니다."
      >
        <SettingRow
          label="새 메시지 자동 분석"
          htmlFor="news-auto"
          description="게시 후 10분 안에 처음 받은 메시지를 바로 분석합니다(최신 글 우선, 동시 2건). 지난 메시지는 목록에서 직접 분석할 수 있습니다."
        >
          <SettingsSwitch
            id="news-auto"
            checked={settings.autoAnalyze}
            onCheckedChange={(autoAnalyze) => void save({ autoAnalyze })}
          />
        </SettingRow>
        <SettingRow
          label="에이전트"
          htmlFor="news-agent"
          description={
            agent && !agent.available
              ? `${AGENTS[settings.agentId].name}가 설치되어 있지 않습니다. 설정 → 에이전트에서 설치해 주세요.`
              : state.analyzer.status === 'error'
                ? state.analyzer.error
                : state.analyzer.status === 'ready'
                  ? '연결됨 · 다음 분석용 세션을 미리 준비해 둡니다.'
                  : state.analyzer.status === 'connecting'
                    ? '연결 중…'
                    : '분석할 때 연결합니다.'
          }
        >
          <NativeSelect
            id="news-agent"
            size="sm"
            value={settings.agentId}
            onChange={(event) => void save({ agentId: event.target.value as AgentId })}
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
            label={LABELS[option.category] === '모델 옵션' ? option.name : LABELS[option.category]}
            htmlFor={`news-config-${option.id}`}
            description={
              option.options.find((item) => item.value === settings.config[option.id])?.description
            }
          >
            <NativeSelect
              id={`news-config-${option.id}`}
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
              : '에이전트에 연결해 선택할 수 있는 모델과 추론 수준을 불러옵니다. 선택하지 않으면 에이전트 기본값을 씁니다.'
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
        <SettingRow
          label="키움 테마 보강"
          htmlFor="news-kiwoom"
          description="증권사가 연결되어 있으면 키움(인포스탁) 테마 목록을 AI에 함께 주고, 고른 테마의 구성종목을 현재 시세와 함께 보여 줍니다."
        >
          <SettingsSwitch
            id="news-kiwoom"
            checked={settings.kiwoomThemes}
            onCheckedChange={(kiwoomThemes) => void save({ kiwoomThemes })}
          />
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        title="알림"
        caption="새 메시지의 AI 분석이 끝나는 대로 강도·관련 종목·요약을 알립니다. 메시지가 올라온 순간이 아니라 분석이 끝난 뒤에 알리며, 알림을 열면 그 뉴스의 분석 화면이 나옵니다. 시스템 알림·고정 알림·Slack 등 어디로 보낼지는 설정 › 알림에서 정합니다."
      >
        <SettingRow
          label="뉴스 알림"
          htmlFor="news-notify"
          description={
            settings.autoAnalyze
              ? '자동 분석한 새 메시지만 알립니다. 지난 메시지를 직접 분석할 때는 알리지 않습니다.'
              : '새 메시지 자동 분석이 꺼져 있어 알림이 오지 않습니다.'
          }
        >
          <SettingsSwitch
            id="news-notify"
            checked={settings.notify}
            onCheckedChange={(notify) => void save({ notify })}
          />
        </SettingRow>
        <SettingRow
          label="알림 강도 기준"
          htmlFor="news-notify-strength"
          description={
            settings.notifyMinStrength
              ? `강도 ${settings.notifyMinStrength} 이상으로 분석된 뉴스만 알립니다.`
              : '분석한 뉴스를 모두 알립니다. 분석에 실패한 뉴스도 원문으로 알립니다.'
          }
        >
          <NativeSelect
            id="news-notify-strength"
            size="sm"
            disabled={!settings.notify}
            value={String(settings.notifyMinStrength)}
            onChange={(event) => void save({ notifyMinStrength: Number(event.target.value) })}
          >
            {NEWS_NOTIFY_STRENGTHS.map((value) => (
              <NativeSelectOption key={value} value={value}>
                {value ? `강도 ${value} 이상` : '전체'}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SettingRow>
        <SettingRow label="알림 소리" htmlFor="news-notify-sound">
          <SettingsSwitch
            id="news-notify-sound"
            checked={settings.notifySound}
            disabled={!settings.notify}
            onCheckedChange={(notifySound) => void save({ notifySound })}
          />
        </SettingRow>
        <SettingRow
          label="알림 확인"
          description="최근 분석한 뉴스로 알림을 하나 보냅니다. 오지 않으면 설정 › 알림에서 급등일보 경로와 시스템 알림 상태를 확인하세요."
        >
          <Button
            size="sm"
            variant="outline"
            disabled={!settings.notify || testing}
            onClick={() => void testNotice()}
          >
            {testing ? <LoaderCircle className="animate-spin" /> : <BellRing />}
            테스트 알림
          </Button>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        title="분석 프롬프트"
        caption="분석 기준·점수 척도·말투를 바꿀 수 있습니다. 뉴스 본문, 본문 종목의 현재 시세, 키움 테마 자료와 출력 형식은 앱이 자동으로 덧붙입니다."
      >
        <div className="settings-card-body space-y-3">
          <Textarea
            aria-label="급등일보 분석 프롬프트"
            value={prompt}
            maxLength={NEWS_PROMPT_LIMIT}
            onChange={(event) => setPrompt(event.target.value)}
            className="max-h-[420px] min-h-64 font-mono text-[12px] leading-5 md:text-[12px]"
            spellCheck={false}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {prompt.length.toLocaleString('ko-KR')}자
              {settings.prompt === DEFAULT_NEWS_PROMPT ? ' · 기본 프롬프트' : ' · 수정한 프롬프트'}
            </span>
            <div className="ml-auto flex gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={prompt === DEFAULT_NEWS_PROMPT}
                onClick={() => setPrompt(DEFAULT_NEWS_PROMPT)}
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
                onClick={() => void save({ prompt })}
              >
                저장
              </Button>
            </div>
          </div>
        </div>
      </SettingsGroup>
      <details className="settings-details mb-8">
        <summary>앱이 덧붙이는 출력 형식 (고정)</summary>
        <pre className="mt-3 overflow-x-auto whitespace-pre-wrap rounded-lg bg-muted/40 p-4 font-mono text-[11px] leading-5">
          {NEWS_OUTPUT_FORMAT}
        </pre>
      </details>
    </>
  )
}
