import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { chartDate, chartNumber } from '@/lib/daily-chart'
import type { DailyResult, HistorySeries } from '../../../shared/daily-bars'

export function DailyUniverse({
  series,
  onSelect,
}: {
  series: HistorySeries
  onSelect: (code: string, name?: string) => void
}) {
  const [mode, setMode] = useState<'closed' | 'choose' | 'wait' | 'partial'>('closed')
  const [result, setResult] = useState<DailyResult>()
  const [error, setError] = useState<string>()
  const [names, setNames] = useState<Record<string, string>>({})
  useEffect(() => {
    let active = true
    void window.desktop
      .getStockCache()
      .then((cache) => {
        if (active)
          setNames(Object.fromEntries(cache.symbols.map((item) => [item.code, item.name])))
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])
  useEffect(() => {
    if (mode === 'closed') return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const next = await window.desktop.getDailyBars({
          kind: 'universe',
          series,
          allowPartial: mode === 'partial',
        })
        if (!active) return
        setResult(next)
        setError(undefined)
        if (!next.universe?.analysisReady && mode !== 'partial')
          timer = setTimeout(() => {
            void load()
          }, 3000)
      } catch (cause) {
        if (active)
          setError(cause instanceof Error ? cause.message : '준비 범위를 확인하지 못했습니다.')
      }
    }
    setResult(undefined)
    void load()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [mode, series])
  const scope = result?.universe
  const ranking =
    result?.data
      .filter((bar) => bar.volume !== null && bar.quality !== 'provider-inconsistent')
      .sort((a, b) => Number(b.volume) - Number(a.volume))
      .slice(0, 50) ?? []
  return (
    <section className="mt-5 border-t pt-4" aria-label="전 종목 일봉 분석">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-xs font-medium">시장 전체 살펴보기</h3>
          <p className="mt-1 text-[11px] text-muted-foreground">
            마지막 저장 일봉의 거래량 상위 종목
          </p>
        </div>
        <Button
          size="xs"
          variant="outline"
          onClick={() => setMode(mode === 'closed' ? 'choose' : 'closed')}
        >
          {mode === 'closed' ? '전 종목 분석' : '닫기'}
        </Button>
      </div>
      {mode !== 'closed' && (
        <div className="mt-4 rounded-xl bg-muted/30 p-4 text-xs">
          {error ? (
            <p role="alert">
              {error}
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setMode('closed')
                  setError(undefined)
                }}
              >
                닫기
              </Button>
            </p>
          ) : !scope ? (
            <p role="status" className="text-muted-foreground">
              준비된 범위를 확인하고 있습니다.
            </p>
          ) : (
            <>
              <p className="font-medium tabular-nums">
                {scope.total.toLocaleString()}종목 중 {scope.ready.toLocaleString()}종목 분석 가능
              </p>
              <p className="mt-1 leading-5 text-muted-foreground">
                {scope.pending.toLocaleString()}종목 준비 중 · 원본 일봉 없음{' '}
                {scope.empty.toLocaleString()}종목
              </p>
              {!scope.analysisReady ? (
                <>
                  <p className="mt-3 leading-5 text-muted-foreground">
                    {!result?.status.enabled
                      ? '수집이 꺼져 있습니다. 설정에서 수집을 켜면 이어서 진행합니다.'
                      : mode === 'wait'
                        ? '전체 준비가 끝나면 자동으로 결과를 표시합니다. 다른 화면을 사용해도 다운로드는 계속됩니다.'
                        : '전체 준비를 기다리거나, 준비된 종목만 먼저 확인할 수 있습니다.'}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {mode !== 'wait' && (
                      <Button size="xs" onClick={() => setMode('wait')}>
                        전체 준비 후 보기
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!scope.ready}
                      onClick={() => setMode('partial')}
                    >
                      준비된 {scope.ready.toLocaleString()}종목만 보기
                    </Button>
                    {mode === 'wait' && (
                      <Button size="xs" variant="ghost" onClick={() => setMode('closed')}>
                        대기 취소
                      </Button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    {scope.complete ? '전체 조회 완료' : '일부 종목만 분석한 결과'} · 종목별 마지막
                    거래일이 다를 수 있습니다. 원본 이상 행은 제외합니다.
                  </p>
                  <div className="mt-3 max-h-72 overflow-auto">
                    <table className="w-full text-left text-[11px] tabular-nums">
                      <thead className="text-muted-foreground">
                        <tr>
                          <th className="py-2 font-normal">종목</th>
                          <th className="font-normal">기준일</th>
                          <th className="text-right font-normal">종가</th>
                          <th className="text-right font-normal">거래량</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ranking.map((bar) => (
                          <tr key={bar.code} className="border-t border-border/40">
                            <td className="py-2">
                              <button
                                type="button"
                                className="underline decoration-dotted underline-offset-4 hover:text-primary"
                                onClick={() => onSelect(bar.code, names[bar.code])}
                              >
                                {names[bar.code] ?? bar.code}
                              </button>
                            </td>
                            <td>{chartDate(bar.date)}</td>
                            <td className="text-right">{chartNumber(bar.close)}</td>
                            <td className="text-right">{chartNumber(bar.volume)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!ranking.length && (
                      <p className="py-4 text-muted-foreground">
                        분석 가능한 거래량 데이터가 없습니다.
                      </p>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}
    </section>
  )
}
