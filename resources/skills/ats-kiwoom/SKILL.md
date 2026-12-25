---

name: ats-kiwoom
description: Use the ATS CLI for batch stock comparisons from the Naver cache, Kiwoom market/account data, stock and gold quotes, sectors, themes, charts and rankings, or to preview and submit user-authorized stock, credit and gold orders.
---

ATS에 연결된 키움증권 실전계좌의 조회와 사용자 지시에 따른 주문에 `ats` CLI를 사용합니다. 앱이 인증 정보·토큰 갱신·TR별 유량·종목 목록을 관리합니다. 키를 채팅으로 요청하거나 인증 파일을 읽지 마세요.

## 작업 흐름

일봉 기간 조회·재무 지표·수집 상태 분석은 먼저 `ats-market-data` 스킬을 사용합니다. `ats market daily --from/--to`, `market fundamentals`, `market status`는 키움 호출 없이 저장 데이터를 조회합니다.

현재가·등락률·거래량·거래대금·시가총액으로 여러 종목을 비교할 때는 아래 `market quotes`를 먼저 사용합니다. 키움 TR 선택 없이 기존 네이버 캐시를 읽습니다. 추가 상세 정보·실시간 호가·분봉·계좌 데이터가 필요할 때 키움 API를 선택합니다.

1. 아래 지원 API 목록에서 목적에 맞는 ID를 직접 선택합니다. 일치하는 API가 명확하면 `api search`·`api list`·`references/apis.md` 조회를 생략합니다. 용도가 모호하거나 적합한 API를 찾지 못했을 때만 `ats api search "검색어" --json`으로 확인합니다. 목록은 ATS가 지원하는 범위이며 키움의 모든 API가 아닙니다.
2. 종목명은 `ats symbols search "종목명" --limit 20 --json`으로 코드에 매칭합니다. API 검색과 종목 검색은 다른 작업입니다. 동명이거나 여러 종목이 매칭되면 구분한 뒤 선택하고 코드를 지어내지 마세요.
3. 선택한 TR의 입력·출력·단위·연속조회 지원은 `ats api describe <API ID> --json`으로 확인한 뒤 실행합니다. 같은 버전의 명세가 현재 대화 문맥에 이미 있으면 그대로 사용합니다. `describe`로 충분하면 추가 문서를 읽지 않습니다. 보충 설명이 필요할 때만 해당 `references/<API ID>.md`를 읽습니다.
4. `api call`은 조회 전용, `api order`는 주문·정정·취소 전용입니다. `api list/search/describe`, `--help`, 확인하지 않은 주문 미리보기는 로컬 작업이며 앱 연결·키움 API 호출이 필요 없습니다. 데이터 조회와 확인된 주문 전송에는 실행 중인 ATS 앱이 필요합니다.

## 기본 명령

기계가 읽을 출력에는 `--json`을 붙입니다. 날짜·코드·가격·필터는 예시이므로 사용자의 요청에 맞게 선택합니다.

```sh
ats connection status --json
ats market quotes 삼성전자 SK하이닉스 009150 --json
ats symbols search "삼성전자" --limit 20 --json
ats stock info 005930 --venue KRX --json
ats stock orderbook 005930 --venue SOR --json
ats account daily-returns --date 20261110 --json
ats api describe ka10032 --json
ats api call ka10032 --mrkt-tp 000 --mang-stk-incls 0 --stex-tp 3 --json
```

종목 검색은 KOSPI·KOSDAQ·ETF의 로컬 목록을 사용하며 매일 또는 검색 누락 시 갱신합니다. `stale`, `dataAsOf`, `warning`을 확인해 오래된 목록임을 알립니다. 명시적 갱신에는 `ats symbols sync --json`을 사용하며 매 검색 전에 실행하지 않습니다.
편의 명령 `stock orderbook`은 통합 SOR(KRX + NXT), `stock info`는 KRX가 기본값입니다. 거래소를 요청받았으면 그 값을 사용합니다.
`account daily-returns`에는 조회일 YYYYMMDD를 명시합니다. 날짜가 불명확하면 확인하고, 일별 잔고수익률을 기간 수익률이나 실현손익으로 설명하지 마세요.

## 여러 종목의 기본 시세 비교: 네이버 캐시

`ats market quotes <종목명·코드> [종목명·코드 ...] --json`

