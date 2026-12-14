import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  koreaToday,
  parseWidgetCommand,
  type WidgetCommand,
  type WidgetKind,
  type WidgetState,
} from '../shared/widgets.ts'

export interface WidgetWindow {
  focus: () => void
  close: () => void
}
export class WidgetService {
  private state: WidgetState = {
    revision: 0,
    symbol: '005930',
    name: '삼성전자',
    venue: 'SOR',
    date: koreaToday(),
    detached: [],
  }
  private windows = new Map<WidgetKind, WidgetWindow>()
  private pending = Promise.resolve()
  private file: string
  private changed: (state: WidgetState) => void
  private makeWindow: (kind: WidgetKind, closed: () => void) => WidgetWindow
  private settings: () => void
  constructor(
    file: string,
    changed: (state: WidgetState) => void,
    makeWindow: (kind: WidgetKind, closed: () => void) => WidgetWindow,
    settings: () => void,
  ) {
    this.file = file
    this.changed = changed
    this.makeWindow = makeWindow
    this.settings = settings
  }
  async initialize() {
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8'))
      const selection = parseWidgetCommand({ ...saved, type: 'select' })
      if (selection.type === 'select')
        this.state = {
          ...this.state,
          symbol: selection.symbol,
          name: selection.name ?? '',
          venue: saved.version === 2 ? selection.venue : 'SOR',
        }
    } catch {
      /* Missing or invalid preferences use defaults; credentials are stored elsewhere. */
    }
  }
  snapshot() {
    return structuredClone(this.state)
  }
  private publish() {
    this.state.revision++
    this.changed(this.snapshot())
  }
  async command(command: WidgetCommand) {
    if (command.type === 'settings') {
      this.settings()
      return
    }
    if (command.type === 'select' || command.type === 'date') {
      if (command.type === 'select')
        Object.assign(this.state, {
          symbol: command.symbol,
          name: command.name ?? '',
          venue: command.venue,
        })
      else this.state.date = command.date
      this.publish()
      if (command.type === 'select') {
        const payload = JSON.stringify({
          version: 2,
          symbol: this.state.symbol,
          name: this.state.name,
          venue: this.state.venue,
        })
        const operation = this.pending.then(async () => {
          await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
          await writeFile(`${this.file}.tmp`, payload, { mode: 0o600 })
          await rename(`${this.file}.tmp`, this.file)
        })
        this.pending = operation.catch(() => {})
        await operation
      }
      return
    }
    const existing = this.windows.get(command.kind)
    if (command.type === 'detach') {
      if (existing) {
        existing.focus()
        return
      }
      const window = this.makeWindow(command.kind, () => {
        if (this.windows.get(command.kind) !== window) return
        this.windows.delete(command.kind)
        this.state.detached = [...this.windows.keys()]
        this.publish()
      })
      this.windows.set(command.kind, window)
    } else {
      this.windows.delete(command.kind)
      existing?.close()
    }
    this.state.detached = [...this.windows.keys()]
    this.publish()
  }
  async flush() {
    await this.pending
  }
}
