import catalog from './kiwoom-apis.json' with { type: 'json' }

const definitions = new Map(catalog.apis.map((api) => [api.apiId, api]))
const categories = {
  account: 'account',
  institution: 'institution',
  rank: 'rank',
  market: 'market',
  stock: 'stock',
  sector: 'sector',
  chart: 'chart',
  theme: 'theme',
  테마: 'theme',
  order: 'order',
  'credit-order': 'credit-order',
  시세: 'market',
  종목정보: 'stock',
  업종: 'sector',
  차트: 'chart',
  주문: 'order',
  신용주문: 'credit-order',
  계좌: 'account',
  '기관/외국인': 'institution',
  순위정보: 'rank',
}
const invalid = (message) => Object.assign(new Error(message), { code: 'INVALID_INPUT' })
const hasControl = (value) =>
  [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)

export function getApiDefinition(apiId) {
  if (typeof apiId !== 'string' || !definitions.has(apiId.toLowerCase()))
    throw invalid('지원하지 않는 API입니다. ats api list 또는 ats api search로 확인하세요.')
  return definitions.get(apiId.toLowerCase())
}

export function isOrderApi(apiId) {
  return definitions.get(apiId)?.readOnly === false
}

export function listApis(search = '', category) {
  if (category && !Object.hasOwn(categories, category))
    throw invalid(
      '--category는 account, institution, rank, market, stock, sector, chart, theme, order, credit-order 중 하나입니다.',
    )
  const term = search.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
  return catalog.apis
    .filter(
      (api) =>
        (!category || api.category === categories[category]) &&
        `${api.apiId}${api.name}${api.categoryName}`
          .replace(/\s+/g, '')
          .toLowerCase()
          .includes(term),
    )
    .map(({ apiId, name, category, categoryName, readOnly }) => ({
      apiId,
      name,
      category,
      categoryName,
      readOnly,
    }))
}

