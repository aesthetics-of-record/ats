import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type BrowserWindow, type Protocol, session, WebContentsView } from 'electron'
import { IPC_CHANNELS } from '../shared/desktop'
import {
  type BrowserCommand,
  type BrowserState,
  type PreviewBounds,
  webUrl,
} from '../shared/visualization'
import { artifactDocument, artifactOptions, compileArtifact } from './artifact-compiler'

const securedSessions = new WeakSet<Electron.Session>()

// Serve registered in-memory documents and three fixed, packaged runtime assets only.
export class ArtifactDocuments {
  private documents = new Map<string, string>()
  register(source: unknown, rawOptions?: unknown) {
    const options = artifactOptions(rawOptions)
    if (this.documents.size >= 100)
      throw new Error('열린 시각화가 너무 많습니다. 다른 대화를 닫아 주세요.')
    const url = `ats-artifact://preview/${randomUUID()}`
    this.documents.set(url, artifactDocument(compileArtifact(source, options), options.theme))
    return url
  }
  release(url: unknown) {
    if (typeof url === 'string') this.documents.delete(url)
  }
  clear() {
    this.documents.clear()
  }
  attach(protocol: Protocol, runtimeDirectory: string) {
    const assets = new Map<string, Promise<Buffer>>()
    protocol.handle('ats-artifact', async (request) => {
      const parsed = new URL(request.url)
      if (parsed.hostname === 'runtime') {
        const name = parsed.pathname.slice(1)
        const types: Record<string, string> = {
          'runtime.js': 'text/javascript',
          'runtime.css': 'text/css',
          'font.woff2': 'font/woff2',
        }
        if (!Object.hasOwn(types, name)) return new Response('Not found', { status: 404 })
        if (!assets.has(name)) assets.set(name, readFile(join(runtimeDirectory, name)))
        try {
          const bytes = await assets.get(name)
          return new Response(new Uint8Array(bytes ?? []), {
            headers: {
              'Content-Type': types[name],
              'Access-Control-Allow-Origin': '*',
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'no-store',
            },
          })
        } catch {
          assets.delete(name)
          return new Response('Runtime not found', { status: 404 })
        }
      }
      const html = this.documents.get(request.url)
      return new Response(html ?? '시각화가 만료되었습니다.', {
        status: html ? 200 : 404,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; script-src 'unsafe-inline' ats-artifact://runtime; style-src 'unsafe-inline' ats-artifact://runtime; img-src data:; font-src data: ats-artifact://runtime; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts",
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      })
    })
  }
}

