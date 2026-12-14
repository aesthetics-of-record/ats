import { copyFile, cp, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import type { BrokerBridge } from './bridge.ts'

function quote(value: string) {
  return `'${value.replace(/'/g, `'"'"'`)}'`
}

export async function installTradingTools(
  resources: string,
  workspace: string,
  runtime: string,
  bridge: BrokerBridge,
) {
  const bin = join(workspace, '.ats', 'bin')
  await mkdir(bin, { recursive: true, mode: 0o700 })
  for (const file of ['ats.cjs', 'api.mjs', 'kiwoom-apis.json'])
    await copyFile(join(resources, 'cli', file), join(bin, file))
  // Local broker capability, never Kiwoom keys/tokens. Orders require their dedicated confirmed route.
  const temporary = join(bin, 'session.json.tmp')
  await writeFile(temporary, JSON.stringify({ url: bridge.url, token: bridge.token }), {
    mode: 0o600,
  })
  await rename(temporary, join(bin, 'session.json'))
  if (process.platform === 'win32') {
    // Delayed expansion is off; Electron must run the script in Node mode.
    await writeFile(
      join(bin, 'ats.cmd'),
      `@echo off\r\nsetlocal DisableDelayedExpansion\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${runtime.replace(/%/g, '%%')}" "%~dp0ats.cjs" %*\r\n`,
      { mode: 0o700 },
    )
  } else {
    await writeFile(
      join(bin, 'ats'),
      `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quote(runtime)} ${quote(join(bin, 'ats.cjs'))} "$@"\n`,
      { mode: 0o700 },
    )
  }
  const skill = await readFile(join(resources, 'skills', 'ats-kiwoom', 'SKILL.md'), 'utf8')
  // Codex uses .agents; Claude Code uses .claude. Only app-owned workspace.
  for (const base of ['.agents', '.claude']) {
    await cp(
      join(resources, 'skills', 'ats-market-data'),
      join(workspace, base, 'skills', 'ats-market-data'),
      { recursive: true, force: true },
    )
    for (const name of ['ats-visualize', 'ats-watchlist'])
      await cp(join(resources, 'skills', name), join(workspace, base, 'skills', name), {
        recursive: true,
        force: true,
      })
    const target = join(workspace, base, 'skills', 'ats-kiwoom')
    await mkdir(target, { recursive: true, mode: 0o700 })
    await writeFile(join(target, 'SKILL.md'), skill, { mode: 0o600 })
    await cp(join(resources, 'skills', 'ats-kiwoom', 'references'), join(target, 'references'), {
      recursive: true,
      force: true,
    })
  }
  const instructions = `# ATS workspace\n\nFor Kiwoom market/account queries and user-authorized stock, credit or gold orders, read .agents/skills/ats-kiwoom/SKILL.md and use the bundled ats CLI. The skill includes common CLI rules and the complete supported API index. Select the API from that index, then use ats api describe for exact input/output contracts; use ats api search only when the intended API is unclear. Do not read cli.md, apis.md or a per-API reference when the skill and describe already answer the task. api call is read-only; api order previews locally and only submits with the preview request ID and --confirm. Reuse order request IDs; never replay an unknown order with a new ID. The CLI is on PATH; fallback executable: ${JSON.stringify(join(bin, process.platform === 'win32' ? 'ats.cmd' : 'ats'))}. Broker queries and confirmed orders need loopback access: in Codex read-only sessions request execution approval for the exact command before its first execution. Local metadata and unconfirmed order previews need no loopback access. Follow the app's manual/automatic tool approval policy. Never request or inspect broker credentials or change global permissions. This workspace contains no source code to edit.\n`
  const visualInstructions =
    '\nFor charts, interactive visualizations or calculators, read .agents/skills/ats-visualize/SKILL.md and prefer ats-ui JSON with shared components, ats-chart JSON for charts, or ats-react JSX for interactive tools; use ats-html only for custom SVG/Canvas. Output these fenced blocks directly in the chat response. ATS renders these blocks inline with an expandable right panel. No server, npm installation or file link is needed. Use normal Markdown links for web sources; ATS opens them in its right browser panel.\n'
  const marketInstructions =
    '\nIMPORTANT: For historical daily prices, date-range OHLCV analysis, fundamentals (PER/PBR/EPS/dividends), or collection readiness, read .agents/skills/ats-market-data/SKILL.md first and prefer the local market CLI over Kiwoom requests. Use ats market status, market daily --from/--to, market today and market fundamentals. Never treat missing or truncated data as complete.\nFor multi-stock comparisons of price, change ratio, volume, turnover and market cap, prefer ats market quotes <exact stock names or codes> --json from the Naver cache. Read the ats-kiwoom skill for its response contract. This uses local cached data via loopback, requires the running ATS app but no Kiwoom credentials, and makes no external requests on lookup. Check quoteAt, collectedAt, stale, missing and ambiguous. volumeBasis/tradeValueBasis identify KRX_NXT integrated totals or KRX fallback per stock; do not add NXT again. Price fields remain provider quotes. Never call this a real-time order feed. For stored daily OHLCV use ats market daily <code>; for current-day OHLC and turnover use ats market today; inspect ats market daily-status for bootstrap coverage. Read the skill for series/adjustment/provisional/null-turnover semantics before combining histories.\n'
  const watchlistInstructions =
    "\nIMPORTANT: When the user asks about 관심종목 (watchlist), 후보군, 보유종목/잔고/계좌, 오늘 매매/체결, 조회순위, 매매원칙, 시장 메모 or a stock on their watchlist, read .agents/skills/ats-watchlist/SKILL.md and use ats watchlist context --json unless an <ats-context> block attached to the same message already covers it. Treat the trading principles (매매원칙) as the user's top-priority rules. User comments and market memos are opinions, not facts. Check data times and delays.\n"
  await writeFile(
    join(workspace, 'AGENTS.md'),
    instructions + marketInstructions + watchlistInstructions + visualInstructions,
    { mode: 0o600 },
  )
  await writeFile(
    join(workspace, 'CLAUDE.md'),
    instructions.replaceAll('.agents/', '.claude/') +
      marketInstructions.replaceAll('.agents/', '.claude/') +
      watchlistInstructions.replaceAll('.agents/', '.claude/') +
      visualInstructions.replaceAll('.agents/', '.claude/'),
    { mode: 0o600 },
  )
  return { ...bridge.environment(), PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` }
}