- 1~200개, 공백이 있는 종목명은 따옴표로 감쌉니다. 코드는 6자리 영숫자, 종목명은 정확히 매칭하며 중복 코드는 한 번만 반환합니다. 코드를 이미 알거나 정확한 종목명을 알면 `symbols search`를 선행하지 않습니다.
- 앱이 실행 중이어야 하며 키움 키/로그인은 필요 없습니다. 앱 설정의 종목정보 캐시가 켜져 있어야 합니다. 조회 시 외부 네트워크 요청이나 키움 호출은 없고, CLI와 앱 간 loopback 연결을 사용합니다. 반복 호출로 외부 갱신을 유도하지 않습니다.
- 수집 대상은 KOSPI·KOSDAQ·ETF입니다. 앱 시작·장 시작 전·장중 매시간 목록을 확인합니다. 시세는 1초 주기로 수집하지만 원천 데이터 지연은 별개이며, 중복 수집과 공급자 제한은 제어됩니다. 재무 상세는 하루 한 번 갱신합니다.
- 성공: `{ok:true,source:"naver",cacheOnly:true,marketBasis:"provider",servedAt,updatedAt,enabled,refreshing,intervalSeconds,intervalMinutes,cacheAgeSeconds,stale,units,data,missing,ambiguous,error?}`. 간격은 `intervalSeconds`(초)를 사용합니다. 호환 필드 `intervalMinutes`는 intervalSeconds/60이므로 초 설정에서는 소수가 될 수 있습니다. 수집 간격이 시세 자체의 갱신 속도나 지연 시간을 보장하지는 않습니다.
- `data` 각 행: `{code,name,market,price,change,ratio,volume,tradeValue,volumeBasis,tradeValueBasis,marketCap,quoteAt,collectedAt,afterHours?}`. 가격·등락액·거래대금·시가총액은 원, 거래량은 주, ratio는 백분율 값(1.25는 1.25%). 결측은 null이며 0으로 바꾸지 않습니다. `afterHours`는 별도 제공 정보로 기본 시세와 합산하지 않습니다.
- `missing`은 조회 불가 입력, `ambiguous`는 동명 종목과 후보 `{code,name,market}` 목록입니다. 부분 조회도 ok:true이므로 누락·동명 여부를 확인하고 임의 종목을 선택하지 않습니다. 캐시 비활성/초기 수집 전에는 빈 data를 명시하고 필요한 설정·수집 상태를 안내합니다.
- `servedAt`은 로컬 응답 시각, `updatedAt`은 마지막 전체 성공 시각, `collectedAt`은 각 종목 수집 시각, `quoteAt`은 제공 시세 시각입니다. 서로 혼동하지 않습니다. `stale`은 캐시 나이·오류·비활성 상태를 나타내며 false라도 실시간을 보장하지 않습니다. 일부 묶음 실패 시 성공 종목만 갱신하고 실패 종목은 이전 값을 유지합니다. `error`와 종목별 collectedAt을 확인하고 부분 갱신 사실을 알립니다. 일시적 연결/서버 오류는 최대 1회 재시도, 403/429는 대기 요청 중단·동시 요청 감소·대기 후 재개로 처리합니다.
- 거래량·거래대금은 네이버 `integratedPriceInfo`의 KRX+NXT 통합 값을 우선 저장합니다. 각 `volumeBasis`/`tradeValueBasis`는 `KRX_NXT`(통합), `KRX`(통합 미제공 또는 이전 캐시), `unknown`(결측)입니다. 통합 정보가 아예 없으면 KRX 값을 쓰되 그 기준을 표시합니다. 통합 객체는 있지만 해당 수치가 없거나 잘못됐으면 null·unknown으로 반환하며 KRX 수치로 숨겨 대체하지 않습니다. 통합 값에 NXT 값을 다시 더하지 않습니다.
- `marketBasis:"provider"`는 전체 응답의 제공 기준이며 현재가·등락률까지 통합으로 전환됐다는 의미가 아닙니다. 가격·등락률은 네이버 기본 시세입니다. 거래량·거래대금 표에는 종목별 basis로 통합/KRX를 구분합니다. 주문 가격·호가 판단에는 키움 실시간/호가 데이터를 사용합니다. 네이버와 키움 값을 섞어 계산할 때 기준 시각과 출처를 확인합니다.
- 비교 표는 기본 다섯 지표와 제공 시각·출처를 표시합니다. 필요하면 ats-visualize 스킬의 표·차트에 반환 데이터를 사용합니다. 지원하지 않는 상세 항목은 요청한 키움 TR로만 보충합니다.

