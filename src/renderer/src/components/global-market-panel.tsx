import type { GlobalMarketItem } from '../../../shared/market-context'
import { receivedTime, trendClass } from '../lib/market-format'
import { useGlobalMarket } from '../lib/use-market-context'

const REGIONS: { id: GlobalMarketItem['region']; label: string }[] = [
  { id: 'korea', label: '국내' },
  { id: 'us', label: '미국' },
  { id: 'asia', label: '아시아' },
  { id: 'europe', label: '유럽' },
  { id: 'macro', label: '환율 · 원자재 · 금리' },
]

function price(value: number | null) {
  return value === null ? '—' : value.toLocaleString('ko-KR', { maximumFractionDigits: 4 })
}
function traded(item: GlobalMarketItem) {
  if (!item.tradedAt) return '—'
  return new Date(item.tradedAt).toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

export function GlobalMarketPanel() {
  const state = useGlobalMarket()
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-auto px-6 py-4">
        {state?.error && (
          <p
            role="alert"
            className="mb-3 rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground"
          >
            {state.error}
          </p>
        )}
        {!state?.items.length ? (
          <p className="py-14 text-center text-xs text-muted-foreground">
            {state ? '시장 지표를 불러오는 중…' : '연결 중…'}
          </p>
        ) : (
          REGIONS.map((region) => {
            const items = state.items.filter((item) => item.region === region.id)
            if (!items.length) return null
            return (
              <section key={region.id} className="mb-5" aria-label={region.label}>
                <h3 className="mb-1 text-[11px] font-medium text-muted-foreground">
                  {region.label}
                </h3>
                <table className="w-full border-collapse text-left text-xs tabular-nums">
                  <tbody>
                    {items.map((item) => (
                      <tr key={item.id} className="border-b border-border/50">
                        <td className="py-2">
                          {item.name}
                          {item.kind === 'futures' && (
                            <span className="ml-1.5 text-[10px] text-muted-foreground">선물</span>
                          )}
                        </td>
                        <td className="px-2 text-right">{price(item.price)}</td>
                        <td className={`px-2 text-right ${trendClass(item.ratio)}`}>
                          {item.ratio === null
                            ? '—'
                            : `${item.ratio > 0 ? '+' : ''}${item.ratio.toFixed(2)}%`}
                        </td>
                        <td className="pl-2 text-right text-[10px] text-muted-foreground">
                          {item.status === 'open' ? '장중' : item.status === 'closed' ? '마감' : ''}
                          {item.delayMinutes ? ` · ${item.delayMinutes}분 지연` : ''} ·{' '}
                          {traded(item)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )
          })
        )}
      </div>
      <footer className="border-t px-6 py-3 text-[10px] leading-5 text-muted-foreground">
        네이버 증권 · 5초마다 갱신 ·{' '}
        {state?.updatedAt ? `수신 ${receivedTime(state.updatedAt)}` : '수신 대기'} · 시각은 한국
        시간, 마감 지수는 직전 거래일 값
      </footer>
    </div>
  )
}
