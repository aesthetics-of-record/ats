import type { StockSymbol } from './stock-cache.ts'

interface Branch {
  next: Map<string, Branch>
  code?: string
}
export interface StockMatch {
  start: number
  end: number
  code: string
}
const word = /[\p{L}\p{N}_]/u
const particle =
  /^(?:은|는|이|가|을|를|의|와|과|도|만|에|에서|에게|로|으로|보다|처럼|까지|부터|하고|랑|이랑|입니다|이고|이며|이라는|라고|이라|이었다|였습니다|입니다만)(?=$|[^\p{L}\p{N}_])/u
const fold = (value: string) => value.replace(/[A-Z]/g, (letter) => letter.toLowerCase())

// Scan the text once by character position, following only matching name prefixes.
// A full symbol-list scan or a database lookup is never performed for each word.
export class StockMatcher {
  private root: Branch = { next: new Map() }
  constructor(symbols: StockSymbol[]) {
    const names = new Map<string, Set<string>>()
    for (const symbol of symbols) {
      for (const value of [symbol.name, symbol.code]) {
        if (value.length < 2) continue
        const key = fold(value)
        const codes = names.get(key) ?? new Set<string>()
        codes.add(symbol.code)
        names.set(key, codes)
      }
    }
    for (const [name, codes] of names) {
      if (codes.size !== 1) continue // An ambiguous name must not choose a random security.
      let branch = this.root
      for (const character of name) {
        let child = branch.next.get(character)
        if (!child) {
          child = { next: new Map() }
          branch.next.set(character, child)
        }
        branch = child
      }
      branch.code = codes.values().next().value
    }
  }
  find(text: string): StockMatch[] {
    const input = fold(text)
    const matches: StockMatch[] = []
    for (let start = 0; start < input.length; start++) {
      if (start && word.test(input[start - 1])) continue
      let branch = this.root
      let best: StockMatch | undefined
      for (let end = start; end < input.length; end++) {
        const next = branch.next.get(input[end])
        if (!next) break
        branch = next
        if (
          branch.code &&
          (!word.test(input[end + 1] ?? '') || particle.test(input.slice(end + 1)))
        )
          best = { start, end: end + 1, code: branch.code }
      }
      if (best) {
        matches.push(best)
        start = best.end - 1
      }
    }
    return matches
  }
}

interface MarkdownNode {
  type: string
  value?: string
  children?: MarkdownNode[]
  data?: { hName: string; hProperties: Record<string, string | number> }
}

export function stockMentionPlugin(matcher: StockMatcher) {
  return () => (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (
        ['link', 'linkReference', 'code', 'inlineCode', 'html', 'image', 'stockMention'].includes(
          node.type,
        )
      )
        return
      if (!node.children) return
      node.children = node.children.flatMap((child) => {
        if (child.type !== 'text' || !child.value) {
          visit(child)
          return [child]
        }
        const text = child.value
        const matches = matcher.find(text)
        if (!matches.length) return [child]
        const output: MarkdownNode[] = []
        let offset = 0
        for (const match of matches) {
          if (match.start > offset)
            output.push({ type: 'text', value: text.slice(offset, match.start) })
          const label = text.slice(match.start, match.end)
          output.push({
            type: 'stockMention',
            children: [{ type: 'text', value: label }],
            data: {
              hName: 'span',
              hProperties: {
                className: 'stock-mention',
                'data-stock-code': match.code,
                tabIndex: 0,
                role: 'button',
                'aria-label': `${label} 종목 정보`,
              },
            },
          })
          offset = match.end
        }
        if (offset < text.length) output.push({ type: 'text', value: text.slice(offset) })
        return output
      })
    }
    visit(tree)
  }
}