## 저장된 일봉 조회: 네이버 캐시

```sh
ats market daily-status --json
ats market daily-prepare 005930 --series KRX_NXT --json
ats market daily-universe --wait-seconds 120 --json
ats market daily-universe --allow-partial --json
ats market daily 005930 --series KRX_NXT --from 20260101 --to 20261111 --limit 20000 --json
ats market today --series KRX_NXT --json
ats market today 005930 --json
ats market observed 005930 --from 20261101 --series KRX_NXT --json
```

- `daily`, `today`, `observed`, `daily-status`, `daily-universe`는 로컬 SQLite 조회이며 조회 명령 자체는 외부 요청을 만들지 않습니다. `daily-prepare`만 선택 종목을 기존 백그라운드 다운로드 큐 앞으로 옮깁니다(`cacheOnly:false`). 수집 꺼짐·요청 제한·실패 재시도 간격을 우회하지 않습니다. 앱 실행이 필요하고 키움 키는 필요 없습니다. 종목코드를 사용하며 이름만 알면 기존 종목 검색으로 확인합니다.
- 종목 일봉이 준비되지 않았으면 `daily-prepare <code>`로 우선 수집을 요청한 뒤 `daily`를 다시 조회합니다. `readiness.state`는 ready/empty/queued/paused/retrying/unknown입니다. empty는 해당 거래소 원본에 봉이 없다는 뜻이며 0 가격으로 채우지 않습니다. 차트가 이미 저장되어 있으면 전체 다운로드를 기다릴 필요가 없습니다.
- **전 종목 일봉 분석 전에는 반드시 `daily-universe`를 호출합니다.** `universe`는 total/ready/checked/empty/pending/complete/analysisReady/through와 readyCodes/pendingCodes/emptyCodes를 반환합니다. 기본은 전체 준비 전 `data:[]`, CLI 종료 코드 2, `error.code:DATA_NOT_READY`이며 분석을 실행하지 않습니다. `--wait-seconds 120`은 최대 120초 동안 2초 간격으로 로컬 준비 상태만 기다립니다(0~3600초). 중단·시간초과·수집 꺼짐이면 준비 범위를 사용자에게 알리고 전체 분석 완료로 말하지 않습니다. 데이터 없음(empty)은 명시적으로 제외합니다.
- 사용자가 부분 분석을 선택한 경우에만 `--allow-partial`로 준비된 종목을 사용하고 분석 범위 ready/total을 명시합니다. 이를 오류 회피용 자동 대체로 사용하지 마세요. 성공한 universe의 data는 준비된 종목별 **마지막 저장 일봉 한 개**입니다. 기간별 지표는 readyCodes를 사용해 daily를 추가 조회합니다. 종목별 마지막 거래일이 다를 수 있고 과거 거래대금은 없습니다. 장중 실시간 순위나 동일 날짜의 전체 시장으로 설명하지 마세요.
- `daily`는 공급자가 보유한 과거 일봉(전일까지)을 반환합니다. 날짜는 YYYYMMDD. `limit`는 1~20000, 기본 최근 3000행이며 날짜 오름차순으로 반환합니다. `truncated:true`면 범위를 나눠 조회합니다. `coverage.checkedThrough`는 공급자 조회를 완료한 날짜이지 모든 달력 날짜에 봉이 있다는 뜻이 아닙니다. 휴장일·상장 전 기간은 만들지 않습니다. 최초 다운로드 중에는 일부 종목만 준비될 수 있으므로 `status.ready/total/failed/error`, `coverage`, 빈 `data`를 확인합니다.
- 응답 `{ok,source:"naver",cacheOnly:true,servedAt,units,status,data,truncated,coverage?}`. 각 봉은 `{code,date,open,high,low,close,volume,tradeValue,series,closeMethod,adjustment,provisional,quoteAt,collectedAt,quality?}`이며 가격·거래대금은 원, 거래량은 주입니다. 결측은 null입니다.
- 과거 `daily`는 `--series KRX|NXT|KRX_NXT`로 선택하며 기본은 `KRX_NXT`입니다. KRX·NXT는 해당 거래소 원본입니다. 통합은 `synthetic:true`, `components`로 원본 거래소를 표시한 합성 데이터입니다. 거래량을 합산하고 거래가 있는 시장의 고가 최댓값·저가 최솟값을 사용합니다. 시가·종가는 거래량이 있는 NXT를 우선하며 두 시장이 있으면 `closeMethod:"nxt-preferred"`입니다. 체결 시각과 수정주가 일치가 검증되지 않았으므로 공식 통합/SOR 일봉으로 설명하거나 정밀 체결 백테스트에 그대로 사용하지 마세요. NXT가 없는 날짜는 KRX만 포함합니다. 원본 두 시장의 조회가 모두 완료되기 전에는 통합 결과가 준비되지 않을 수 있습니다.
- 과거 응답은 `adjustment:"unverified"`, `tradeValue:null`입니다. 종가×거래량을 실제 거래대금으로 대체하지 마세요. 당일 원시가격과 과거 수정주가를 자동 연결하지 마세요. `quality:"provider-inconsistent"`인 행은 OHLC 범위가 어긋나므로 정밀 분석에서 제외하거나 원본을 검증합니다.
- `today`는 오늘의 진행 중 일봉입니다. 코드 생략 시 전 종목, 기본 최대 20000행. KRX·KRX_NXT가 각각 반환되어 같은 종목이 두 행일 수 있으므로 둘을 더하지 마세요. `--series KRX_NXT`는 통합 정보가 제공된 종목만 반환하며 KRX로 대체하지 않습니다. 기본 응답에서 통합 행이 없으면 KRX만 존재합니다.
- 통합 시가·고가·저가·거래량·거래대금은 네이버 `integratedPriceInfo` 값입니다. 통합 객체에는 종가가 없어 `closeMethod:"latest-venue"`는 날짜가 맞는 KRX/NXT 중 시세 시각이 더 늦은 가격을 사용한 값입니다. 확정 통합 종가로 단정하지 마세요. 모두 `provisional:true`, `adjustment:"unadjusted"`입니다. `quoteAt`을 현재 시간과 비교해 지연 여부를 알립니다.
- `observed`는 앱이 수집해 남긴 이전 날짜의 마지막 스냅샷입니다. 앱을 장중에 끄면 종가·최종 거래대금이 아닐 수 있어 계속 `provisional:true`로 남습니다. 백필된 확정 차트 일봉으로 취급하지 마세요. 앱 설치 전 통합 거래대금은 이 명령으로 복원되지 않습니다.
- 설정 → 종목 정보 끄기는 시세와 과거 일봉 다운로드를 함께 중단합니다. 기존 일봉 저장분은 보존됩니다. 최초 수집은 종목별 저장 완료부터 이어받고, 이후 누락 기간과 최근 7일 정정 확인 구간만 요청합니다. 가격 수정이 감지되면 해당 종목 전체를 다시 맞춥니다.

