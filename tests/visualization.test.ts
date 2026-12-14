import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  artifactDocument,
  artifactOptions,
  compileArtifact,
} from '../src/main/artifact-compiler.ts'
import { parseUI } from '../src/shared/artifact-ui.ts'
import {
  CHART_TYPES,
  MAX_ARTIFACT_LENGTH,
  parseChart,
  visualizationBlocks,
  webUrl,
} from '../src/shared/visualization.ts'

const base = {
  version: 1,
  type: 'bar',
  title: '거래대금',
  xKey: 'name',
  series: [{ key: 'value', label: '거래대금' }],
  data: [
    { name: '삼성전자', value: 100 },
    { name: 'SK하이닉스', value: 75 },
  ],
}
test('all six chart families support snapshots, preserving missing values', () => {
  for (const type of CHART_TYPES)
    assert.equal(parseChart(JSON.stringify({ ...base, type })).type, type)
  const spec = parseChart(
    JSON.stringify({ ...base, type: 'line', data: [{ name: '09:00', value: null }] }),
  )
  assert.equal(spec.data[0].value, null)
})
test('untrusted chart configuration rejects script/style URLs, oversized data and nonnumeric series', () => {
  const invalid = [
    { ...base, version: 2 },
    { ...base, type: 'script' },
    { ...base, series: [{ key: 'value', label: 'value', color: 'red;}body{display:none}' }] },
    { ...base, series: [{ key: 'constructor', label: 'value' }] },
    { ...base, xKey: '__proto__' },
    { ...base, sourceUrl: 'javascript:alert(1)' },
    { ...base, sourceUrl: 'file:///etc/passwd' },
    { ...base, grid: '<script>' },
    { ...base, data: [{ name: 'A', value: '100' }] },
    { ...base, data: [{ name: 'A' }] },
    { ...base, data: Array.from({ length: 2001 }, () => ({ name: 'A', value: 1 })) },
    { ...base, type: 'pie', data: [{ name: 'A', value: -1 }] },
    {
      ...base,
      series: [
        { key: 'value', label: 'A' },
        { key: 'value', label: 'B' },
      ],
    },
  ]
  for (const item of invalid) assert.throws(() => parseChart(JSON.stringify(item)))
  assert.throws(() => parseChart(' '.repeat(MAX_ARTIFACT_LENGTH + 1)))
})
test('fences preserve message order and never execute partial/ordinary/nested code', () => {
  const text =
    '앞\n\n```ats-chart\n' +
    JSON.stringify(base) +
    '\n```\n뒤\n```ats-html\n<button>실행</button>\n```\n끝'
  assert.deepEqual(
    visualizationBlocks(text).map((b) => [b.kind, b.complete]),
    [
      ['markdown', true],
      ['chart', true],
      ['markdown', true],
      ['html', true],
      ['markdown', true],
    ],
  )
  assert.deepEqual(
    visualizationBlocks('```ats-html\n<script>danger()').map((b) => [b.kind, b.complete]),
    [['html', false]],
  )
  for (const ordinary of [
    '```html\n<script>code()</script>\n```',
    '````markdown\n```ats-html\n<button>code</button>\n```\n````',
    'inline `ats-html`',
  ]) {
    assert.deepEqual(
      visualizationBlocks(ordinary).map((b) => b.kind),
      ['markdown'],
    )
  }
  assert.equal(visualizationBlocks('~~~ats-html\n<p>x</p>\n~~~')[0].complete, true)
  assert.equal(visualizationBlocks('````ats-html\n<p>x</p>\n```')[0].complete, false)
})
test('web addresses allow only http(s) without credentials', () => {
  assert.equal(
    webUrl('https://example.com/path?q=한글'),
    'https://example.com/path?q=%ED%95%9C%EA%B8%80',
  )
  for (const url of [
    'javascript:alert(1)',
    'data:text/html,hi',
    'file:///tmp/test',
    'ats-artifact://preview/a',
    'https://user:password@example.com',
    '//example.com',
    '',
    null,
  ])
    assert.throws(() => webUrl(url))
})
test('agent skill examples conform to the renderer contract', async () => {
  const skill = await readFile(
    new URL('../resources/skills/ats-visualize/SKILL.md', import.meta.url),
    'utf8',
  )
  const blocks = visualizationBlocks(skill)
  assert.equal(blocks.filter((b) => b.kind === 'chart').length, 1)
  assert.equal(blocks.filter((b) => b.kind === 'html').length, 1)
  assert.equal(blocks.filter((b) => b.kind === 'ui').length, 1)
  assert.equal(blocks.filter((b) => b.kind === 'react').length, 1)
  for (const block of blocks) {
    assert.equal(block.complete, true)
    if (block.kind === 'chart') assert.equal(parseChart(block.source).version, 1)
    if (block.kind === 'ui') assert.equal(parseUI(block.source).version, 1)
    if (block.kind === 'react')
      assert.match(compileArtifact(block.source, { kind: 'react', theme: 'dark' }), /ATS.mount/)
  }
})