export class ChatBrowser {
  private view?: WebContentsView
  private error?: string
  private target = ''
  private loadTimer?: ReturnType<typeof setTimeout>
  constructor(private window: BrowserWindow) {
    window.once('closed', () => this.close())
    window.webContents.on('did-start-navigation', (_event, _url, _inPlace, main) => {
      if (main) this.close()
    })
  }
  snapshot(): BrowserState {
    const wc = this.view?.webContents
    return {
      url: wc?.getURL() || this.target,
      title: wc?.getTitle() || '',
      loading: wc?.isLoading() ?? false,
      canBack: wc?.navigationHistory.canGoBack() ?? false,
      canForward: wc?.navigationHistory.canGoForward() ?? false,
      error: this.error,
    }
  }
  private publish() {
    if (!this.window.isDestroyed())
      this.window.webContents.send(IPC_CHANNELS.browserChanged, this.snapshot())
  }
  private ensureView() {
    if (this.view) return this.view
    const isolated = session.fromPartition('ats-chat-browser')
    if (!securedSessions.has(isolated)) {
      securedSessions.add(isolated)
      isolated.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
      isolated.setPermissionCheckHandler(() => false)
      isolated.on('will-download', (event) => event.preventDefault())
    }
    const view = new WebContentsView({
      webPreferences: {
        session: isolated,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        navigateOnDragDrop: false,
        disableDialogs: true,
      },
    })
    this.view = view
    view.setVisible(false)
    this.window.contentView.addChildView(view)
    const wc = view.webContents
    wc.setWindowOpenHandler(({ url }) => {
      try {
        this.navigate(webUrl(url))
      } catch {
        /* Non-web schemes are not delegated to the OS. */
      }
      return { action: 'deny' }
    })
    const guard = (event: Electron.Event, url: string) => {
      try {
        webUrl(url)
      } catch {
        event.preventDefault()
      }
    }
    wc.on('will-navigate', guard)
    wc.on('will-redirect', guard)
    wc.on('will-attach-webview', (event) => event.preventDefault())
    wc.on('did-start-navigation', (_event, url, _inPlace, main) => {
      if (main) {
        this.target = url
        this.error = undefined
        this.publish()
      }
    })
    wc.on('did-start-loading', () => {
      clearTimeout(this.loadTimer)
      this.loadTimer = setTimeout(() => {
        if (wc.isDestroyed()) return
        wc.stop()
        this.error = '페이지 응답이 지연되고 있습니다. 다시 시도해 주세요.'
        this.publish()
      }, 30_000)
      this.publish()
    })
    wc.on('did-stop-loading', () => {
      clearTimeout(this.loadTimer)
      this.publish()
    })
    wc.on('did-navigate', () => this.publish())
    wc.on('did-navigate-in-page', () => this.publish())
    wc.on('page-title-updated', () => this.publish())
    wc.on('did-fail-load', (_event, code, description, _url, main) => {
      if (main && code !== -3) {
        this.error = `페이지를 불러오지 못했습니다. ${description}`
        this.publish()
      }
    })
    wc.on('render-process-gone', () => {
      this.error = '페이지가 중단되었습니다. 새로고침해 주세요.'
      this.publish()
    })
    return view
  }
  private navigate(url: string) {
    this.target = url
    this.error = undefined
    const view = this.ensureView()
    void view.webContents.loadURL(url).catch(() => {}) // did-fail-load presents the error.
    this.publish()
  }
  close() {
    clearTimeout(this.loadTimer)
    if (this.view) {
      if (!this.window.isDestroyed()) this.window.contentView.removeChildView(this.view)
      const contents = this.view.webContents
      if (contents && !contents.isDestroyed()) contents.close({ waitForBeforeUnload: false })
      this.view = undefined
    }
    this.target = ''
    this.error = undefined
  }
  private bounds(bounds: PreviewBounds | null) {
    if (!this.view) return
    if (!bounds) {
      this.view.setVisible(false)
      return
    }
    if (
      ![bounds.x, bounds.y, bounds.width, bounds.height].every(
        (n) => typeof n === 'number' && Number.isFinite(n),
      )
    )
      throw new Error('잘못된 미리보기 크기입니다.')
    const [width, height] = this.window.getContentSize()
    const x = Math.max(0, Math.min(width, Math.round(bounds.x)))
    const y = Math.max(0, Math.min(height, Math.round(bounds.y)))
    const w = Math.max(0, Math.min(width - x, Math.round(bounds.width)))
    const h = Math.max(0, Math.min(height - y, Math.round(bounds.height)))
    this.view.setBounds({ x, y, width: w, height: h })
    this.view.setVisible(w > 0 && h > 0)
  }
  command(value: unknown) {
    if (!value || typeof value !== 'object') throw new Error('잘못된 미리보기 요청입니다.')
    const command = value as BrowserCommand
    if (command.type === 'open') this.navigate(webUrl(command.url))
    else if (command.type === 'close') this.close()
    else if (command.type === 'bounds') this.bounds(command.bounds)
    else if (command.type === 'reload') {
      if (this.target) this.navigate(this.target)
    } else if (command.type === 'back') {
      if (this.view?.webContents.navigationHistory.canGoBack())
        this.view.webContents.navigationHistory.goBack()
    } else if (command.type === 'forward') {
      if (this.view?.webContents.navigationHistory.canGoForward())
        this.view.webContents.navigationHistory.goForward()
    } else throw new Error('지원하지 않는 미리보기 요청입니다.')
    return this.snapshot()
  }
}