## 입력 규칙

- API ID 호출은 공식 입력·출력 필드명을 보존하며 날짜·거래소·필터 기본값을 주입하지 않습니다. 공식 입력 필드의 `_`를 `-`로 바꾼 옵션을 사용합니다. `--body` JSON에는 원본 필드명을 쓰며 개별 필드 옵션과 섞지 않습니다.
- 기본 입력은 문자열입니다. 숫자 코드 `000`, `001`, `005930`의 앞자리 0을 보존합니다. JSON 객체 배열 필드는 `--body`에 원본 구조를 넣거나 해당 옵션에 JSON 배열 문자열을 전달합니다.
- 거래소 값은 TR마다 다릅니다. `ka10075/ka10076/ka10085`는 `stex_tp=0`, 일반 순위 API는 `stex_tp=3`이 통합입니다. 코드 접미사를 지원하는 API에서만 KRX 기본 코드, NXT `_NX`, 통합 `_AL`을 사용합니다.
- `ka10131 dt=0`은 시작·종료일자가 필요합니다. `ka10038`은 기간 `dt` 또는 시작·종료일자를 선택하며 날짜 범위 조회에서는 `dt`를 생략하거나 빈 문자열로 둡니다. `ka10042 qry_dt_tp=1`은 시작·종료일자, `qry_dt_tp=0`은 기간 `dt`를 사용합니다.
- `ka10075 all_stk_tp=1`과 `ka10076 qry_tp=1`은 종목코드도 지정합니다. 일별·기간 손익의 날짜는 사용자가 요청한 날짜를 사용합니다.
- `ka10095`는 최대 100개의 종목코드를 `|`로 구분합니다. `ka10103`은 `input_list` JSON 객체 배열입니다. 영문자가 섞인 주식코드와 9자리 금현물 코드도 있으므로 모든 입력에 6자리 숫자 규칙을 적용하지 마세요.
- 수정주가·봉 주기·정규장 여부는 해당 차트 TR의 필드를 따릅니다. KRX 전용 TR에 통합 접미사를 붙이거나 수정주가를 임의로 선택하지 마세요.

