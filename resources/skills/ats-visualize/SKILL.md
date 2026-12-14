---

name: ats-visualize
description: Render consistent shadcn dashboards, charts, interactive React tools and HTML diagrams inside ATS chat. Use for visual comparisons, trends, distributions or interactive explanations; ordinary prose and tables do not need this skill.
---

# ATS 채팅 시각화

ATS는 답변의 전용 코드 블록을 시각화로 렌더링한다. Codex와 Claude 모두 같은 규격을 사용한다.
파일을 만들거나 npm·서버·브라우저를 실행할 필요 없이 **답변 본문에 완성된 블록**을 출력한다.
일반 `html`·`json` 코드 블록은 실행되지 않는다. 아래 언어 이름을 정확히 사용한다.
블록은 최상위에 출력하고 닫는 코드 펜스를 반드시 포함한다. 생성 도중에는 실행되지 않는다.

## 선택 순서와 디자인

1. 지표·비교·뉴스 요약·대시보드: **ats-ui**를 기본으로 사용한다. 공통 shadcn 컴포넌트를 JSON으로 조합하며 디자인은 앱이 관리한다.
2. 차트 하나: **ats-chart**.
3. 입력·계산·시뮬레이션: **ats-react**. 동일한 컴포넌트와 Pretendard·색상·간격·라운드를 제공하는 격리 React 환경이다.
4. 특수 SVG/Canvas 등 위 방식으로 어려운 표현만 **ats-html**.

모든 화면은 앱의 라이트/다크 테마를 따른다. 과한 그라데이션·장식·중첩 카드·하드코딩된 배경색은 피한다. 작은 제목, 분명한 단위, 여백과 의미 색상으로 표현한다. 상승/긍정은 red, 하락/부정은 blue인 한국 시장 관례를 사용한다. 정보가 없으면 추측한 숫자로 채우지 않는다.

## 공통 UI: ats-ui

```ats-ui
{
  "version": 1,
  "title": "종목 비교 · 예시",
  "description": "실제 시세가 아닌 예시 데이터입니다.",
  "body": {
    "type": "stack",
    "children": [
      {"type": "grid", "columns": 2, "children": [
        {"type": "metric", "label": "거래대금", "value": "82억원", "detail": "3분봉 추정", "tone": "positive"},
        {"type": "metric", "label": "분석 상태", "value": "확인 필요", "detail": "뉴스 원문 검증 전"}
      ]},
      {"type": "tabs", "tabs": [
        {"label": "비교", "content": {"type": "table", "columns": [{"key": "name", "label": "종목"}, {"key": "amount", "label": "거래대금(억원)"}], "rows": [{"name": "종목 A", "amount": 58}, {"name": "종목 B", "amount": 82}]}},
        {"label": "해석", "content": {"type": "text", "text": "거래대금만으로 상승 원인을 확정할 수 없습니다."}}
      ]}
    ]
  }
}
```

필수 최상위 `{version:1,title,body}`, 선택 `description`. 아래 객체만 허용한다. 필수 필드 외 선택 필드는 `?`로 표시한다.

- `stack`: `{type,children}` 세로 배치.
- `grid`: `{type,columns?:1|2|3|4,children}` 좁은 화면에서 자동 줄바꿈.
- `card`: `{type,title?,description?,children}`.
- `text`: `{type,text,tone?}` 일반 텍스트. Markdown/HTML 해석 없음.
- `metric`: `{type,label,value,detail?,tone?}` value는 단위를 포함한 문자열.
- `badge`: `{type,text,tone?}`. tone은 `default|muted|positive|negative`.
- `tabs`: `{type,tabs:[{label,content:노드}]}` 최대 8탭.
- `table`: `{type,columns:[{key,label}],rows:[{열key:값}]}` 최대 12열·500행. 검색과 정렬을 앱이 제공한다. key는 영문자로 시작하는 영문·숫자·밑줄 64자 이내, constructor/prototype 금지. 모든 행에 모든 열의 값(문자열·유한 숫자·null)을 넣는다.
- `chart`: `{type,spec:아래 ats-chart 객체}`.
- `sources`: `{type,items:[{title,url,description?}]}` HTTP/HTTPS 링크 최대 30개. 오른쪽 웹 패널에서 열린다.
- `separator`: `{type}`.

각 문자열 최대 4,000자, children 1~50개, 전체 150노드·깊이 10·500,000자 이내. 임의 props, className, style, 이벤트, 스크립트는 금지한다. 지원되지 않는 동작이 필요하면 ats-react를 사용한다.

## 표준 차트: ats-chart

shadcn/ui + Recharts 기반의 6개 차트 계열 전체를 지원한다.
`area`, `bar`, `line`, `pie`, `radar`, `radial` 중 선택한다.
도넛은 `pie` + `donut: true`, 누적 영역/막대는 `stacked: true`, 가로 막대는 `horizontal: true`다.
계열 토글, 툴팁, 원본 데이터 표, 코드 보기, 우측 확대는 앱에서 제공한다.

