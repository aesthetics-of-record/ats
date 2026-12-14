import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import { chatRemarkPlugins } from '../src/renderer/src/lib/markdown.ts'

function render(text: string) {
  return renderToStaticMarkup(createElement(Markdown, { remarkPlugins: chatRemarkPlugins }, text))
}

test('bold percentages and timestamp parentheses followed by Korean particles render as strong', () => {
  const html = render(
    '삼성전자(005930) 보통주의 유통주식수는 **약 43억 8,331만 4,000주**, 유통비율은 **75.0%**입니다.\n\n조회 시각은 **2026년 11월 11일 00:09:04(KST)**입니다.',
  )
  assert.ok(html.includes('<strong>약 43억 8,331만 4,000주</strong>'))
  assert.ok(html.includes('<strong>75.0%</strong>입니다.'))
  assert.ok(html.includes('<strong>2026년 11월 11일 00:09:04(KST)</strong>입니다.'))
  assert.equal(html.includes('**'), false)
})

test('emphasis keeps literal code, escaped stars and arithmetic intact', () => {
  const html = render(
    '`**75.0%**입니다`\n\n```txt\n**2026년(KST)**입니다\n```\n\n\\*\\*75.0%\\*\\*입니다. 2 * 3 = 6. **English bold** and *italic*.',
  )
  assert.ok(html.includes('<code>**75.0%**입니다</code>'))
  assert.ok(html.includes('**2026년(KST)**입니다'))
  assert.ok(html.includes('**75.0%**입니다. 2 * 3 = 6.'))
  assert.ok(html.includes('<strong>English bold</strong>'))
  assert.ok(html.includes('<em>italic</em>'))
})

test('Korean emphasis works inside links and GFM tables without enabling raw HTML', () => {
  const html = render(
    '[**75.0%**입니다](https://example.com)\n\n| 항목 | 값 |\n| --- | --- |\n| 유통비율 | **75.0%**입니다 |\n\n<script>alert(1)</script>',
  )
  assert.ok(html.includes('<a href="https://example.com"><strong>75.0%</strong>입니다</a>'))
  assert.ok(html.includes('<td><strong>75.0%</strong>입니다</td>'))
  assert.equal(html.includes('<script>'), false)
})

test('an unfinished streamed bold delimiter settles correctly when its closing delimiter arrives', () => {
  assert.ok(render('유통비율은 **75.0%').includes('**75.0%'))
  assert.ok(render('유통비율은 **75.0%**입니다.').includes('<strong>75.0%</strong>입니다.'))
})
