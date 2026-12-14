import { app, BrowserWindow, Notification, screen, shell } from 'electron'
import { STICKY_VISIBLE, type StickyPosition } from '../shared/alerts.ts'
import type { DesktopNotifier } from './alert-center.ts'

const WIDTH = 392
const MARGIN = 12
/** Notification objects kept alive; macOS withdraws a notification whose object is collected. */
const LIVE_LIMIT = 150

/** System notifications that stay in the notification centre until the alert is confirmed. */
export function createDesktopNotifier(clicked: (id: string) => void): DesktopNotifier {
  const live = new Map<string, Notification>()
  const mac = process.platform === 'darwin'
  const drop = (id: string) => {
    const notification = live.get(id)
    if (!notification) return
    notification.removeAllListeners()
    live.delete(id)
    return notification
  }
  return {
    supported: () => Notification.isSupported(),
    platform: process.platform,
    packaged: app.isPackaged,
    show(item, { silent }, done) {
      drop(item.id)
      const notification = new Notification({
        id: item.id,
        title: item.title,
        // Only macOS shows a subtitle line.
        ...(mac && item.subtitle ? { subtitle: item.subtitle } : {}),
        body: mac || !item.subtitle ? item.body : `${item.subtitle}\n${item.body}`,
        silent,
        // Windows and Linux keep the toast up until it is dismissed; macOS decides by the
        // alert style chosen in System Settings.
        timeoutType: 'never',
        urgency: 'critical',
      })
      notification.on('show', () => done({ ok: true }))
      notification.on('failed', (_event, error) => done({ ok: false, error }))
      notification.on('click', () => clicked(item.id))
      live.set(item.id, notification)
      if (live.size > LIVE_LIMIT) {
        const [oldest] = live.keys()
        drop(oldest)
      }
      notification.show()
    },
    remove(id) {
      drop(id)?.close()
      // Also clears one left in the notification centre by an earlier run of the app.
      if (mac) Notification.remove(id)
    },
    async openSettings() {
      if (mac) {
        const bundle = app.isPackaged ? 'io.ats.desktop' : 'com.github.Electron'
        await shell.openExternal(
          `x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${bundle}`,
        )
      } else if (process.platform === 'win32') await shell.openExternal('ms-settings:notifications')
      else throw new Error('시스템 설정의 알림 항목에서 ATS를 직접 확인해 주세요.')
    },
  }
}

export interface AlertWindowOptions {
  preload: string
  /** Loads the renderer's alert stack into the window. */
  load: (window: BrowserWindow) => void
  /** The window whose display hosts the stack; the primary display without one. */
  anchor: () => BrowserWindow | undefined
}

/**
 * The always-on-top stack of unconfirmed alerts: a frameless, transparent window that never
 * takes focus and exists only while something is waiting to be confirmed.
 */
export class AlertWindow {
  private options: AlertWindowOptions
  private window?: BrowserWindow
  private count = 0
  private position: StickyPosition = 'top-right'
  /** Content height last reported by the stack. */
  private height = 0

  constructor(options: AlertWindowOptions) {
    this.options = options
  }

  owns(window: BrowserWindow | null) {
    return Boolean(window && window === this.window)
  }

  send(channel: string, value: unknown) {
    const window = this.window
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send(channel, value)
  }

  sync(count: number, position: StickyPosition) {
    this.count = count
    this.position = position
    if (!count) {
      if (this.window && !this.window.isDestroyed()) this.window.hide()
      return
    }
    if (!this.window || this.window.isDestroyed()) this.create()
    else this.present()
  }

  /** The stack reports its content height whenever it lays out. */
  resize(height: number) {
    this.height = Number.isFinite(height) ? Math.max(0, Math.min(Math.ceil(height), 1400)) : 0
    this.present()
  }

  private create() {
    const mac = process.platform === 'darwin'
    const window = new BrowserWindow({
      title: 'ATS 알림',
      width: WIDTH,
      height: 140,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      // A panel floats over full-screen apps and takes clicks without activating ATS.
      ...(mac ? { type: 'panel' as const } : { focusable: false }),
      webPreferences: {
        preload: this.options.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // The stack must lay out and report its height while the window is still hidden.
        backgroundThrottling: false,
      },
    })
    this.window = window
    this.height = 0
    window.setAlwaysOnTop(true, 'floating')
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    })
    window.on('closed', () => {
      if (this.window === window) this.window = undefined
    })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.webContents.once('did-finish-load', () => this.present())
    this.options.load(window)
  }

  private present() {
    const window = this.window
    if (!window || window.isDestroyed() || !this.count) return
    if (window.webContents.isLoading()) return
    const anchor = this.options.anchor()
    const area = (
      anchor && !anchor.isDestroyed()
        ? screen.getDisplayMatching(anchor.getBounds())
        : screen.getPrimaryDisplay()
    ).workArea
    // Until the stack reports in, size for what it is about to show.
    const wanted = this.height || Math.min(this.count, STICKY_VISIBLE) * 118 + 56
    const height = Math.max(60, Math.min(wanted, area.height - MARGIN * 2))
    const x = this.position.endsWith('right')
      ? area.x + area.width - WIDTH - MARGIN
      : area.x + MARGIN
    const y = this.position.startsWith('top')
      ? area.y + MARGIN
      : area.y + area.height - height - MARGIN
    window.setBounds({ x, y, width: WIDTH, height })
    if (!window.isVisible()) window.showInactive()
  }

  dispose() {
    const window = this.window
    this.window = undefined
    this.count = 0
    if (window && !window.isDestroyed()) window.destroy()
  }
}