```sh
ats api call ka10032 --body '{"mrkt_tp":"000","mang_stk_incls":"0","stex_tp":"3"}' --json
ats api call ka10080 --stk-cd 005930_AL --tic-scope 3 --upd-stkpc-tp 0 --json
ats api call ka10095 --stk-cd '005930_AL|000660_AL' --json
ats api call ka10103 --body '{"input_list":[{"stk_cd":"005930"},{"stk_cd":"000660"}]}' --json
ats api call ka50100 --stk-cd M04020000 --json
```

## 응답과 단위

성공은 `ok:true`, 오류는 `ok:false`, `error.code`, `error.message`와 종료 코드 1입니다.

**설정 → 매매원칙**에서 지정한 범위를 벗어난 새 주문과 매수 정정은 `SYMBOL_NOT_ALLOWED`, 매수 가능 시간 밖의 매수·매수 정정은 `BUY_OUTSIDE_WINDOW`로 거절됩니다. 준비된 종목은 사용자가 해당 종목의 당일 매수 조건을 명시적으로 끈 경우를 제외하고 **설정 → 준비된 종목 → 당일 매수 조건**에 입력한 두 최소값을 모두 충족해야 합니다. 미설정·미충족이면 `READY_BUY_REQUIRED`, 자료 대기 중이면 `READY_BUY_PENDING`으로 현금·신용 매수와 매수 정정을 차단합니다. 당일 매수 조건은 매도·취소에 적용하지 않습니다. 거절 사유를 사용자에게 알리고 설정 변경 또는 우회 주문을 시도하지 마세요.

피라미딩 전략을 켜면 주식 매수(현금·신용, 정정 포함) 한 건의 금액이 추정자산(ka01690 `day_stk_asst`)의 설정 비율을 넘지 못합니다. 넘으면 `BUY_LIMIT_EXCEEDED`(메시지에 1회 최대 금액과 최대 수량 포함), 한도를 계산할 수 없으면 `BUY_LIMIT_UNAVAILABLE`로 주문을 보내지 않고 거절합니다. 시장가 매수는 네이버 시세 캐시 가격으로 금액을 계산합니다. 한도를 피하려고 주문을 쪼개거나 다른 경로로 재시도하지 말고, 사용자에게 한도와 가능한 수량을 알립니다. 성공 응답의 `data`는 원본 필드명과 문자열 값을 보존합니다. 조회 결과를 설명할 때 `source`, `mode`, `fetchedAt`과 제공되는 데이터 기준 시각을 함께 확인합니다.

- 금액·수량·비율의 단위를 명세에서 확인하고 임의로 스케일링하지 마세요. `daily-returns`의 `tot_prft_rt`/`prft_rt`는 이미 백분율 문자열입니다. `stock info.mac`은 억원, 가격 필드는 원입니다. PER·ROE는 제공업체 데이터로 최신 실적 반영이 늦을 수 있습니다.
- `ka00190`·`ka04196`의 금액은 백만원, `ka90009 amt_qty_tp=1`은 천만원, `amt_qty_tp=2`는 천주입니다. 단위가 불명확하면 원문 값을 보존하고 불명확함을 알립니다.
- 빈값·누락은 0이 아닙니다. 가격의 방향 부호와 절댓값을 구분합니다. 실현손익과 평가손익·수익률, 시장 순위와 계좌 내역을 구분합니다.
- `stock info/orderbook`은 요청 시점 스냅샷이며 스트리밍이 아닙니다. `bid_req_base_tm`은 날짜 없는 한국 시각이므로 날짜를 추정하거나 장 종료 후 호가를 실시간으로 표현하지 마세요.
- 계좌번호는 `ka00001`로 조회하되 사용자가 요청한 경우 필요한 범위로만 표시합니다. 오류 후 값을 지어내지 마세요.

## 연속조회