function validDate(value) {
  if (!/^\d{8}$/.test(value)) return false
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
  const date = new Date(`${iso}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso
}

export function validateApiBody(api, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw invalid('API body는 JSON 객체여야 합니다.')
  const known = new Set(api.request.map((field) => field.name))
  if (Object.keys(value).some((key) => !known.has(key)))
    throw invalid('공식 명세에 없는 입력 필드가 있습니다. ats api describe로 확인하세요.')
  const body = {}
  for (const field of api.request) {
    const item = Object.hasOwn(value, field.name) ? value[field.name] : undefined
    if (field.required && (item === undefined || item === ''))
      throw invalid(`필수 입력: ${field.name} (${field.flag})`)
    if (item === undefined) continue
    if (field.type === 'array') {
      if (!Array.isArray(item) || item.length > field.maxItems)
        throw invalid(`${field.name}: 최대 ${field.maxItems}개 JSON 객체 배열을 사용하세요.`)
      body[field.name] = item.map((row) =>
        validateApiBody({ apiId: '', request: field.items }, row),
      )
      continue
    }
    if (typeof item !== 'string' || item.length > field.maxLength || hasControl(item))
      throw invalid(
        `${field.name}: ${field.maxLength}자 이내 문자열로 입력하세요. 숫자 코드도 문자열입니다.`,
      )
    if (item) {
      if (field.choices && !field.choices.includes(item))
        throw invalid(`${field.name}: 허용값 ${field.choices.join(', ')}`)
      if (field.format === 'date' && !validDate(item))
        throw invalid(`${field.name}: 올바른 YYYYMMDD 날짜를 입력하세요.`)
      if (
        field.format === 'day-count' &&
        (!/^\d{1,2}$/.test(item) || Number(item) < 1 || Number(item) > 99)
      )
        throw invalid(`${field.name}: 1~99일 정수 문자열을 입력하세요.`)
      if (field.format === 'symbol' && !/^[a-z0-9]{6}$/i.test(item))
        throw invalid(`${field.name}: 6자리 종목코드를 입력하세요.`)
      if (field.format === 'exchange-symbol' && !/^[a-z0-9]{6}(?:_NX|_AL)?$/i.test(item))
        throw invalid(`${field.name}: 6자리 코드 또는 _NX/_AL 접미사를 사용하세요.`)
      if (field.format === 'gold-symbol' && !/^M\d{8}$/i.test(item))
        throw invalid(`${field.name}: M04020000 등 금현물 종목코드를 사용하세요.`)
      if (
        field.format === 'symbol-list' &&
        (item.split('|').length > 100 ||
          item.split('|').some((code) => !/^[a-z0-9]{6}(?:_NX|_AL)?$/i.test(code)))
      )
        throw invalid(`${field.name}: 최대 100개 종목코드를 |로 구분하세요.`)
      if (field.format === 'order-number' && !/^\d+$/.test(item))
        throw invalid(`${field.name}: 주문번호는 숫자 문자열입니다.`)
    }
    body[field.name] = field.format?.includes('symbol') ? item.toUpperCase() : item
  }
  const requireFields = (...names) => {
    for (const name of names)
      if (!body[name]) throw invalid(`현재 조회 조건에는 ${name} 입력이 필요합니다.`)
  }
  if (
    (api.apiId === 'ka10075' && body.all_stk_tp === '1') ||
    (api.apiId === 'ka10076' && body.qry_tp === '1')
  )
    requireFields('stk_cd')
  if (api.apiId === 'ka10131' && body.dt === '0') requireFields('strt_dt', 'end_dt')
  if (api.apiId === 'ka90001' && body.qry_tp === '2') requireFields('stk_cd')
  if (api.apiId === 'ka10023' && body.tm_tp === '1') requireFields('tm')
  if (api.apiId === 'ka10038') {
    if (body.dt && (body.strt_dt || body.end_dt))
      throw invalid('ka10038은 기간 dt와 시작·종료일자 중 하나만 지정하세요.')
    if (!body.dt) requireFields('strt_dt', 'end_dt')
  }
  if (api.apiId === 'ka10042') {
    if (body.qry_dt_tp === '1') requireFields('strt_dt', 'end_dt')
    else requireFields('dt')
  }
  for (const [start, end] of [
    ['strt_dt', 'end_dt'],
    ['st_dt', 'ed_dt'],
  ])
    if (body[start] && body[end] && body[start] > body[end])
      throw invalid(`${start}는 ${end} 이후일 수 없습니다.`)
  if (
    api.apiId === 'ka10031' &&
    (Number(body.rank_strt) > Number(body.rank_end) ||
      !/^\d{1,3}$/.test(body.rank_strt) ||
      !/^\d{1,3}$/.test(body.rank_end) ||
      Number(body.rank_end) > 100)
  )
    throw invalid('순위 범위는 0~100이며 시작 순위는 끝 순위 이하여야 합니다.')
  if (api.readOnly === false) {
    for (const name of [
      'ord_qty',
      'mdfy_qty',
      'cncl_qty',
      'ord_uv',
      'mdfy_uv',
      'cond_uv',
      'mdfy_cond_uv',
    ])
      if (body[name] && !/^\d{1,12}$/.test(body[name]))
        throw invalid(`${name}: 12자리 이내 정수 문자열을 사용하세요.`)
    if (body.dmst_stex_tp && !['KRX', 'NXT', 'SOR'].includes(body.dmst_stex_tp))
      throw invalid('dmst_stex_tp는 KRX, NXT, SOR 중 하나입니다.')
    if (['buy', 'sell'].includes(api.action) && (!body.ord_qty || BigInt(body.ord_qty) <= 0n))
      throw invalid('ord_qty는 양수여야 합니다.')
    const limitTypes =
      api.asset === 'gold' ? ['00', '10', '20'] : ['0', '5', '10', '20', '28', '40']
    if (
      (limitTypes.includes(body.trde_tp) || api.action === 'modify') &&
      BigInt(body.mdfy_uv || body.ord_uv || '0') <= 0n
    )
      throw invalid('지정가 주문·정정에는 양수 가격이 필요합니다.')
    if (body.trde_tp === '28' && BigInt(body.cond_uv || '0') <= 0n)
      throw invalid('스톱지정가에는 cond_uv가 필요합니다.')
    if (body.crd_deal_tp === '33') requireFields('crd_loan_dt')
    if (body.orig_ord_no && BigInt(body.orig_ord_no) <= 0n)
      throw invalid('유효한 원주문번호가 필요합니다.')
  }
  return body
}

export function parseApiCall(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !['type', 'apiId', 'body', 'all', 'nextKey'].includes(key))
  )
    throw invalid('API 조회 요청 형식이 올바르지 않습니다.')
  const api = getApiDefinition(value.apiId)
  if (!api.readOnly) throw invalid('주문 API는 ats api order와 명시적 실행 확인을 사용하세요.')
  if (value.all !== undefined && typeof value.all !== 'boolean')
    throw invalid('all은 boolean이어야 합니다.')
  if (value.all && !api.listKey) throw invalid('단건 API에는 --all을 사용할 수 없습니다.')
  if (
    value.nextKey !== undefined &&
    (typeof value.nextKey !== 'string' ||
      !value.nextKey.length ||
      value.nextKey.length > 50 ||
      hasControl(value.nextKey))
  )
    throw invalid('연속조회 키는 1~50자 문자열입니다.')
  if (value.all && value.nextKey) throw invalid('--all과 --next-key는 함께 사용할 수 없습니다.')
  return {
    type: 'api-call',
    apiId: api.apiId,
    body: validateApiBody(api, value.body === undefined ? {} : value.body),
    all: value.all ?? false,
    ...(value.nextKey ? { nextKey: value.nextKey } : {}),
  }
}

export function parseApiOrder(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => !['type', 'apiId', 'body', 'requestId', 'confirmed'].includes(key),
    )
  )
    throw invalid('주문 요청 형식이 올바르지 않습니다.')
  const api = getApiDefinition(value.apiId)
  if (value.type !== undefined && value.type !== 'api-order')
    throw invalid('주문 요청 type은 api-order여야 합니다.')
  if (api.readOnly) throw invalid('조회 API는 ats api call을 사용하세요.')
  if (value.confirmed !== true) throw invalid('주문 전 명시적인 실행 확인이 필요합니다.')
  if (
    typeof value.requestId !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value.requestId)
  )
    throw invalid('주문 requestId에는 UUID를 지정하세요.')
  return {
    type: 'api-order',
    apiId: api.apiId,
    body: validateApiBody(api, value.body ?? {}),
    requestId: value.requestId.toLowerCase(),
    confirmed: true,
  }
}

export const API_HELP = `ATS 키움 API

  ats api list [--category 분류] [--json]
  ats api search <이름·API ID> [--category 분류] [--json]
  ats api describe <API ID> [--json]
  ats api call <API ID> [--필드-이름 값 ... | --body '{"필드":"값"}'] [--all | --next-key 키] [--json]
  ats api order <주문 API ID> [--필드-이름 값 ... | --body '{"필드":"값"}'] [--request-id UUID] [--confirm] [--json]

list/search/describe는 로컬 명세를 읽으므로 앱 연결이 필요하지 않습니다.
call은 등록된 조회 API만 허용하며, 필수 입력·기본값·단위는 describe로 확인하세요.
필드 옵션은 원본 이름의 _를 -로 바꿉니다. 예: stex_tp → --stex-tp.
기본 값은 문자열이며 목록 입력은 JSON 배열입니다. --body와 개별 필드 옵션을 함께 사용하지 마세요.
기본은 한 페이지입니다. pagination.hasMore/nextKey로 다음 페이지를 확인하거나 --all을 사용하세요.
order는 기본적으로 로컬 미리보기입니다. 미리보기의 요청 ID와 --confirm을 함께 지정해야 실제 전송합니다.
주문·정정·취소는 자동 재전송하지 않습니다. 같은 주문의 재확인에는 같은 요청 ID를 사용하세요.
`

export function parseApiArgs(args) {
  const [command, ...rest] = args
  if (!command || ['--help', '-h'].includes(command)) return { help: API_HELP }
  if (!['list', 'search', 'describe', 'call', 'order'].includes(command))
    throw invalid('ats api list/search/describe/call/order 중 하나를 사용하세요.')
  const json = rest.includes('--json')
  if (rest.includes('--help') || rest.includes('-h')) {
    if (['describe', 'call', 'order'].includes(command) && rest[0] && !rest[0].startsWith('-'))
      return { local: getApiDefinition(rest[0]), json }
    return { help: API_HELP }
  }
  const positional = []
  const options = new Map()
  const booleans = new Set(['--json', '--all', '--confirm'])
  for (let index = 0; index < rest.length; index++) {
    const item = rest[index]
    if (!item.startsWith('--')) {
      positional.push(item)
      continue
    }
    if (options.has(item)) throw invalid(`중복 옵션: ${item}`)
    if (booleans.has(item)) {
      options.set(item, true)
      continue
    }
    const value = rest[++index]
    if (value === undefined || value.startsWith('--'))
      throw invalid(`옵션 값이 필요합니다: ${item}`)
    options.set(item, value)
  }
  if (!['call', 'order'].includes(command)) {
    const allowed = command === 'describe' ? ['--json'] : ['--json', '--category']
    if (
      [...options.keys()].some((key) => !allowed.includes(key)) ||
      positional.length !== (command === 'list' ? 0 : 1)
    )
      throw invalid('명령 인자와 옵션을 확인하세요. ats api --help')
    return {
      local:
        command === 'describe'
          ? getApiDefinition(positional[0])
          : listApis(positional[0] ?? '', options.get('--category')),
      json,
    }
  }
  if (positional.length !== 1) throw invalid('조회할 API ID 하나를 지정하세요.')
  const api = getApiDefinition(positional[0])
  const fields = new Map(api.request.map((field) => [field.flag, field.name]))
  const body = {}
  for (const [flag, value] of options) {
    const allowed =
      command === 'order'
        ? ['--json', '--request-id', '--confirm', '--body']
        : ['--json', '--all', '--next-key', '--body']
    if (allowed.includes(flag)) continue
    if (!fields.has(flag)) throw invalid(`지원하지 않는 ${api.apiId} 옵션: ${flag}`)
    const field = api.request.find((item) => item.flag === flag)
    if (field?.type === 'array') {
      try {
        body[fields.get(flag)] = JSON.parse(value)
      } catch {
        throw invalid(`${flag}에 JSON 배열을 입력하세요.`)
      }
    } else body[fields.get(flag)] = value
  }
  if (options.has('--body') && Object.keys(body).length)
    throw invalid('--body와 개별 필드 옵션은 함께 사용할 수 없습니다.')
  let parsed = body
  if (options.has('--body')) {
    try {
      parsed = JSON.parse(options.get('--body'))
    } catch {
      throw invalid('--body에 올바른 JSON 객체를 입력하세요.')
    }
  }
  if (command === 'order') {
    if (api.readOnly) throw invalid('조회 API는 ats api call을 사용하세요.')
    if (options.has('--confirm') && !options.has('--request-id'))
      throw invalid('실제 주문에는 미리보기의 --request-id와 --confirm이 필요합니다.')
    const order = parseApiOrder({
      apiId: api.apiId,
      body: parsed,
      requestId: options.get('--request-id') ?? crypto.randomUUID(),
      confirmed: true,
    })
    if (!options.has('--confirm'))
      return {
        local: {
          preview: true,
          ...order,
          confirmed: false,
          name: api.name,
          action: api.action,
          credit: api.credit,
          asset: api.asset,
          allRemaining:
            ['modify', 'cancel'].includes(api.action) &&
            BigInt(String(order.body[api.action === 'modify' ? 'mdfy_qty' : 'cncl_qty'])) === 0n,
          nextStep:
            '위 본문과 requestId를 확인 후 --request-id <ID> --confirm을 추가하면 실제 전송합니다.',
        },
        json,
      }
    return { order, json }
  }
  return {
    query: parseApiCall({
      apiId: api.apiId,
      body: parsed,
      all: options.has('--all'),
      ...(options.has('--next-key') ? { nextKey: options.get('--next-key') } : {}),
    }),
    json,
  }
}
