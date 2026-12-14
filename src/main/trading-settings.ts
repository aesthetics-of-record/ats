import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  DEFAULT_TRADING_SETTINGS,
  parseTradingSettings,
  type TradingSettings,
} from '../shared/trading-settings.ts'

/** Persists strategy rules (pyramiding cap, order confirmation) for the broker and UI. */
export class TradingSettingsService {
  private state: TradingSettings = { revision: 0, ...structuredClone(DEFAULT_TRADING_SETTINGS) }
  private saving = Promise.resolve()
  private file: string
  private changed: (state: TradingSettings) => void
  constructor(file: string, changed: (state: TradingSettings) => void = () => {}) {
    this.file = file
    this.changed = changed
  }
  async initialize() {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'))
      this.state = { revision: 0, ...parseTradingSettings(data) }
    } catch (error) {
      // A damaged file falls back to the safe defaults (pyramiding off, confirmation on).
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        await rename(this.file, `${this.file}.damaged-${Date.now()}`).catch(() => {})
    }
  }
  snapshot(): TradingSettings {
    return structuredClone(this.state)
  }
  async update(value: unknown) {
    const next = parseTradingSettings(value)
    this.state = { revision: this.state.revision + 1, ...next }
    const content = JSON.stringify(next)
    this.saving = this.saving
      .catch(() => {})
      .then(async () => {
        await writeFile(`${this.file}.tmp`, content, { mode: 0o600 })
        await rename(`${this.file}.tmp`, this.file)
      })
    await this.saving
    this.changed(this.snapshot())
    return this.snapshot()
  }
  async flush() {
    await this.saving.catch(() => {})
  }
}