기본은 한 페이지입니다. `pagination.hasMore=true`면 전체 결과로 단정하지 마세요. 같은 TR·조회 조건에 `--next-key <pagination.nextKey>`를 붙이면 다음 페이지를 조회합니다.
`--all`은 목록 API의 모든 페이지를 합쳐 `pagination.complete=true`로 반환합니다. 단건 API에 `--all`, 또는 `--all`과 `--next-key`를 함께 사용할 수 없습니다. 연속조회 실패·키 반복·전체 시간 초과 시 일부 행을 완성된 결과로 취급하지 마세요.

```sh
ats api call ka10073 --stk-cd 005930 --strt-dt 20261101 --end-dt 20261110 --all --json
```

## 오류와 실행 승인

- `INVALID_INPUT`: `describe`로 입력을 확인해 수정합니다. `NOT_CONFIGURED`: ATS 설정 → 증권사에서 연결하도록 안내합니다. `BUSY`: 앱 대기열이 가득 찬 상태입니다.
- 조회 엔진은 TR별 유량을 관리하고 HTTP 429·키움 코드 5·일시적 서버/네트워크 오류를 제한된 횟수로 재시도합니다. `TIMEOUT`은 대기·재시도 전체 한도, `REQUEST_TIMEOUT`은 HTTP 응답 한도, `CLI_TIMEOUT`은 앱 응답 대기 한도 초과입니다. 실패한 명령을 무한 반복하지 마세요.
- 데이터 조회·확인된 주문은 인증된 로컬 앱 서버에 접속합니다. Codex의 읽기 전용·네트워크 차단 샌드박스에서는 **첫 실행 전** 실행 도구의 `sandbox_permissions: "require_escalated"`와 정확한 명령의 짧은 사유로 승인을 요청합니다. 차단 여부를 시험하려고 먼저 실행하지 마세요. 로컬 명세 조회·주문 미리보기에는 로컬 서버 접속이 필요 없습니다. 다른 에이전트는 지원하는 명령 승인 방식을 사용합니다.
- 앱의 수동·자동 도구 승인 설정을 따릅니다. 실행 승인이 불가능하거나 거절되면 중단하고 제한을 설명합니다. 같은 차단 명령 재실행, 전역 권한 변경, 무제한 네트워크·파일 접근 활성화, 원시 HTTP·인증 파일 접근으로 우회하지 마세요.
- `SANDBOX_BLOCKED`는 실행 권한 차단, `APP_UNREACHABLE`은 앱 연결 실패입니다. 연결 실패만으로 권한 차단이라고 단정하지 마세요. 필요하면 `ats --help`로 지원 명령을 확인합니다.

## 테마 조회

인포스탁 테마는 `ka10106`의 `list[].code`·`name`으로 찾고 반환된 문자열 코드를 `ka10107.code` 또는 `ka06550.thema_grp_cd`에 전달합니다. 앞자리 0을 보존하며 예시 `064`를 임의로 선택하지 마세요.
`ka10107`의 구성종목 필드는 `list[].stk_cd`입니다. 포털 출력표의 `code` 표기와 다르며 영문자가 섞인 6자리 코드도 있습니다. 원본 응답을 바꾸지 않습니다.
`ka06550`·`ka90001`의 `date_tp`는 YYYYMMDD가 아닌 1~99일 기간입니다. 전자는 선택, 후자는 필수입니다. `ka90001 qry_tp=2`에는 `stk_cd`가 필요합니다. 삭제 예정인 `thema_nm`에 이름 검색을 의존하지 마세요. 인포스탁 코드와 `ka90001`의 테마그룹 코드가 같다고 가정하지 마세요.
`ka06550 trde_prica`는 백만원, `mac`은 억원입니다.

```sh
ats api call ka10106 --all --json
ats api call ka10107 --code 064 --json
ats api call ka06550 --thema-grp-cd 064 --date-tp 10 --stex-tp 3 --json
ats api call ka90001 --qry-tp 2 --stk-cd 005930 --date-tp 10 --flu-pl-amt-tp 1 --stex-tp 3 --all --json
```

## 주식·신용·금현물 주문

주문·정정·취소 TR은 `api call`에서 실행할 수 없습니다. `api order`는 확인 옵션 없이 실행하면 로컬 미리보기만 반환합니다. 예시는 주문 권한을 부여하지 않습니다.

