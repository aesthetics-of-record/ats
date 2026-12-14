import { Info } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { brokerNumber, percentage, receivedTime, trendClass } from '@/lib/market-format'
import type { StockQuoteResult } from '../../../shared/stock-cache'

const metricHelp: Record<string, { title: string; formula: string; description: string }> = {
  cnsPer: {
    title: '추정 PER · 예상 이익 대비 주가',
    formula: '주가 ÷ 예상 주당순이익(EPS)',
    description:
      '앞으로 예상되는 이익에 비해 주가가 몇 배인지 나타냅니다. 예를 들어 10배는 예상 주당순이익의 10배 가격이라는 뜻입니다. 예상 실적이 바뀌면 수치도 달라지며, 낮다고 반드시 저평가된 것은 아닙니다. 예상 실적의 대상 기간은 제공처 기준입니다.',
  },
  pbr: {
    title: 'PBR · 순자산 대비 주가',
    formula: '주가 ÷ 주당순자산(BPS)',
    description:
      '장부상 순자산에 비해 주가가 몇 배인지 나타냅니다. 1배는 주가와 주당순자산이 같다는 뜻입니다. 1배 미만이어도 자산의 질과 수익성에 따라 저평가로 볼 수 없으며, 실제 청산가치를 뜻하지 않습니다. 여기 표시된 PBR은 추정 PBR이 아닌 제공처의 재무 기준 값입니다.',
  },
}
const quoteFields = new Set([
  'lastClosePrice',
  'openPrice',
  'highPrice',
  'lowPrice',
  'accumulatedTradingVolume',
  'accumulatedTradingValue',
  'marketValue',
])
const valuation = new Set([
  'per',
  'eps',
  'cnsPer',
  'cnsEps',
  'pbr',
  'bps',
  'dividendYieldRatio',
  'dividend',
])
function number(value: number | null | undefined, unit = '') {
  return value == null ? '—' : `${brokerNumber(value)}${unit}`
}
function amount(value: number | null) {
  return value === null
    ? '—'
    : Math.abs(value) >= 100_000_000
      ? `${(value / 100_000_000).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}억원`
      : `${value.toLocaleString('ko-KR')}원`
}
export function CachedStockInfo({
  code,
  paused,
  refresh,
}: {
  code: string
  paused: boolean
  refresh: number
}) {
  const [stored, setStored] = useState<{ code: string; result: StockQuoteResult }>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let active = true
    let pending = false
    setError(undefined)
    const load = async () => {
      if (pending) return
      pending = true
      try {
        const result = await window.desktop.getStockQuote(code)
        if (active) {
          setStored({ code, result })
          setError(undefined)
        }
      } catch {
        if (active) setError('저장된 종목 정보를 불러오지 못했습니다.')
      } finally {
        pending = false
      }
    }
    void refresh
    void load()
    const timer = paused
      ? undefined
      : setInterval(() => {
          if (!document.hidden) void load()
        }, 1000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [code, paused, refresh])
  const result = stored?.code === code ? stored.result : undefined
  const quote = result?.quote
  if (!quote)
    return (
      <p role="status" className="px-4 py-10 text-center text-xs leading-6 text-muted-foreground">
        {error ??
          (result?.enabled === false
            ? '데이터 수집이 꺼져 있습니다. 설정에서 답변 속 종목 정보를 켜 주세요.'
            : result
              ? '아직 저장된 시세가 없습니다. 수집이 끝나면 표시됩니다.'
              : '불러오는 중…')}
      </p>
    )
  const fund = quote.fundamentals
  const day = quote.dailyBars?.find((bar) => bar.series === 'KRX')
  const fields = Object.entries(fund?.fields ?? {})
  const groups = [
    { title: '가치 · 배당', items: fields.filter(([key]) => valuation.has(key)) },
    {
      title: '종목 상세',
      items: fields.filter(([key]) => !valuation.has(key) && !quoteFields.has(key)),
    },
  ]
  const basis = (value: string) =>
    value === 'KRX_NXT' ? '통합' : value === 'KRX' ? 'KRX' : '기준 미제공'
  return (
    <section aria-label="네이버 종목 정보" className="px-4 pb-6">
      <div className="mb-2 flex items-center gap-2 text-[11px] text-muted-foreground">
        <span>{quote.market}</span>
        <span>· KRX 시세</span>
      </div>
      <p
        className={`text-[28px] leading-10 font-semibold tracking-tight tabular-nums ${trendClass(quote.ratio)}`}
      >
        {number(quote.price)}
        <span className="ml-1 text-xs font-normal">원</span>
      </p>
      <p className={`mt-1 text-xs tabular-nums ${trendClass(quote.ratio)}`}>
        {number(quote.change, '원')} · {percentage(quote.ratio)}
      </p>
      {(error || result.error) && (
        <p role="status" className="mt-3 text-xs text-muted-foreground">
          {error ?? result.error} 마지막 저장값을 표시합니다.
        </p>
      )}
      <dl className="mt-5 divide-y divide-border/50">
        {[
          ['시가 · KRX', number(day?.open, '원')],
          ['고가 · KRX', number(day?.high, '원')],
          ['저가 · KRX', number(day?.low, '원')],
          [`거래량 · ${basis(quote.volumeBasis)}`, number(quote.volume, '주')],
          [`거래대금 · ${basis(quote.tradeValueBasis)}`, amount(quote.tradeValue)],
          ['시가총액', amount(quote.marketCap)],
        ].map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-3 py-3 text-xs">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-right font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-[10px] text-muted-foreground">
        시세 {quote.quoteAt ? receivedTime(quote.quoteAt) : '—'} KST
      </p>
      {!fund ? (
        <p
          role="status"
          className="mt-6 rounded-xl bg-muted/40 p-4 text-xs leading-6 text-muted-foreground"
        >
          재무·상세 정보를 수집하고 있습니다. 저장이 끝나면 여기에 표시됩니다.
        </p>
      ) : (
        <>
          {groups
            .filter((group) => group.items.length)
            .map((group) => (
              <section key={group.title} className="mt-7">
                <h3 className="mb-2 text-xs font-semibold">{group.title}</h3>
                <dl className="divide-y divide-border/50">
                  {group.items.map(([key, field]) => (
                    <div key={key} className="flex items-start justify-between gap-3 py-3 text-xs">
                      <dt className="flex items-center gap-1 text-muted-foreground">
                        {field.label}
                        {metricHelp[key] && (
                          <TooltipProvider delay={150}>
                            <Tooltip>
                              <TooltipTrigger
                                aria-label={`${field.label} 설명`}
                                className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                              >
                                <Info className="size-3" aria-hidden="true" />
                              </TooltipTrigger>
                              <TooltipContent side="top" className="max-w-72 p-3 leading-5">
                                <div>
                                  <p className="font-semibold">{metricHelp[key].title}</p>
                                  <p className="mt-1 opacity-80">{metricHelp[key].formula}</p>
                                  <p className="mt-2">{metricHelp[key].description}</p>
                                </div>
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        )}
                      </dt>
                      <dd className="min-w-0 max-w-[65%] text-right font-medium break-words tabular-nums">
                        {field.value || '—'}
                        {field.basis && (
                          <span className="mt-1 block text-[10px] font-normal text-muted-foreground">
                            {field.basis} 기준
                          </span>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          <p className="mt-4 border-t pt-3 text-[10px] leading-5 text-muted-foreground">
            네이버 증권 · 상세 정보 {receivedTime(fund.collectedAt)} KST
          </p>
        </>
      )}
    </section>
  )
}
