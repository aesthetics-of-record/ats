import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import { chatRemarkPlugins } from '../src/renderer/src/lib/markdown.ts'
import { StockMatcher, stockMentionPlugin } from '../src/shared/stock-mentions.ts'

const symbols = [
  { code: '005930', name: '삼성전자', market: '코스피' },
  { code: '005935', name: '삼성전자우', market: '코스피' },
  { code: '000660', name: 'SK하이닉스', market: '코스피' },
  { code: '095610', name: '테스', market: '코스닥' },
  { code: '131970', name: '테스나', market: '코스닥' },
]
const matcher = new StockMatcher(symbols)
function matched(text: string) {
  return matcher.find(text).map((row) => ({ code: row.code, text: text.slice(row.start, row.end) }))
}

test('stock names prefer longest match, accept Korean particles and codes, and reject embedded words', () => {
  assert.deepEqual(matched('삼성전자우와 삼성전자는 sk하이닉스입니다. 005930(삼성전자)'), [
    { code: '005935', text: '삼성전자우' },
    { code: '005930', text: '삼성전자' },
    { code: '000660', text: 'sk하이닉스' },
    { code: '005930', text: '005930' },
    { code: '005930', text: '삼성전자' },
  ])
  assert.deepEqual(
    matched('테스트, 테스팅, 삼성전자가격, 삼성전자우선주, X005930, 0059300, 큰삼성전자'),
    [],
  )
  assert.deepEqual(matched('테스나·테스, 삼성전자(005930)'), [
    { code: '131970', text: '테스나' },
    { code: '095610', text: '테스' },
    { code: '005930', text: '삼성전자' },
    { code: '005930', text: '005930' },
  ])
})

test('ambiguous names are skipped but exact codes and duplicate same-code catalog entries work', () => {
  const index = new StockMatcher([
    { code: '000001', name: '동일이름', market: '코스피' },
    { code: '000002', name: '동일이름', market: '코스닥' },
    symbols[0],
    symbols[0],
  ])
  assert.deepEqual(
    index.find('동일이름 삼성전자 000002').map((x) => x.code),
    ['005930', '000002'],
  )
})

test('markdown mentions preserve strong text and tables, skip links/code and keep raw HTML disabled', () => {
  const text =
    '**삼성전자는** 강세.\n\n| 종목 |\n| --- |\n| SK하이닉스 |\n\n[삼성전자](https://example.com) `삼성전자`\n\n```txt\n삼성전자\n```\n\n<script>삼성전자</script>'
  const html = renderToStaticMarkup(
    createElement(
      Markdown,
      { remarkPlugins: [...chatRemarkPlugins, stockMentionPlugin(matcher)] },
      text,
    ),
  )
  assert.equal((html.match(/data-stock-code=/g) ?? []).length, 2)
  assert.match(html, /<strong><span[^>]*data-stock-code="005930"[^>]*>삼성전자<\/span>는<\/strong>/)
  assert.match(html, /<td><span[^>]*data-stock-code="000660"/)
  assert(html.includes('<a href="https://example.com">삼성전자</a>'))
  assert(html.includes('<code>삼성전자</code>'))
  assert(!html.includes('<script>'))
  assert(html.includes('tabindex="0"'))
})

test('unfinished streamed names are left plain and become matched once complete', () => {
  assert.deepEqual(matcher.find('삼성전'), [])
  assert.equal(matcher.find('삼성전자는')[0]?.code, '005930')
})