```ats-chart
{
  "version": 1,
  "type": "bar",
  "title": "거래대금 비교 · 예시 데이터",
  "description": "실제 시세가 아닌 형식 설명용 데이터입니다.",
  "xKey": "name",
  "series": [{"key": "amount", "label": "거래대금", "color": "#3b82f6"}],
  "data": [{"name": "종목 A", "amount": 58}, {"name": "종목 B", "amount": 82}],
  "unit": "억원",
  "labels": true,
  "source": "예시 데이터"
}
```

### 입력 계약

- 필수: `version: 1`, `type`, `title`, `xKey`, `series`, `data`.
- `title`: 1~300자. `description`, `unit`, `source`, `sourceUrl`: 선택, 각각 최대 2,000자.
- `xKey`: 항목/시간 레이블의 필드명. 계열 `key`도 영문자로 시작하는 영문·숫자·밑줄 64자 이내. `constructor`, `prototype`, `__proto__`, `fill`은 예약어이므로 금지.
- `series`: 1~12개, 각 `{key, label, color?}`. `label` 최대 100자, `color`는 선택이며 `#RRGGBB`만 허용한다. 키는 중복 없이 사용한다.
- `data`: 1~2,000행. 각 행은 `xKey` 값(문자열 또는 숫자)과 **모든** 계열의 값(유한 숫자 또는 `null`)을 포함한다. 쉼표·단위를 붙인 문자열을 수치로 쓰지 않는다. 결측은 0이 아닌 `null`로 유지한다.
- 행 최대 30필드, 문자열 값 최대 500자, 블록 전체 최대 500,000문자. 큰 데이터는 집계/다운샘플링하고 그 사실을 표시한다.
- `pie`, `radial`: 계열 **1개**, 최대 50행, 음수 금지. 행별 항목을 색상으로 구분한다.
- `stacked`: 누적 막대/영역. `horizontal`: 선/막대/영역의 가로 배치. `donut`: 파이의 가운데 비우기.
- `labels`: 값 표시, `dots`: 선/영역/레이더 점 표시. `grid`, `legend`: 기본 true, 필요시 false.
- `curve`: 선/영역의 `linear`, `monotone`(기본), `step`.
- `sourceUrl`: HTTP/HTTPS만. 클릭하면 앱 오른쪽 웹 패널에서 열린다.
- JSON만 넣는다. JSX, 함수, 주석, 임의 Recharts props 또는 CDN 링크를 넣지 않는다.
- 정적 조회 데이터는 조회 시각·시장(KRX/NXT/SOR)·단위·출처를 설명한다. 계산/추정치는 실제 거래대금과 구별한다. 지원하지 않는 차트나 복잡한 UI는 아래 React 규격을 사용한다.

## 자유 React 시각화: ats-react

`function App()`을 정의한다. import/export, CDN, npm 설치는 사용하지 않는다. 앱이 JSX를 변환해 격리 프레임에서 실행한다. JavaScript + JSX만 지원하며 TypeScript 문법은 제외한다.

```ats-react
function App() {
  const [quantity, setQuantity] = useState(10);
  return <Card>
    <CardHeader><CardTitle>수량별 금액 · 예시</CardTitle><CardDescription>예시 가격 100,000원 기준, 주문 기능이 아닙니다.</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      <label id="quantity-label">수량 {quantity}주</label>
      <Slider aria-labelledby="quantity-label" min={1} max={100} step={1} value={[quantity]} onValueChange={value => setQuantity(Array.isArray(value) ? value[0] : value)} />
      <MetricCard label="예상 금액" value={(quantity * 100000).toLocaleString('ko-KR') + '원'} />
      <Button variant="secondary" onClick={() => setQuantity(10)}>초기화</Button>
    </CardContent>
  </Card>;
}
```

미리 제공되는 바인딩(별도 import 금지):

- `React`, `useState`, `useEffect`, `useMemo`, `useRef`, `useCallback`, `useReducer`.
- `Button`(variant: default/secondary/outline/ghost/destructive/link, size: default/sm/lg/icon), `Badge`, `Input`, `Textarea`, `Slider`, `Switch`, `Separator`.
- `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`, `CardAction`.
- `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent`: `defaultValue="tab1"`, Trigger/Content의 `value="tab1"`을 맞춘다. 제어형은 `value`/`onValueChange`.
- `Table`, `TableHeader`, `TableBody`, `TableFooter`, `TableHead`, `TableRow`, `TableCell`, `TableCaption`.
- `NativeSelect`, `NativeSelectOption`, `NativeSelectOptGroup`.
- `MetricCard({label,value,detail?,tone?})`, `DashboardGrid({columns?,children})`, `StatusBadge({tone?,children})`.
- `DataTable({columns,rows})`: 위 table 규격, 검색·정렬 포함.
- `SourceList({items})`: 위 sources 규격.
- `Chart({spec})`: 위 ats-chart 규격, 6개 차트 계열.

