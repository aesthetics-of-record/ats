import { useState } from 'react'
import type {
  ContextMode,
  ContextPreview,
  MinuteDetail,
  MinuteSize,
  ContextSettings as Settings,
} from '../../../shared/market-context'
import { useWatchlist } from '../lib/use-watchlist'
import { SettingRow, SettingsGroup, SettingsHeader, SettingsSwitch } from './settings-layout'
import { Button } from './ui/button'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

const INCLUDE: {
  key: Exclude<keyof Settings['include'], 'minutes' | 'minuteSize'>
  label: string
  description: string
}[] = [
  {
    key: 'principles',
    label: '매매원칙',
    description: '설정 → 매매원칙에 적은 내용. 최우선 판단 기준으로 전달합니다.',
  },
  {
    key: 'marketNote',
    label: '시장 메모',
    description: '관심종목 창에 적은 현재 시장에 대한 생각.',
  },
  { key: 'comments', label: '종목별 코멘트', description: '관심종목마다 적은 개인 코멘트.' },
  {
    key: 'quotes',
    label: '현재 시세',
    description: '현재가·등락률·통합 거래량·거래대금·시가총액과 시세 시각(네이버 캐시).',
  },
  {
    key: 'dailyStats',
    label: '일봉 기록',
    description:
      '역사적 최고가, 3년 최고 거래량, 3년 최고 상승률(통합 KRX+NXT 일봉, 1분마다 다시 계산).',
  },
  {
    key: 'candidates',
    label: '오늘 후보군',
    description: '실시간 종목조회순위 1~5위에 오늘 한 번이라도 든 종목.',
  },
  {
    key: 'globalMarket',
    label: '세계 시장 지수·선물',
    description: '국내·미국·아시아·유럽 지수와 선물, 환율·원자재·금리(5초마다 수집).',
  },
  {
    key: 'ranking',
    label: '실시간 종목조회순위',
    description: '키움 실시간 종목조회순위 상위 20위(30초 구분, 30초마다 갱신).',
  },
  {
    key: 'holdings',
    label: '보유종목·계좌 요약',
    description:
      '키움 계좌의 추정자산·예수금·평가손익과 보유종목별 수량·평균가·손익·비중(10초마다 갱신해 저장).',
  },
  {
    key: 'trades',
    label: '오늘 매매',
    description: '오늘 체결된 매수·매도 내역, 종목별 합계와 미체결 주문(10초마다 갱신해 저장).',
  },
]
const MINUTES: { value: MinuteDetail; label: string }[] = [
  { value: 'off', label: '포함 안 함' },
  { value: 'summary', label: '요약' },
  { value: 'recent30', label: '요약 + 최근 30개 봉' },
  { value: 'all', label: '요약 + 당일 전체 봉' },
]
const SIZES: MinuteSize[] = [1, 3, 5, 15]

