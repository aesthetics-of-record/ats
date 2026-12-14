---

name: ats-market-data
description: Query ATS locally stored Korean stock daily OHLCV by date range, current-day candles, Naver fundamentals (PER/PBR/EPS/dividends), batch quotes and collection readiness. Prefer this for price-history and fundamental analysis before requesting broker APIs.
---

# ATS 로컬 시장 데이터

일봉·기간 수익률·이동평균·거래량·재무 지표 분석에 먼저 이 스킬과 `ats market` 명령을 사용합니다. 키움 API 유량을 사용하지 않습니다. ATS 앱 실행이 필요하며 CLI는 인증된 loopback으로 앱의 SQLite 저장 데이터를 읽습니다. 키·인증 파일을 읽거나 DB를 직접 열지 않습니다. 명령 조회는 읽기 전용입니다. `daily-prepare`만 백그라운드 수집 큐의 우선순위를 올립니다. 앱의 도구 승인 정책을 따릅니다.

## 명령과 입력

항상 `--json`을 붙입니다. 날짜는 한국 거래일 YYYYMMDD, 코드는 앞자리 0을 유지한 6자리 영숫자입니다. 아래 날짜는 예시이므로 사용자의 요청 기간을 사용합니다.

```sh
ats market status --json
ats market quotes 삼성전자 SK하이닉스 --json
ats market fundamentals 삼성전자 000660 --json
ats market daily 005930 --series KRX_NXT --from 20260101 --to 20261031 --limit 20000 --json
ats market today 005930 --series KRX_NXT --json
ats market daily-prepare 005930 --series KRX_NXT --json
ats market daily-status --json
ats market daily-universe --series KRX_NXT --wait-seconds 120 --json
ats market daily-universe --series KRX_NXT --allow-partial --json
```

- `quotes`/`fundamentals`: 정확한 종목명 또는 코드 1~200개. 공백이 있는 이름은 따옴표로 감쌉니다. `quotes`의 code를 얻으면 일봉 조회에 재사용합니다. `missing`/`ambiguous`를 확인하며 코드를 추측하지 않습니다.
- `daily`: 코드 필수. `--from`·`--to`는 양 끝 포함, 생략 시 저장 범위. `--series KRX|NXT|KRX_NXT`, 기본 KRX_NXT. `--limit` 1~20000, 기본 3000. 결과는 날짜 오름차순이지만 제한을 넘으면 **해당 기간의 최신 봉만** 반환합니다. `truncated:true`이면 limit를 늘리거나 기간을 나눠 다시 조회합니다. 중복 date/series를 제거해 합칩니다.
- `today`: 코드 생략 시 전 종목. series 생략 시 여러 시장 데이터가 반환될 수 있으므로 보통 명시합니다. 앱이 저장한 당일 스냅샷입니다.
- `observed <code> --from ... --to ... --series ...`: 앱이 이전 거래일에 관측한 마지막 스냅샷. 확정 종가가 아닐 수 있습니다.
- `daily-prepare`: 미준비 종목을 우선 다운로드하도록 요청하며 즉시 반환합니다. 이후 준비 상태를 확인합니다. 실패 대기 시간을 무시하거나 무한 반복하지 않습니다.
- `daily-universe`: 준비 범위와 readyCodes/pendingCodes/emptyCodes를 반환합니다. `--wait-seconds`는 최대3600초, `--allow-partial`과 동시 사용 불가. 대기 종료에도 analysisReady=false이면 전체 분석 완료로 말하지 않습니다. `--allow-partial` 사용 시 분석한 종목 수와 제외 범위를 명시합니다.

## 출력과 올바른 해석

### 수집 상태

`market status`: `{ok,servedAt,quotes,fundamentals,daily}`.
quotes: enabled/count/updatedAt/error. fundamentals: total/saved/ready/pending/failed/syncing/updatedAt/retryAt/error. **saved는 저장된 종목 수, ready는 오늘 갱신 성공 수**입니다. daily: total/ready/failed/rows/through/series/retryAt/error. through는 확인 기준일이며 모든 종목에 그 날짜 거래 봉이 존재한다는 뜻은 아닙니다. 상태 조회로 수집을 강제하지 않습니다.