Input/Textarea/NativeSelect는 `value`와 `onChange(event)`를 사용한다. Switch는 `checked`와 `onCheckedChange(boolean)`. Slider는 `value={[number]}`와 `onValueChange(number | number[])`를 사용한다. 모든 컨트롤에는 레이블을 제공한다.

Tailwind는 **미리 빌드된 유틸리티 범위**를 지원한다. 임의 값(`w-[357px]`), 임의 플러그인 또는 모든 클래스 조합을 생성하지 않는다.

- `flex`, `grid`, `block`, `hidden`, `flex-col`, `flex-row`, `flex-wrap`, `items-center`, `justify-between`, `w-full`, `min-w-0`, `overflow-auto`.
- `grid-cols-1`~`grid-cols-4` 및 `sm:`, `md:`, `lg:` 변형. 유연한 카드 배치는 DashboardGrid 권장.
- `p/px/py/m/mx/my/gap/space-y` 등의 간격: 0,1,2,3,4,5,6,8,10,12,16,20,24.
- `text-xs/sm/base/lg/xl/2xl/3xl/4xl`, `font-normal/medium/semibold/bold`, `tabular-nums`, `text-center`.
- `bg-background/card/muted/primary/secondary`, `text-foreground/muted-foreground/primary/destructive`, `border-border`, `rounded-md/lg/xl/2xl`, `border`, `shadow-sm` 등 의미 토큰 사용.

최대 150,000자. 프리뷰 높이 420px, 필요시 내부 스크롤/오른쪽 확대를 사용한다. 테마 변경은 상태를 유지하지만 채팅 전환·재실행·확대 시에는 별도 인스턴스로 초기화될 수 있다. 렌더 중 무한 루프, 지나친 애니메이션, 무제한 데이터/DOM 생성 금지.
네트워크·파일·Electron/IPC·계좌/주문 API는 제공하지 않는다. 데이터는 미리 조회해 내장하고 실제 주문 버튼을 생성하지 않는다. 외부 링크는 SourceList 또는 일반 HTTP/HTTPS 앵커로 제공하면 오른쪽 웹 패널에서 열린다.

## 자유 시각화: ats-html

계산기, 시뮬레이션, SVG/Canvas 차트, 대시보드, 인터랙티브 설명은 자급식 HTML/CSS/JavaScript로 작성한다.
이 블록에서는 JSX를 사용하지 않는다. React UI는 ats-react로 출력한다.

```ats-html
<style>
  .demo { font: inherit; padding: 12px; }
  .demo input { width: 100%; accent-color: #3b82f6; }
</style>
<section class="demo">
  <h2>수량별 금액 · 예시</h2>
  <label for="quantity">수량 <output id="count">10</output>주</label>
  <input id="quantity" type="range" min="1" max="100" value="10">
  <p>예상 금액: <output id="amount">1,000,000</output>원</p>
</section>
<script>
  document.querySelector('#quantity').addEventListener('input', (event) => {
    const quantity = Number(event.target.value);
    document.querySelector('#count').textContent = quantity;
    document.querySelector('#amount').textContent = (quantity * 100000).toLocaleString('ko-KR');
  });
</script>
```

- HTML fragment를 권장한다. 최대 500,000문자, 화면 너비에 반응하도록 만들고 기본 프리뷰 높이 420px을 고려한다.
- 내부 CSS, inline JS, SVG, Canvas, data 이미지/폰트는 가능하다. 앱이 Pretendard와 공통 Tailwind CSS, 다크/라이트 색상 환경을 제공한다. `var(--background)`, `var(--foreground)`, `var(--muted)` 등 공통 토큰을 우선 사용한다. `prefers-color-scheme` 또는 CSS `light-dark()`로 맞춘다.
- 외부 CDN, import, fetch/XHR/WebSocket, 서버, iframe, 워커, 폼 전송, 파일/계좌/주문 API 접근은 지원하지 않는다. 필요한 데이터는 미리 조회한 뒤 블록에 내장한다.
- 주문 실행 버튼이나 실제 주문이 된 것처럼 보이는 UI를 생성하지 않는다. 실제 주문은 기존 ATS 승인/CLI 경로만 사용한다.
- 폼 컨트롤은 레이블, 버튼은 실제 동작을 제공한다. 외부 자료 링크는 일반 HTTP/HTTPS 앵커 또는 블록 바깥 Markdown 링크로 제공한다.
- 무한 루프, 무제한 애니메이션, 과도한 DOM을 피한다. 앱은 코드 확인, 다시 실행, 실행 중지, 우측 확대를 제공한다. 실행 중지는 프레임을 해제하며 다시 실행하면 처음부터 시작한다.
- 시각화 코드는 대화에 저장되어 다시 열 수 있지만, 입력/슬라이더의 실행 상태는 다시 열면 초기화된다. 실시간 연동이라고 표현하지 않는다.

출력 후 핵심 해석과 데이터의 한계를 짧게 덧붙인다. 사용자가 코드 설명을 요청하지 않으면 내부 규격을 설명할 필요는 없다.
