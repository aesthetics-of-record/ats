import { CircleCheck, CircleX, Clock, LoaderCircle, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  defaultCondition,
  defaultReadyRules,
  describeCondition,
  LIMIT_UP_RATIO,
  READY_CONDITION_HINTS,
  READY_CONDITION_KINDS,
  READY_CONDITION_LABELS,
  READY_CONDITION_LIMIT,
  READY_DAYS_MAX,
  READY_PERIODS,
  type ReadyCheck,
  type ReadyCondition,
  type ReadyRules,
  VOLUME_BASELINE_DAYS,
} from '../../../shared/ready'
import type { WatchState } from '../../../shared/watchlist'
import { ipcError } from '../lib/use-ready'
import { cn } from '../lib/utils'
import { NumberField, Segmented } from './settings-fields'
import { SettingRow, SettingsGroup, SettingsSwitch } from './settings-layout'
import { Button } from './ui/button'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

type Patch = (next: Partial<ReadyCondition>) => void

function PeriodField({ days, onChange }: { days: number; onChange: (days: number) => void }) {
  const preset = READY_PERIODS.some((item) => item.days === days)
  const [custom, setCustom] = useState(!preset)
  return (
    <>
      <NativeSelect
        size="sm"
        aria-label="기간"
        value={custom ? 'custom' : String(days)}
        onChange={(event) => {
          if (event.target.value === 'custom') setCustom(true)
          else {
            setCustom(false)
            onChange(Number(event.target.value))
          }
        }}
      >
        {READY_PERIODS.map((item) => (
          <NativeSelectOption key={item.days} value={item.days}>
            {item.label}
          </NativeSelectOption>
        ))}
        <NativeSelectOption value="custom">직접 입력</NativeSelectOption>
      </NativeSelect>
      {custom && (
        <NumberField
          label="기간(일)"
          value={days}
          min={5}
          max={READY_DAYS_MAX}
          integer
          suffix="일"
          onCommit={onChange}
        />
      )}
    </>
  )
}

const Count = ({ value, onChange }: { value: number; onChange: (count: number) => void }) => (
  <NumberField
    label="횟수"
    value={value}
    min={1}
    max={100}
    integer
    suffix="회 이상"
    className="w-12"
    onCommit={onChange}
  />
)