export function ContextSettings() {
  const { state, error, command } = useWatchlist()
  const [preview, setPreview] = useState<ContextPreview>()
  const [previewError, setPreviewError] = useState<string>()
  const [loading, setLoading] = useState<ContextMode>()
  if (!state) return <p className="text-sm text-muted-foreground">설정을 불러오는 중…</p>
  const settings = state.context
  const save = (next: Settings) => {
    setPreview(undefined)
    void command({ type: 'context', settings: next })
  }
  const include = (value: Partial<Settings['include']>) =>
    save({ ...settings, include: { ...settings.include, ...value } })
  const attach = (value: Partial<Settings['attach']>) =>
    save({ ...settings, attach: { ...settings.attach, ...value } })
  async function show(mode: ContextMode) {
    setLoading(mode)
    setPreviewError(undefined)
    try {
      setPreview(await window.desktop.previewContext(mode))
    } catch (cause) {
      setPreviewError(cause instanceof Error ? cause.message : '미리보기를 만들지 못했습니다.')
    } finally {
      setLoading(undefined)
    }
  }
  return (
    <>
      <SettingsHeader
        title="AI 컨텍스트"
        description="채팅에서 질문할 때 AI에게 함께 전달할 정보를 정합니다. 에이전트(Codex·Claude Code)는 같은 내용을 ats-watchlist 스킬로도 조회합니다."
      />
      <SettingsGroup
        title="관심종목 질문에 포함할 정보"
        caption="관심종목에 대해 물을 때 전달하는 자료입니다. 끈 항목은 AI가 스킬로 조회해도 받지 않습니다."
      >
        {INCLUDE.map((item) => (
          <SettingRow
            key={item.key}
            label={item.label}
            htmlFor={`context-${item.key}`}
            description={item.description}
          >
            <SettingsSwitch
              id={`context-${item.key}`}
              checked={settings.include[item.key]}
              onCheckedChange={(checked) => include({ [item.key]: checked })}
            />
          </SettingRow>
        ))}
        <SettingRow
          label="당일 분봉"
          htmlFor="context-minutes"
          description="관심종목 당일 분봉(KRX+NXT 합성). 요약은 항상 1분봉으로 계산하고, 나열하는 봉만 고른 단위(1·3·5·15분)로 묶습니다. 15분봉은 1분봉보다 약 15배 짧아 흐름은 보면서 컨텍스트를 아낍니다."
        >
          <div className="flex items-center gap-2">
            <NativeSelect
              id="context-minutes"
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
              aria-label="나열할 분봉 단위"
              size="sm"
              disabled={
                settings.include.minutes === 'off' || settings.include.minutes === 'summary'
              }
              value={settings.include.minuteSize}
              onChange={(event) =>
                include({ minuteSize: Number(event.target.value) as MinuteSize })
              }
            >
              {SIZES.map((size) => (
                <NativeSelectOption key={size} value={size}>
                  {size}분봉
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup
        title="질문에 자동 첨부"
        caption="첨부한 자료는 질문 아래에 ‘첨부’로 표시됩니다. 자료는 질문을 보내는 순간의 값입니다."
      >
        <SettingRow
          label="관심종목·계좌 관련 질문에 위 정보 첨부"
          htmlFor="attach-watchlist"
          description="‘관심종목’·‘후보군’·‘보유’·‘잔고’·‘계좌’·‘매수’·‘매도’·‘체결’·‘손익’·‘조회순위’ 같은 말이나 관심종목의 종목명·코드가 들어간 질문."
        >
          <SettingsSwitch
            id="attach-watchlist"
            checked={settings.attach.watchlistOnMention}
            onCheckedChange={(checked) => attach({ watchlistOnMention: checked })}
          />
        </SettingRow>
        <SettingRow
          label="모든 질문에 매매원칙 첨부"
          htmlFor="attach-principles"
          description="관심종목과 관계없는 질문에도 매매원칙을 함께 보냅니다."
        >
          <SettingsSwitch
            id="attach-principles"
            checked={settings.attach.principles}
            onCheckedChange={(checked) => attach({ principles: checked })}
          />
        </SettingRow>
        <SettingRow
          label="모든 질문에 세계 시장 지수·선물 첨부"
          htmlFor="attach-global"
          description="질문할 때마다 최신 지수·선물·환율·원자재·금리를 함께 보냅니다."
        >
          <SettingsSwitch
            id="attach-global"
            checked={settings.attach.globalMarket}
            onCheckedChange={(checked) => attach({ globalMarket: checked })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="미리보기" caption="지금 질문하면 실제로 전달될 내용입니다.">
        <div className="settings-card-body space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={Boolean(loading)}
              onClick={() => void show('watchlist')}
            >
              {loading === 'watchlist' ? '만드는 중…' : '관심종목 질문'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={Boolean(loading)}
              onClick={() => void show('general')}
            >
              {loading === 'general' ? '만드는 중…' : '일반 질문'}
            </Button>
          </div>
          {previewError && <p className="text-xs text-destructive">{previewError}</p>}
          {preview && (
            <>
              <p className="text-[11px] text-muted-foreground">
                {preview.labels.length ? `첨부: ${preview.labels.join(' · ')}` : '첨부할 내용 없음'}{' '}
                · {preview.chars.toLocaleString('ko-KR')}자
              </p>
              {preview.text && (
                <pre
                  data-testid="context-preview"
                  className="max-h-96 overflow-auto rounded-lg bg-muted/60 p-3 text-[11px] leading-5 whitespace-pre-wrap"
                >
                  {preview.text}
                </pre>
              )}
            </>
          )}
        </div>
      </SettingsGroup>
      {error && (
        <p role="alert" className="mt-4 text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  )
}