1. 아래 목록에서 주문 TR을 선택하고 `describe`로 계약을 확인합니다. 사용자가 지시한 종목, 매수·매도, 현금·신용·금현물, 거래소, 가격·주문 유형, 수량, 원주문이 맞는지 확인합니다. 신용 구분·융자일을 지어내거나 현금 주문을 신용 주문으로 바꾸지 마세요.
2. 미리보기의 `preview:true`, `confirmed:false`, 정규화한 `body`, `requestId` UUID를 확인합니다. 실제 제출은 **같은 본문·미리보기 UUID**에 `--request-id <UUID> --confirm`을 추가하며 앱의 승인 정책을 따릅니다.
3. 같은 UUID와 같은 본문은 UI와 공유하는 저장 기록으로 중복 전송을 막습니다. 다른 본문에 사용한 UUID는 거부합니다. 주문·정정·취소는 네트워크·토큰·유량 오류에도 자동 재전송하지 않습니다.
4. `receipt.status=accepted`는 접수이며 체결 완료가 아닙니다. `rejected`는 거절, `unknown`은 접수 여부 불명입니다. 타임아웃·`unknown` 이후 새 UUID로 다시 주문하지 마세요. 같은 UUID로 저장 결과를 복구하고 미체결·체결 내역을 확인합니다.

신용 매도 `crd_deal_tp=33`에는 `crd_loan_dt`가 필수입니다. 금현물에는 `M04020000`/`M04020100` 같은 금 코드를 사용합니다.
정정·취소는 전송 전 원주문·종목·거래소·잔량을 재조회합니다. `mdfy_qty=0`·`cncl_qty=0`은 잔량 전체이므로 해당 의미를 명시합니다. 지정가는 양수 가격, 매수·매도는 양수 수량이 필요합니다. `trde_tp=0`(주식 보통)과 `00`(금현물 보통)을 구분합니다.

```sh
# 로컬 미리보기
ats api order kt10000 --dmst-stex-tp KRX --stk-cd 005930 --ord-qty 1 --ord-uv 71000 --trde-tp 0 --json
# 사용자 지시 확인 후 같은 본문과 실제 미리보기 UUID로 제출
ats api order kt10000 --dmst-stex-tp KRX --stk-cd 005930 --ord-qty 1 --ord-uv 71000 --trde-tp 0 --request-id '<미리보기 UUID>' --confirm --json
```

<!-- ats-api-index:start -->
## 지원 API 목록

총 145개: 조회 133개, 주문·정정·취소 12개. 목록은 CLI 명세에서 자동 생성합니다. 입력·출력은 선택한 API의 `describe`로 확인하고, 추가 설명이 필요할 때만 `references/<API ID>.md`를 읽습니다.

### 계좌

```text
ka00001 계좌번호조회
ka01690 일별잔고수익률
ka10072 일자별종목별실현손익요청_일자
ka10073 일자별종목별실현손익요청_기간
ka10074 일자별실현손익요청
ka10075 미체결요청
ka10076 체결요청
ka10077 당일실현손익상세요청
ka10085 계좌수익률요청
ka10088 미체결 분할주문 상세
ka10170 당일매매일지요청
```

### 기관/외국인

```text
ka10008 주식외국인종목별매매동향
ka10131 기관외국인연속매매현황요청
```

### 순위정보

```text
ka00190 대량체결상위
ka00196 체결금액대별매매비중
ka04196 수익률상위고객매매상세
ka10020 호가잔량상위요청
ka10021 호가잔량급증요청
ka10022 잔량율급증요청
ka10023 거래량급증요청
ka10027 전일대비등락률상위요청
ka10029 예상체결등락률상위요청
ka10030 당일거래량상위요청
ka10031 전일거래량상위요청
ka10032 거래대금상위요청
ka10033 신용비율상위요청
ka10034 외인기간별매매상위요청
ka10035 외인연속순매매상위요청
ka10036 외인한도소진율증가상위
ka10037 외국계창구매매상위요청
ka10038 종목별증권사순위요청
ka10039 증권사별매매상위요청
ka10040 당일주요거래원요청
ka10042 순매수거래원순위요청
ka10053 당일상위이탈원요청
ka10062 동일순매매순위요청
ka10065 장중투자자별매매상위요청
ka11310 애프터마켓등락률상위
ka11370 KRX/NXT괴리율순위
ka90009 외국인기관매매상위요청
```

### 테마