test('structured UI validates nested components and refuses executable or unbounded props', () => {
  const wrap = (body: unknown) => JSON.stringify({ version: 1, title: 'Snapshot', body })
  const metric = { type: 'metric', label: 'Amount', value: '82억원', tone: 'positive' }
  assert.equal(
    parseUI(wrap({ type: 'grid', columns: 2, children: [metric, { type: 'chart', spec: base }] }))
      .body.type,
    'grid',
  )
  for (const node of [
    { ...metric, onClick: 'evil()' },
    { ...metric, style: { background: 'red' } },
    { type: 'html', text: '<script>evil()</script>' },
    { type: 'sources', items: [{ title: 'Unsafe', url: 'javascript:evil()' }] },
    { type: 'grid', columns: '2', children: [metric] },
    {
      type: 'table',
      columns: [{ key: 'constructor', label: 'Unsafe' }],
      rows: [{ constructor: 'x' }],
    },
    { type: 'table', columns: [{ key: 'v', label: 'Value' }], rows: [{ v: { script: 'evil' } }] },
    { type: 'table', columns: [{ key: 'v', label: 'Value' }], rows: [{}] },
    { type: 'stack', children: Array.from({ length: 51 }, () => metric) },
  ])
    assert.throws(() => parseUI(wrap(node)))
  let nested: unknown = metric
  for (let i = 0; i < 12; i++) nested = { type: 'stack', children: [nested] }
  assert.throws(() => parseUI(wrap(nested)))
  const literal = parseUI(wrap({ type: 'text', text: '<script>still text</script>' }))
  assert.equal(literal.body.type, 'text')
})

test('React compilation parses without executing and escapes inline script boundaries', () => {
  const options = artifactOptions({ kind: 'react', theme: 'dark' })
  const code = `throw new Error('MUST NOT EXECUTE IN MAIN'); function App(){return <p>{"</script><script>injected()</script>"}</p>}`
  const compiled = compileArtifact(code, options)
  assert.match(compiled, /React.createElement/)
  assert.equal(compiled.match(/<\/script>/gi)?.length, 2)
  assert.match(compiled, /<\\\/script>/)
  for (const invalid of [
    'import React from "react"; function App(){}',
    'export default function App(){}',
    'function App( {',
    'x'.repeat(150001),
  ])
    assert.throws(() => compileArtifact(invalid, options))
  assert.throws(() => artifactOptions({ kind: 'shell', theme: 'dark' }))
  assert.match(artifactDocument(compiled, 'dark'), /class="dark"/)
  for (const kind of ['ui', 'react']) {
    assert.equal(visualizationBlocks(`\`\`\`ats-${kind}\nsource`)[0].complete, false)
    assert.equal(visualizationBlocks(`\`\`\`ats-${kind}\nsource\n\`\`\``)[0].kind, kind)
  }
  assert.equal(visualizationBlocks('```constructor\ntext\n```')[0].kind, 'markdown')
})