### 일봉

`{ok,source,cacheOnly,servedAt,units,status,data,truncated,coverage?,readiness?}`.
각 봉: code/date/series/open/high/low/close/volume/tradeValue/quoteAt/collectedAt/provisional/adjustment/synthetic/closeMethod/quality/components.
가격·거래대금은 원, 거래량은 주. null을 0으로 바꾸지 않습니다.

- 과거 `daily`는 전일까지 저장된 OHLCV입니다. **과거 거래대금은 null**입니다. 종가×거래량을 실제 거래대금으로 표현하지 않습니다.
- `readiness.state` 및 `coverage.checkedThrough/firstDate/lastDate`를 확인합니다. 빈 배열만 보고 거래가 없었다고 단정하지 않습니다. 수집 전이면 prepare 후 대기하거나 미준비임을 알립니다. 휴장일·상장 전에는 봉이 없을 수 있습니다.
- 당일까지 필요하면 `daily`와 `today`를 `(code,series,date)`로 결합합니다. 같은 날짜는 대체하고 거래량을 더하지 않습니다. `today.provisional=true`, quoteAt 기준 지연·장중 미완성 여부를 밝힙니다. 수집 주기 1초는 원천 데이터의 1초 신선도를 보장하지 않습니다.
- KRX_NXT 과거 봉은 KRX/NXT 합성입니다. 고저가·거래량을 합치고 시가·종가는 거래가 있는 NXT를 우선합니다. 공식 통합/SOR 봉으로 단정하지 않습니다. KRX 데이터와 합성 거래량을 또 더하지 않습니다.
- adjustment=unverified: 수정주가 여부 미확인. 액면분할·증자 등에 걸친 기간 수익률과 이동평균 해석에 유의합니다. quality=provider-inconsistent 값은 이상 데이터로 구분합니다.

### 재무·상세

`market fundamentals`: `{ok,source,cacheOnly,servedAt,enabled,data,missing,ambiguous}`.
각 data: `{code,name,market,ready,stale,fundamentals}`. fundamentals=null이면 미수집이며 ready=false. stale는 KST 기준 오늘 수집인지 판단한 값입니다. **재무 공시 시점의 최신성을 보장하지 않습니다.**
fundamentals: collectedAt, per/pbr/eps/bps/estimatedPer/estimatedEps/dividendYield/dividend/foreignRate/high52Week/low52Week 및 fields.
`fields[항목코드]={label,value,numeric,basis?}`: 제공처 원문 값·표시 이름·재무 기준 시점. EPS/BPS/배당은 원, PER/PBR은 배, 비율은 % 수치입니다. 복합 한글 금액의 numeric은 null일 수 있으며 시가총액은 quotes.marketCap(원)을 사용합니다.

- per와 estimatedPer를 혼동하지 않습니다. 예상 실적 대상 기간을 임의로 올해/내년으로 단정하지 않습니다.
- ETF·적자 종목 등에서 미제공 지표는 null. 0배/무배당으로 해석하지 않습니다.
- 일일 스냅샷이므로 현재가로 매초 재계산된 지표가 아닙니다. 과거 일봉에 현재 재무 수치를 붙여 당시 알려진 값인 것처럼 백테스트하지 않습니다.

### 시세

`quotes.data`는 price/change/ratio/volume/tradeValue/marketCap/quoteAt/collectedAt/fundamentals 등을 포함합니다. ratio=1.25는 1.25%. volumeBasis/tradeValueBasis가 KRX_NXT면 이미 통합, KRX면 KRX만입니다. missing/ambiguous/stale 및 각 종목 quoteAt을 확인합니다.

실시간 호가·체결·분봉·계좌·주문 또는 캐시에 없는 키움 전용 항목은 `ats-kiwoom` 스킬을 사용합니다. 분석·시각화에는 필요한 종목과 기간만 가져오고, 차트 출력은 `ats-visualize` 스킬을 사용합니다.