```text
ka06550 인포스탁 섹터 구성종목 조회
ka10106 인포스탁 테마코드 리스트 조회
ka10107 인포스탁 테마상세 종목리스트 조회
ka90001 테마그룹별요청
```

### 시세

```text
ka10004 주식호가요청
ka10005 주식일주월시분요청
ka10006 주식시분요청
ka10007 시세표성정보요청
ka10011 신주인수권전체시세요청
ka10044 일별기관매매종목요청
ka10045 종목별기관매매추이요청
ka10046 체결강도추이시간별요청
ka10047 체결강도추이일별요청
ka10063 장중투자자별매매요청
ka10066 장마감후투자자별매매요청
ka10078 증권사별종목매매동향요청
ka10086 일별주가요청
ka50010 금현물체결추이
ka50012 금현물일별추이
ka50087 금현물예상체결
ka50100 금현물 시세정보
ka50101 금현물 호가
ka90005 프로그램매매추이요청 시간대별
ka90006 프로그램매매차익잔고추이요청
ka90007 프로그램매매누적추이요청
ka90008 종목시간별프로그램매매추이요청
ka90010 프로그램매매추이요청 일자별
ka90013 종목일별프로그램매매추이요청
```

### 신용주문

```text
kt10006 신용 매수주문
kt10007 신용 매도주문
kt10008 신용 정정주문
kt10009 신용 취소주문
```

### 업종

```text
ka10010 업종프로그램요청
ka10051 업종별투자자순매수요청
ka20001 업종현재가요청
ka20002 업종별주가요청
ka20003 전업종지수요청
ka20009 업종현재가일별요청
```

### 종목정보

```text
ka00198 실시간종목조회순위
ka10001 주식기본정보요청
ka10002 주식거래원요청
ka10003 체결정보요청
ka10013 신용매매동향요청
ka10015 일별거래상세요청
ka10016 신고저가요청
ka10017 상하한가요청
ka10018 고저가근접요청
ka10019 가격급등락요청
ka10024 거래량갱신요청
ka10025 매물대집중요청
ka10026 고저PER요청
ka10028 시가대비등락률요청
ka10043 거래원매물대분석요청
ka10052 거래원순간거래량요청
ka10054 변동성완화장치발동종목요청
ka10055 당일전일체결량요청
ka10058 투자자별일별매매종목요청
ka10059 종목별투자자기관별요청
ka10061 종목별투자자기관별합계요청
ka10084 당일전일체결요청
ka10095 지정종목 정보요청
ka10099 종목정보 리스트
ka10100 종목정보 조회
ka10101 업종코드 리스트
ka10102 회원사 리스트
ka10103 종목메모 조회
ka90003 프로그램순매수상위50요청
ka90004 종목별프로그램매매현황요청
kt20016 신용융자 가능종목요청
kt20017 신용융자 가능문의
```

### 주문

```text
kt10000 주식 매수주문
kt10001 주식 매도주문
kt10002 주식 정정주문
kt10003 주식 취소주문
kt50000 금현물 매수주문
kt50001 금현물 매도주문
kt50002 금현물 정정주문
kt50003 금현물 취소주문
```

### 차트

```text
ka10060 종목별투자자기관별차트요청
ka10064 장중투자자별매매차트요청
ka10079 주식틱차트조회요청
ka10080 주식분봉차트조회요청
ka10081 주식일봉차트조회요청
ka10082 주식주봉차트조회요청
ka10083 주식월봉차트조회요청
ka10094 주식년봉차트조회요청
ka11079 주식틱차트정규장조회요청
ka11080 주식분봉차트정규장조회요청
ka11081 주식일봉차트정규장조회요청
ka11082 주식주봉차트정규장조회요청
ka11083 주식월봉차트정규장조회요청
ka11094 주식년봉차트정규장조회요청
ka20004 업종틱차트조회요청
ka20005 업종분봉조회요청
ka20006 업종일봉조회요청
ka20007 업종주봉조회요청
ka20008 업종월봉조회요청
ka20019 업종년봉조회요청
ka50079 금현물틱차트조회요청
ka50080 금현물분봉차트조회요청
ka50081 금현물일봉차트조회요청
ka50082 금현물주봉차트조회요청
ka50083 금현물월봉차트조회요청
ka50091 금현물당일틱차트조회요청
ka50092 금현물당일분봉차트조회요청
```
<!-- ats-api-index:end -->