/** One condition written as a sentence whose numbers and choices are editable in place. */
function Sentence({ condition, patch }: { condition: ReadyCondition; patch: Patch }) {
  switch (condition.kind) {
    case 'limitUp':
      return (
        <div className="rule-sentence">
          최근 <PeriodField days={condition.days} onChange={(days) => patch({ days })} /> 동안
          <NativeSelect
            size="sm"
            aria-label="상한가 기준"
            value={condition.basis}
            onChange={(event) => patch({ basis: event.target.value as 'close' | 'high' })}
          >
            <NativeSelectOption value="close">상한가로 마감한 날이</NativeSelectOption>
            <NativeSelectOption value="high">장중 상한가에 닿은 날이</NativeSelectOption>
          </NativeSelect>
          <Count value={condition.count} onChange={(count) => patch({ count })} />
        </div>
      )
    case 'tradeValue':
      return (
        <div className="rule-sentence">
          최근 <PeriodField days={condition.days} onChange={(days) => patch({ days })} /> 동안 하루
          거래대금이
          <NumberField
            label="거래대금(억원)"
            value={condition.amount}
            min={1}
            max={1_000_000}
            suffix="억 원 이상인 날이"
            className="w-20"
            onCommit={(amount) => patch({ amount })}
          />
          <Count value={condition.count} onChange={(count) => patch({ count })} />
        </div>
      )
    case 'surge':
      return (
        <div className="rule-sentence">
          최근 <PeriodField days={condition.days} onChange={(days) => patch({ days })} /> 동안
          <NativeSelect
            size="sm"
            aria-label="상승률 기준"
            value={condition.basis}
            onChange={(event) => patch({ basis: event.target.value as 'close' | 'high' })}
          >
            <NativeSelectOption value="close">종가가</NativeSelectOption>
            <NativeSelectOption value="high">장중 고가가</NativeSelectOption>
          </NativeSelect>
          전일 대비
          <NumberField
            label="상승률(%)"
            value={condition.ratio}
            min={1}
            max={30}
            suffix="% 이상 오른 날이"
            className="w-14"
            onCommit={(ratio) => patch({ ratio })}
          />
          <Count value={condition.count} onChange={(count) => patch({ count })} />
        </div>
      )
    case 'volumeSpike':
      return (
        <div className="rule-sentence">
          최근 <PeriodField days={condition.days} onChange={(days) => patch({ days })} /> 동안
          거래량이 직전 {VOLUME_BASELINE_DAYS}거래일 평균의
          <NumberField
            label="거래량 배수"
            value={condition.multiple}
            min={1.5}
            max={1000}
            suffix="배 이상인 날이"
            className="w-14"
            onCommit={(multiple) => patch({ multiple })}
          />
          <Count value={condition.count} onChange={(count) => patch({ count })} />
        </div>
      )
    case 'marketCap':
    case 'price': {
      const cap = condition.kind === 'marketCap'
      const unit = cap ? '억 원' : '원'
      return (
        <div className="rule-sentence">
          {cap ? '시가총액이' : '현재가가'}
          <NumberField
            label={cap ? '최소 시가총액(억원)' : '최소 가격(원)'}
            value={condition.min}
            min={0}
            max={100_000_000}
            placeholder="제한 없음"
            suffix={`${unit} 이상`}
            className="w-24"
            onCommit={(min) => patch({ min })}
            onClear={() => patch({ min: null })}
          />
          <NumberField
            label={cap ? '최대 시가총액(억원)' : '최대 가격(원)'}
            value={condition.max}
            min={0}
            max={100_000_000}
            placeholder="제한 없음"
            suffix={`${unit} 이하`}
            className="w-24"
            onCommit={(max) => patch({ max })}
            onClear={() => patch({ max: null })}
          />
        </div>
      )
    }
  }
}

const NOTES: Partial<Record<ReadyCondition['kind'], string>> = {
  limitUp: `상한가는 전일 종가 대비 +${LIMIT_UP_RATIO}% 이상인 날로 셉니다(가격제한폭 30%, 호가 단위 내림 반영).`,
  tradeValue: '지난 날의 거래대금은 거래량 × (시가+고가+저가+종가)/4 로 추정합니다.',
  marketCap: '비워 둔 쪽은 제한하지 않습니다. 네이버 시세 기준입니다.',
  price: '비워 둔 쪽은 제한하지 않습니다.',
}

type PreviewFilter = 'all' | 'pass' | 'fail'

