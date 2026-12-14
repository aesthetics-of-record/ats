import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Explicitly requested TRs. Never import the entire portal into the allowlist.
const IDS = [
  'ka00001',
  'ka01690',
  'ka10072',
  'ka10073',
  'ka10074',
  'ka10075',
  'ka10076',
  'ka10077',
  'ka10085',
  'ka10088',
  'ka10170',
  'ka10008',
  'ka10131',
  'ka00190',
  'ka00196',
  'ka04196',
  'ka10020',
  'ka10021',
  'ka10022',
  'ka10023',
  'ka10027',
  'ka10029',
  'ka10030',
  'ka10031',
  'ka10032',
  'ka10033',
  'ka10034',
  'ka10035',
  'ka10036',
  'ka10037',
  'ka10038',
  'ka10039',
  'ka10040',
  'ka10042',
  'ka10053',
  'ka10062',
  'ka10065',
  'ka11310',
  'ka11370',
  'ka90009',
  'ka06550',
  'ka10106',
  'ka10107',
  'ka90001',
  // Market data.
  'ka10004',
  'ka10005',
  'ka10006',
  'ka10007',
  'ka10011',
  'ka10044',
  'ka10045',
  'ka10046',
  'ka10047',
  'ka10063',
  'ka10066',
  'ka10078',
  'ka10086',
  'ka50010',
  'ka50012',
  'ka50087',
  'ka50100',
  'ka50101',
  'ka90005',
  'ka90006',
  'ka90007',
  'ka90008',
  'ka90010',
  'ka90013',
  // Credit orders, sectors, stock discovery and credit eligibility.
  'kt10006',
  'kt10007',
  'kt10008',
  'kt10009',
  'ka10010',
  'ka10051',
  'ka20001',
  'ka20002',
  'ka20003',
  'ka20009',
  'ka00198',
  'ka10001',
  'ka10002',
  'ka10003',
  'ka10013',
  'ka10015',
  'ka10016',
  'ka10017',
  'ka10018',
  'ka10019',
  'ka10024',
  'ka10025',
  'ka10026',
  'ka10028',
  'ka10043',
  'ka10052',
  'ka10054',
  'ka10055',
  'ka10058',
  'ka10059',
  'ka10061',
  'ka10084',
  'ka10095',
  'ka10099',
  'ka10100',
  'ka10101',
  'ka10102',
  'ka10103',
  'ka90003',
  'ka90004',
  'kt20016',
  'kt20017',
  // Cash stock / gold orders.
  'kt10000',
  'kt10001',
  'kt10002',
  'kt10003',
  'kt50000',
  'kt50001',
  'kt50002',
  'kt50003',
  // Charts.
  'ka10060',
  'ka10064',
  'ka10079',
  'ka10080',
  'ka10081',
  'ka10082',
  'ka10083',
  'ka10094',
  'ka11079',
  'ka11080',
  'ka11081',
  'ka11082',
  'ka11083',
  'ka11094',
  'ka20004',
  'ka20005',
  'ka20006',
  'ka20007',
  'ka20008',
  'ka20019',
  'ka50079',
  'ka50080',
  'ka50081',
  'ka50082',
  'ka50083',
  'ka50091',
  'ka50092',
]
const ORDER_IDS = new Set([
  'kt10000',
  'kt10001',
  'kt10002',
  'kt10003',
  'kt10006',
  'kt10007',
  'kt10008',
  'kt10009',
  'kt50000',
  'kt50001',
  'kt50002',
  'kt50003',
])
const CATEGORIES = {
  '01': 'stock',
  '02': 'market',
  '03': 'institution',
  '04': 'sector',
  '05': 'rank',
  '07': 'chart',
  '08': 'account',
  11: 'theme',
  13: 'order',
  16: 'credit-order',
}
const SOURCE = 'https://openapi.kiwoom.com/guide/getApiInfoListAjax'
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const args = process.argv.slice(2)
if (args.length && (args.length !== 2 || args[0] !== '--input'))
  throw new Error('Usage: node scripts/sync-kiwoom-api-specs.mjs [--input portal-spec.json]')
const payload = args.length
  ? JSON.parse(await readFile(args[1], 'utf8'))
  : await (await fetch(SOURCE, { method: 'POST', signal: AbortSignal.timeout(30_000) })).json()
if (payload.resp_code !== '0' || !Array.isArray(payload.resp_data))
  throw new Error('Invalid portal schema')
