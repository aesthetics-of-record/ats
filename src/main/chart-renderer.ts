import { BrowserWindow, type NativeImage, type Rectangle } from 'electron'
import { CHART_HEIGHT, CHART_WIDTH, chartPage } from './stock-charts'

/** Charts are drawn at twice their layout size so they stay sharp when zoomed in a chat app. */
const SCALE = 2
const PAINT_TIMEOUT_MS = 5000
const IDLE_MS = 60_000

/**
 * Turns chart SVGs into PNGs in a hidden offscreen window: no preload, no JavaScript, no network.
 * Offscreen frames come from the `paint` event, which works even when the screen is locked or the
 * window was never shown (`capturePage` of a hidden window does not). One window is reused and
 * renders run one at a time; it closes after a minute without work.
 */
export class ChartRenderer {
  private window?: BrowserWindow
  private queue: Promise<unknown> = Promise.resolve()
  private idle?: ReturnType<typeof setTimeout>
  private disposed = false

  render(svg: string): Promise<Uint8Array> {
    const run = this.queue.catch(() => {}).then(() => this.draw(svg))
    this.queue = run
    return run
  }

  private open() {
    if (this.window && !this.window.isDestroyed()) return this.window
    const window = new BrowserWindow({
      show: false,
      width: CHART_WIDTH * SCALE,
      height: CHART_HEIGHT * SCALE,
      useContentSize: true,
      frame: false,
      skipTaskbar: true,
      backgroundColor: '#ffffff',
      webPreferences: {
        offscreen: true,
        javascript: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webgl: false,
        spellcheck: false,
        // In memory only; shares nothing with the app's windows.
        partition: 'ats-chart-render',
      },
    })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.setFrameRate(30)
    this.window = window
    return window
  }

  private async draw(svg: string): Promise<Uint8Array> {
    if (this.disposed) throw new Error('앱이 종료되었습니다.')
    clearTimeout(this.idle)
    const window = this.open()
    const contents = window.webContents
    try {
      await contents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(chartPage(svg))}`)
      // Ask for a fresh full frame of the loaded page and take it.
      const image = await new Promise<NativeImage>((resolve, reject) => {
        const timer = setTimeout(() => {
          contents.off('paint', paint)
          reject(new Error('차트 이미지를 그리지 못했습니다.'))
        }, PAINT_TIMEOUT_MS)
        const paint = (_event: unknown, _dirty: Rectangle, frame: NativeImage) => {
          if (frame.isEmpty()) return
          clearTimeout(timer)
          contents.off('paint', paint)
          resolve(frame)
        }
        contents.on('paint', paint)
        contents.invalidate()
      })
      return image.toPNG()
    } finally {
      this.idle = setTimeout(() => this.close(), IDLE_MS)
      this.idle.unref?.()
    }
  }

  private close() {
    if (this.window && !this.window.isDestroyed()) this.window.destroy()
    this.window = undefined
  }

  dispose() {
    this.disposed = true
    clearTimeout(this.idle)
    this.close()
  }
}