/** Registration rules of the ready list: an editable draft with a live check of the listed stocks. */
export function ReadyRulesSettings({
  saved,
  watch,
  onSave,
}: {
  saved: ReadyRules
  watch?: WatchState
  onSave: (rules: ReadyRules) => Promise<boolean>
}) {
  const [draft, setDraft] = useState(saved)
  const savedKey = JSON.stringify(saved)
  const draftKey = JSON.stringify(draft)
  const dirty = savedKey !== draftKey
  const [saving, setSaving] = useState(false)
  const [checks, setChecks] = useState<Record<string, ReadyCheck>>()
  const [evaluating, setEvaluating] = useState(false)
  const [previewError, setPreviewError] = useState<string>()
  const [filter, setFilter] = useState<PreviewFilter>('all')
  const run = useRef(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: adopt the saved rules when they change
  useEffect(() => setDraft(saved), [savedKey])

  const listKey = watch
    ? [...watch.stocks, ...watch.candidates].map((item) => item.symbol).join(',')
    : ''
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-evaluate on rule or list changes
  useEffect(() => {
    const id = ++run.current
    setEvaluating(true)
    const timer = setTimeout(() => {
      window.desktop
        .evaluateReadyRules(JSON.parse(draftKey) as ReadyRules)
        .then((result) => {
          if (run.current !== id) return
          setChecks(result)
          setPreviewError(undefined)
        })
        .catch((cause) => {
          if (run.current === id) setPreviewError(ipcError(cause, '조건을 확인하지 못했습니다.'))
        })
        .finally(() => {
          if (run.current === id) setEvaluating(false)
        })
    }, 350)
    return () => clearTimeout(timer)
  }, [draftKey, listKey])

  const update = (next: Partial<ReadyRules>) => setDraft((current) => ({ ...current, ...next }))
  const patch = (id: string, next: Partial<ReadyCondition>) =>
    setDraft((current) => ({
      ...current,
      conditions: current.conditions.map((item) =>
        item.id === id ? ({ ...item, ...next } as ReadyCondition) : item,
      ),
    }))
  const add = (kind: ReadyCondition['kind']) =>
    setDraft((current) => ({
      ...current,
      conditions: [
        ...current.conditions,
        defaultCondition(kind, crypto.randomUUID().replaceAll('-', '').slice(0, 10)),
      ],
    }))

  const rows = useMemo(() => {
    if (!watch) return []
    const listed = new Set(watch.stocks.map((stock) => stock.symbol))
    return [
      ...watch.stocks
        .filter((stock) => stock.tier === 'ready')
        .map((stock) => ({ symbol: stock.symbol, name: stock.name, group: '준비' })),
      ...watch.stocks
        .filter((stock) => stock.tier === 'watch')
        .map((stock) => ({ symbol: stock.symbol, name: stock.name, group: '관찰' })),
      ...watch.candidates
        .filter((item) => !listed.has(item.symbol))
        .map((item) => ({ symbol: item.symbol, name: item.name, group: '후보' })),
    ]
  }, [watch])
  const enabled = draft.enabled ? draft.conditions.filter((item) => item.enabled) : []
  const judged = rows.filter((row) => checks?.[row.symbol])
  const passing = judged.filter((row) => checks?.[row.symbol]?.passed)
  const shownRows = rows.filter((row) => {
    const check = checks?.[row.symbol]
    return filter === 'all' || !check ? filter === 'all' : check.passed === (filter === 'pass')
  })
  const failingReady = rows.filter(
    (row) => row.group === '준비' && checks?.[row.symbol] && !checks[row.symbol].passed,
  )

  async function save() {
    setSaving(true)
    try {
      await onSave(draft)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <SettingsGroup
        title="적용 방식"
        caption="조건은 준비된 종목에 올릴 때 확인합니다. 조건을 바꿔도 이미 올라가 있는 종목은 자동으로 내려가지 않습니다."
      >
        <SettingRow
          label="등록 조건 사용"
          htmlFor="ready-rules-enabled"
          description="끄면 어떤 종목이든 준비된 종목에 올릴 수 있습니다."
        >
          <SettingsSwitch
            id="ready-rules-enabled"
            checked={draft.enabled}
            onCheckedChange={(value) => update({ enabled: value })}
          />
        </SettingRow>
        <SettingRow
          label="조건 조합"
          description={
            draft.match === 'all'
              ? '켜 둔 조건을 모두 충족해야 등록됩니다.'
              : '켜 둔 조건 중 하나만 충족해도 등록됩니다.'
          }
        >
          <Segmented
            label="조건 조합"
            value={draft.match}
            disabled={!draft.enabled}
            onChange={(match) => update({ match })}
            options={[
              { value: 'all', label: '모두 충족' },
              { value: 'any', label: '하나 이상' },
            ]}
          />
        </SettingRow>
        <SettingRow
          label="조건에 맞지 않는 종목"
          description={
            draft.mode === 'block'
              ? '등록을 막고 이유를 알려 줍니다.'
              : '이유를 보여 주고, 확인하면 등록할 수 있습니다.'
          }
        >
          <Segmented
            label="미충족 종목 처리"
            value={draft.mode}
            disabled={!draft.enabled}
            onChange={(mode) => update({ mode })}
            options={[
              { value: 'block', label: '등록 차단' },
              { value: 'warn', label: '경고 후 허용' },
            ]}
          />
        </SettingRow>
      </SettingsGroup>

      <section className="settings-group" aria-label="조건식">
        <div className="mb-3 flex items-center gap-2">
          <h3 className="text-[13px] font-medium">조건식</h3>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {draft.conditions.length}/{READY_CONDITION_LIMIT}
          </span>
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto text-muted-foreground"
            disabled={draftKey === JSON.stringify(defaultReadyRules())}
            onClick={() => setDraft(defaultReadyRules())}
          >
            <RotateCcw />
            기본 조건으로
          </Button>
        </div>
        <div className={cn(!draft.enabled && 'pointer-events-none opacity-50')}>
          {draft.conditions.map((condition, index) => {
            const count = judged.filter(
              (row) =>
                checks?.[row.symbol]?.results.find((item) => item.id === condition.id)?.passed,
            ).length
            return (
              <div key={condition.id}>
                {index > 0 && (
                  <div className="rule-joiner">{draft.match === 'all' ? '그리고' : '또는'}</div>
                )}
                <div className="rule-card" data-off={!condition.enabled}>
                  <div className="rule-card-head flex items-center gap-2">
                    <span className="text-[13px] font-semibold">
                      {READY_CONDITION_LABELS[condition.kind]}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                      {READY_CONDITION_HINTS[condition.kind]}
                    </span>
                    {condition.enabled && judged.length > 0 && (
                      <span
                        className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground tabular-nums"
                        title="관심종목과 오늘 후보군 중 이 조건을 충족하는 종목 수"
                      >
                        {judged.length}종목 중 {count} 충족
                      </span>
                    )}
                    <SettingsSwitch
                      aria-label={`${READY_CONDITION_LABELS[condition.kind]} 조건 사용`}
                      checked={condition.enabled}
                      onCheckedChange={(value) => patch(condition.id, { enabled: value })}
                    />
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      className="text-muted-foreground"
                      aria-label={`${READY_CONDITION_LABELS[condition.kind]} 조건 삭제`}
                      title="조건 삭제"
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          conditions: current.conditions.filter((item) => item.id !== condition.id),
                        }))
                      }
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                  <div className="mt-3">
                    <Sentence condition={condition} patch={(next) => patch(condition.id, next)} />
                  </div>
                  {NOTES[condition.kind] && (
                    <p className="mt-2.5 text-[11px] leading-5 text-muted-foreground">
                      {NOTES[condition.kind]}
                    </p>
                  )}
                </div>
              </div>
            )
          })}
          {!draft.conditions.length && (
            <p className="rounded-[18px] border border-dashed px-5 py-8 text-center text-xs leading-6 text-muted-foreground">
              조건이 없습니다. 아래에서 조건을 추가하세요.
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] text-muted-foreground">조건 추가</span>
            {READY_CONDITION_KINDS.map((kind) => (
              <Button
                key={kind}
                size="sm"
                variant="outline"
                title={READY_CONDITION_HINTS[kind]}
                disabled={draft.conditions.length >= READY_CONDITION_LIMIT}
                onClick={() => add(kind)}
              >
                <Plus />
                {READY_CONDITION_LABELS[kind]}
              </Button>
            ))}
          </div>
        </div>
      </section>

      <section className="settings-group" aria-label="조건 미리보기">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h3 className="text-[13px] font-medium">지금 이 조건이면</h3>
          {evaluating ? (
            <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" />
          ) : (
            judged.length > 0 && (
              <span className="text-[12px] text-muted-foreground tabular-nums">
                {judged.length}종목 중{' '}
                <strong className="font-semibold text-foreground">{passing.length}종목</strong> 통과
              </span>
            )
          )}
          <Segmented
            label="미리보기 필터"
            className="ml-auto"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: '전체' },
              { value: 'pass', label: '통과' },
              { value: 'fail', label: '미통과' },
            ]}
          />
        </div>
        {previewError && (
          <p role="alert" className="mb-3 text-xs text-destructive">
            {previewError}
          </p>
        )}
        <div className="settings-card overflow-x-auto!">
          {!rows.length ? (
            <p className="px-5 py-8 text-center text-xs leading-6 text-muted-foreground">
              관심종목이나 오늘 후보군이 있으면 조건을 통과하는지 여기서 바로 확인합니다.
            </p>
          ) : !enabled.length ? (
            <p className="px-5 py-8 text-center text-xs leading-6 text-muted-foreground">
              적용 중인 조건이 없어 모든 종목을 등록할 수 있습니다.
            </p>
          ) : (
            <table className="w-full border-collapse text-left text-xs tabular-nums">
              <thead className="text-[11px] whitespace-nowrap text-muted-foreground">
                <tr>
                  <th className="py-2.5 pr-3 pl-5 font-normal">종목</th>
                  {enabled.map((condition) => (
                    <th
                      key={condition.id}
                      className="px-3 font-normal"
                      title={describeCondition(condition)}
                    >
                      {READY_CONDITION_LABELS[condition.kind]}
                    </th>
                  ))}
                  <th className="py-2.5 pr-5 pl-3 text-right font-normal">결과</th>
                </tr>
              </thead>
              <tbody>
                {shownRows.slice(0, 80).map((row) => {
                  const check = checks?.[row.symbol]
                  const waiting = check && ['pending', 'empty', 'error'].includes(check.state)
                  return (
                    <tr key={row.symbol} className="border-t border-border/50 whitespace-nowrap">
                      <td className="py-2.5 pr-3 pl-5">
                        <span className="font-medium">{row.name}</span>
                        <span className="ml-1.5 rounded bg-muted px-1 py-px text-[10px] text-muted-foreground">
                          {row.group}
                        </span>
                      </td>
                      {enabled.map((condition) => {
                        const result = check?.results.find((item) => item.id === condition.id)
                        return (
                          <td key={condition.id} className="px-3">
                            {result ? (
                              <span
                                className={cn(
                                  'inline-flex items-center gap-1',
                                  !result.passed && 'text-muted-foreground',
                                )}
                              >
                                {result.passed ? (
                                  <CircleCheck className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                                ) : (
                                  <CircleX className="size-3.5 opacity-60" />
                                )}
                                {result.text}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                        )
                      })}
                      <td className="py-2.5 pr-5 pl-3 text-right">
                        {!check ? (
                          <span className="text-muted-foreground">확인 중</span>
                        ) : waiting ? (
                          <span className="inline-flex items-center gap-1 text-muted-foreground">
                            <Clock className="size-3.5" />
                            {check.state === 'pending' ? '일봉 준비 중' : '확인 불가'}
                          </span>
                        ) : check.passed ? (
                          <span className="font-medium text-emerald-600 dark:text-emerald-400">
                            등록 가능
                          </span>
                        ) : (
                          <span className="text-muted-foreground">
                            {draft.mode === 'warn' ? '경고' : '차단'}
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
                {!shownRows.length && (
                  <tr>
                    <td
                      colSpan={enabled.length + 2}
                      className="px-5 py-8 text-center text-muted-foreground"
                    >
                      해당하는 종목이 없습니다.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
        <p className="settings-caption">
          관심종목과 오늘 후보군을 저장 전 조건으로 바로 판정한 결과입니다. 일봉은 네이버
          통합(KRX+NXT) 일봉이며 수정주가 여부는 확인되지 않습니다. 하루 ±30%를 넘는 변동은
          권리락·액면변경으로 보고 세지 않습니다.
          {failingReady.length > 0 &&
            ` 지금 준비된 종목 중 ${failingReady.map((row) => row.name).join(', ')}은(는) 이 조건에 맞지 않지만 목록에는 그대로 남습니다.`}
        </p>
      </section>

      {dirty && (
        <div className="settings-savebar" role="status">
          <span className="min-w-0 flex-1 truncate">저장하지 않은 조건 변경이 있습니다.</span>
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => setDraft(saved)}>
            되돌리기
          </Button>
          <Button size="sm" disabled={saving} onClick={() => void save()}>
            {saving && <LoaderCircle className="animate-spin" />}
            저장
          </Button>
        </div>
      )}
    </>
  )
}