const source = new Map(payload.resp_data.map((api) => [api.apiId, api]))
const clean = (value) =>
  String(value ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim()
function choices(description) {
  const text = description.split('※')[0]
  if (!/^\s*-?\d+\s*[:：;]/.test(text)) return undefined
  const values = [...text.matchAll(/(?:^|[,，\s])(-?\d+)\s*[:：;.]/g)].map((match) => match[1])
  return values.length ? [...new Set(values)] : undefined
}
function inputField(field, apiId) {
  const description = clean(field.itemDc)
  const enumeration = choices(description)
  const allowedValues =
    apiId === 'ka00190' && field.itemId === 'mrkt_tp' ? ['000', '001', '101'] : enumeration
  const exchangeSymbol = field.itemId === 'stk_cd' && /_NX|_AL/.test(description)
  const goldSymbol = field.itemId === 'stk_cd' && /M0402/.test(description)
  const multipleSymbols = apiId === 'ka10095' && field.itemId === 'stk_cd'
  const dayCount = ['ka06550', 'ka90001'].includes(apiId) && field.itemId === 'date_tp'
  const declaredLength = Number(field.lngt) || undefined
  const maxLength =
    Math.max(
      declaredLength ?? 0,
      ...(allowedValues ?? []).map((value) => value.length),
      exchangeSymbol ? 9 : 0,
      goldSymbol ? 9 : 0,
      multipleSymbols ? 999 : 0,
      description.includes('YYYYMMDD') ? 8 : 0,
      dayCount ? 2 : 0,
    ) || 1024
  return {
    name: field.itemId,
    flag: `--${field.itemId.replaceAll('_', '-')}`,
    label: clean(field.itemNm),
    type: 'string',
    required: field.esntYn === 'Y',
    declaredLength: declaredLength ?? null,
    maxLength,
    ...(allowedValues?.length ? { choices: allowedValues } : {}),
    ...(dayCount
      ? { format: 'day-count' }
      : description.includes('YYYYMMDD')
        ? { format: 'date' }
        : field.itemId === 'stk_cd'
          ? {
              format: goldSymbol
                ? 'gold-symbol'
                : multipleSymbols
                  ? 'symbol-list'
                  : exchangeSymbol
                    ? 'exchange-symbol'
                    : 'symbol',
            }
          : ['ord_no', 'orig_ord_no'].includes(field.itemId)
            ? { format: 'order-number' }
            : {}),
    description,
  }
}
const definitions = IDS.map((apiId) => {
  const api = source.get(apiId)
  const info = api?.apiInfo
  if (
    info?.jobMethod !== 'POST' ||
    info.svcTransTp !== 'REST' ||
    !Object.hasOwn(CATEGORIES, info.jobTpCode) ||
    ![
      '/api/dostk/acnt',
      '/api/dostk/frgnistt',
      '/api/dostk/rkinfo',
      '/api/dostk/mrkcond',
      '/api/dostk/stkinfo',
      '/api/dostk/sect',
      '/api/dostk/chart',
      '/api/dostk/thme',
      '/api/dostk/ordr',
      '/api/dostk/crdordr',
    ].includes(info.svcUri) ||
    ORDER_IDS.has(apiId) !== ['/api/dostk/ordr', '/api/dostk/crdordr'].includes(info.svcUri)
  )
    throw new Error(`Unverified schema: ${apiId}`)
  const input = api.apiTrIo.filter(
    (field) => field.headBodyTp === 'B' && field.inptOutputTp === 'I',
  )
  if (input.some((field) => !['String', 'String []', 'List<Map>'].includes(field.typeNm)))
    throw new Error(`Unsupported input type: ${apiId}`)
  const request = input
    .filter((field) => !/^\s*-/.test(field.itemId))
    .map((field, index, top) => {
      if (field.itemType !== 'R') return inputField(field, apiId)
      const start = input.indexOf(field) + 1
      const end = top[index + 1] ? input.indexOf(top[index + 1]) : input.length
      return {
        ...inputField(field, apiId),
        type: 'array',
        maxItems: 100,
        items: input
          .slice(start, end)
          .map((child) =>
            inputField({ ...child, itemId: child.itemId.replace(/^\s*-\s*/, '') }, apiId),
          ),
      }
    })
  let list
  const response = api.apiTrIo
    .filter((field) => field.headBodyTp === 'B' && field.inptOutputTp === 'O')
    .map((field) => {
      const child = /^\s*-/.test(field.itemId)
      const originalName = field.itemId.replace(/^\s*-\s*/, '')
      // The portal table says "code"; its response example and live response use stk_cd.
      const name = apiId === 'ka10107' && child && originalName === 'code' ? 'stk_cd' : originalName
      if (field.itemType === 'R' && !child) list = name
      return {
        name,
        path: child ? `${list}[].${name}` : name,
        label: apiId === 'ka10107' && child ? '종목코드' : clean(field.itemNm),
        type: field.itemType === 'R' ? 'array' : 'string',
        description: clean(field.itemDc),
      }
    })
  const example = {}
  for (const field of request) {
    if (field.type === 'array') {
      example[field.name] = [
        Object.fromEntries(
          field.items.map((item) => [
            item.name,
            String(
              input.find((raw) => raw.itemId.replace(/^\s*-\s*/, '') === item.name)?.sampData ?? '',
            ),
          ]),
        ),
      ]
      continue
    }
    let value = String(input.find((item) => item.itemId === field.name)?.sampData ?? '')
    if (field.required && !value) value = field.choices?.[0] ?? ''
    if (field.required && !value && field.format?.includes('symbol'))
      value = field.format === 'gold-symbol' ? 'M04020000' : '005930'
    if (field.choices && value && !field.choices.includes(value)) value = field.choices[0]
    if (field.required || value) example[field.name] = value
  }
  // Resolve mutually exclusive official samples into a usable period-based example.
  if (['ka10131', 'ka10038', 'ka10042'].includes(apiId)) {
    delete example.strt_dt
    delete example.end_dt
    example.dt ||= apiId === 'ka10042' ? '5' : '1'
  }
  let responseExample
  try {
    responseExample = JSON.parse(info.rsltData)
  } catch {
    /* Some official examples omit commas. */
  }
  const readOnly = !ORDER_IDS.has(apiId)
  const action = readOnly
    ? undefined
    : apiId.endsWith('0') || apiId === 'kt10006'
      ? 'buy'
      : apiId.endsWith('1') || apiId === 'kt10007'
        ? 'sell'
        : apiId.endsWith('2') || apiId === 'kt10008'
          ? 'modify'
          : 'cancel'
  return {
    apiId,
    name: info.apiNm,
    category: CATEGORIES[info.jobTpCode],
    categoryName: info.jobTpNm,
    method: 'POST',
    path: info.svcUri,
    readOnly,
    ...(action
      ? {
          action,
          asset: apiId.startsWith('kt5') ? 'gold' : 'stock',
          credit: apiId.startsWith('kt1000') && Number(apiId.slice(-1)) >= 6,
        }
      : {}),
    source: `https://openapi.kiwoom.com/m/guide/apiguide/${info.jobTpCode}/${apiId}`,
    description: clean(info.apiDc),
    ...(apiId === 'ka10107'
      ? {
          notes: [
            '포털 출력표의 list[].code는 공식 응답 예시 및 실전 응답의 list[].stk_cd와 다릅니다. 이 참조 명세는 실제 반환명 stk_cd를 사용하며, data의 원본 응답은 변환하지 않습니다.',
          ],
        }
      : {}),
    request,
    response,
    listKey:
      response.find((field) => field.type === 'array' && !field.path.includes('[].'))?.name ?? null,
    example,
    ...(responseExample ? { responseExample } : {}),
  }
})
const catalog = { version: 1, source: SOURCE, apis: definitions }
await writeFile(
  join(root, 'resources/cli/kiwoom-apis.json'),
  `${JSON.stringify(catalog, null, 2)}\n`,
)
const references = join(root, 'resources/skills/ats-kiwoom/references')
await mkdir(references, { recursive: true })
const cell = (value) =>
  String(value || '—')
    .replaceAll('|', '\\|')
    .replaceAll('\n', '<br>')
const index = [
  '# 지원 API 목록',
  '',
  '필요한 TR의 문서만 읽으세요. 아래 명세는 공식 포털에서 생성하며 `ats api describe <API ID> --json`으로도 조회합니다.',
  '',
  '| 분류 | API ID | 이름 | 상세 명세 |',
  '| --- | --- | --- | --- |',
]
for (const api of definitions) {
  index.push(`| ${api.categoryName} | ${api.apiId} | ${api.name} | [입력·출력](${api.apiId}.md) |`)
  const lines = [
    `# ${api.name} (${api.apiId})`,
    '',
    `[공식 명세](${api.source}) · ${api.method} ${api.path}`,
    '',
    ...(api.notes ?? []).flatMap((note) => [note, '']),
    '## 입력',
    '',
    '기본 값은 문자열이며 목록 입력은 JSON 배열을 사용합니다. 예시는 기본값이 아니며 날짜·거래소·필터를 요청에 맞게 지정하세요.',
    '',
  ]
  for (const field of api.request) {
    lines.push(
      `- \`${field.name}\` (\`${field.flag}\`, ${field.required ? '필수' : '선택'}, 공식 길이 ${field.declaredLength ?? '미지정'}): ${cell(field.description)}`,
    )
    for (const child of field.items ?? [])
      lines.push(
        `  - \`${field.name}[].${child.name}\` (${child.required ? '필수' : '선택'}, string): ${cell(child.description)}`,
      )
  }
  if (!api.request.length)
    lines.push(
      api.apiId === 'ka00001'
        ? '입력 필드가 없습니다. 현재 토큰의 계좌를 조회합니다.'
        : '입력 필드가 없습니다.',
    )
  lines.push(
    '',
    '```sh',
    `ats api describe ${api.apiId} --json`,
    `ats api ${api.readOnly ? 'call' : 'order'} ${api.apiId} --body '${JSON.stringify(api.example)}' --json`,
    '```',
    '',
    '## 출력',
    '',
    '공통 응답의 `data`에 원본 필드를 보존합니다. 금액·수량·비율은 문자열이며 각 필드의 단위를 따릅니다. 공통 사용법은 [SKILL.md](../SKILL.md)에 있으므로 이미 읽었다면 다시 읽을 필요가 없습니다.',
    '',
  )
  for (const field of api.response)
    lines.push(
      `- \`${field.path}\` (${cell(field.label)}, ${field.type}): ${cell(field.description)}`,
    )
  lines.push(
    '',
    api.readOnly ? '## 연속조회' : '## 주문 실행',
    '',
    !api.readOnly
      ? '위 명령은 주문 미리보기만 반환합니다. 사용자의 주문 의도와 계좌·종목·신용 구분·가격·수량·원주문번호를 확인하고, 같은 본문과 미리보기의 요청 ID에 `--request-id <ID> --confirm`을 추가할 때만 전송합니다. UI와 CLI는 같은 중복 방지 기록을 사용합니다. 주문은 자동 재전송하지 않으며 접수 불명확 결과는 `unknown`으로 보존합니다. `mdfy_qty`/`cncl_qty`의 0은 잔량 전체를 뜻합니다.'
      : api.listKey
        ? `목록 필드는 \`${api.listKey}\`입니다. 기본은 한 페이지이며 \`pagination.hasMore\`와 \`pagination.nextKey\`를 확인합니다. \`--next-key <키>\`로 다음 페이지를 조회하거나 \`--all\`로 모든 페이지를 합칩니다. 자동 연속조회 실패 시 일부 결과를 완성된 결과로 반환하지 않습니다.`
        : '목록을 반환하지 않는 단건 조회입니다. `--all`은 지원하지 않습니다.',
    '',
  )
  await writeFile(join(references, `${api.apiId}.md`), lines.join('\n'))
}
await writeFile(join(references, 'apis.md'), `${index.join('\n')}\n`)
const skillFile = join(root, 'resources/skills/ats-kiwoom/SKILL.md')
const skill = await readFile(skillFile, 'utf8')
const marker = /<!-- ats-api-index:start -->[\s\S]*?<!-- ats-api-index:end -->/
if (!marker.test(skill)) throw new Error('Skill API index markers are missing')
const compactIndex = [
  '<!-- ats-api-index:start -->',
  '## 지원 API 목록',
  '',
  `총 ${definitions.length}개: 조회 ${definitions.filter((api) => api.readOnly).length}개, 주문·정정·취소 ${definitions.filter((api) => !api.readOnly).length}개. 목록은 CLI 명세에서 자동 생성합니다. 입력·출력은 선택한 API의 \`describe\`로 확인하고, 추가 설명이 필요할 때만 \`references/<API ID>.md\`를 읽습니다.`,
]
for (const category of new Set(definitions.map((api) => api.categoryName))) {
  compactIndex.push('', `### ${category}`, '', '```text')
  for (const api of definitions.filter((api) => api.categoryName === category))
    compactIndex.push(`${api.apiId} ${api.name}`)
  compactIndex.push('```')
}
compactIndex.push('<!-- ats-api-index:end -->')
await writeFile(
  skillFile,
  skill.replace(marker, () => compactIndex.join('\n')),
)
const require = createRequire(import.meta.url)
const biome = join(dirname(require.resolve('@biomejs/biome/package.json')), 'bin/biome')
const formatted = spawnSync(
  process.execPath,
  [
    biome,
    'format',
    '--write',
    join(root, 'resources/cli/kiwoom-apis.json'),
    ...definitions.map((api) => join(references, `${api.apiId}.md`)),
    join(references, 'apis.md'),
    skillFile,
  ],
  { cwd: root, stdio: 'inherit' },
)
if (formatted.status !== 0) throw new Error('Generated schema formatting failed')
console.log(
  `Generated ${definitions.length} APIs (${definitions.filter((api) => api.readOnly).length} reads, ${ORDER_IDS.size} orders) and matching skill references.`,
)
