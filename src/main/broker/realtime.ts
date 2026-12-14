import {
  decodeBook,
  decodeTrade,
  type LiveMarketState,
  type LiveSelection,
  liveKey,
} from '../../shared/realtime.ts'

export class RealtimeMarket {
  private owners = new Map<number, string>()
  private states = new Map<string, LiveMarketState>()
  private socket?: WebSocket
  private epoch = 0
  private attempt = 0
  private authenticated = false
  private authRetried = false
  private disposed = false
  private suspended = false
  private connecting = false
  private lastMessage = 0
  private sequence = 0
  private retry?: ReturnType<typeof setTimeout>
  private deadline?: ReturnType<typeof setTimeout>
  private heartbeat?: ReturnType<typeof setInterval>
  private flush?: ReturnType<typeof setTimeout>
  private registerTimer?: ReturnType<typeof setTimeout>
  private registered: string[] = []
  private token: (renew: boolean) => Promise<string>
  private changed: (owner: number, state: LiveMarketState) => void
  private factory: (url: string) => WebSocket
  constructor(
    token: (renew: boolean) => Promise<string>,
    changed: (owner: number, state: LiveMarketState) => void,
    factory: (url: string) => WebSocket = (url) => new WebSocket(url),
  ) {
    this.token = token
    this.changed = changed
    this.factory = factory
  }
  subscribe(owner: number, selection: LiveSelection | null) {
    const previous = this.owners.get(owner)
    if (selection) {
      const key = liveKey(selection)
      this.owners.set(owner, key)
      if (!this.states.has(key))
        this.states.set(key, {
          key,
          status: this.authenticated ? 'connected' : 'connecting',
          trades: [],
          gap: false,
        })
    } else this.owners.delete(owner)
    if (previous && ![...this.owners.values()].includes(previous)) this.states.delete(previous)
    if (!this.owners.size) {
      this.close()
      return undefined
    }
    if (this.authenticated) this.scheduleRegister()
    else if (!this.connecting && !this.retry && !this.suspended) void this.connect()
    const state = this.states.get(this.owners.get(owner) ?? '')
    return state ? structuredClone(state) : undefined
  }
  reset(reconnect = true) {
    this.close()
    this.suspended = !reconnect
    this.authRetried = false
    this.attempt = 0
    for (const state of this.states.values()) {
      state.book = undefined
      state.bookReceivedAt = undefined
      state.trades = []
      state.gap = true
      state.error = undefined
      state.status = 'connecting'
    }
    this.publish()
    if (reconnect && this.owners.size && !this.disposed) void this.connect()
  }
  private publish() {
    for (const [owner, key] of this.owners) {
      const state = this.states.get(key)
      if (state) this.changed(owner, structuredClone(state))
    }
  }
  private batch() {
    if (!this.flush)
      this.flush = setTimeout(() => {
        this.flush = undefined
        this.publish()
      }, 50)
  }
  private status(status: LiveMarketState['status'], error?: string) {
    for (const state of this.states.values()) {
      state.status = status
      state.error = error
    }
    this.publish()
  }
  private close() {
    this.epoch++
    this.connecting = false
    this.authenticated = false
    this.registered = []
    clearTimeout(this.retry)
    clearTimeout(this.deadline)
    clearTimeout(this.flush)
    clearTimeout(this.registerTimer)
    clearInterval(this.heartbeat)
    this.retry = undefined
    this.flush = undefined
    this.registerTimer = undefined
    const socket = this.socket
    this.socket = undefined
    if (socket) {
      socket.onopen = null
      socket.onmessage = null
      socket.onerror = null
      socket.onclose = null
      socket.close()
    }
  }
  private fail(message: string, retry = true) {
    this.close()
    for (const state of this.states.values()) state.gap = true
    this.status(retry ? 'reconnecting' : 'error', message)
    if (retry && this.owners.size && !this.disposed && !this.suspended) {
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempt++, 5))
      this.retry = setTimeout(() => {
        this.retry = undefined
        void this.connect()
      }, delay)
    }
  }
  private send(packet: unknown) {
    if (this.socket?.readyState === 1) {
      try {
        this.socket.send(JSON.stringify(packet))
      } catch {
        this.fail('실시간 요청을 전송하지 못했습니다.')
      }
    }
  }
  private scheduleRegister() {
    if (this.registerTimer) return
    this.registerTimer = setTimeout(() => {
      this.registerTimer = undefined
      if (!this.authenticated) return
      const keys = [...new Set(this.owners.values())]
      const removed = this.registered.filter((key) => !keys.includes(key))
      if (removed.length) {
        this.send({ trnm: 'REMOVE', grp_no: '1', data: [{ item: removed, type: ['0D', '0B'] }] })
        this.registered = this.registered.filter((key) => !removed.includes(key))
        this.scheduleRegister()
        return
      }
      const added = keys.filter((key) => !this.registered.includes(key))
      if (added.length)
        this.send({
          trnm: 'REG',
          grp_no: '1',
          refresh: '1',
          data: [{ item: added, type: ['0D', '0B'] }],
        })
      this.registered = keys
    }, 220)
  }
  private async connect() {
    if (this.connecting || this.disposed || this.suspended || !this.owners.size) return
    this.connecting = true
    const epoch = ++this.epoch
    this.status(this.attempt ? 'reconnecting' : 'connecting')
    try {
      const token = await this.token(this.authRetried)
      if (epoch !== this.epoch || this.disposed) return
      const socket = this.factory('wss://api.kiwoom.com:10000/api/dostk/websocket')
      this.socket = socket
      this.deadline = setTimeout(() => {
        if (epoch === this.epoch) this.fail('실시간 로그인 응답을 기다리는 중입니다.')
      }, 15_000)
      socket.onopen = () => {
        if (epoch === this.epoch) this.send({ trnm: 'LOGIN', token })
      }
      socket.onerror = () => {
        if (epoch === this.epoch) this.fail('실시간 연결에 실패했습니다. 다시 연결합니다.')
      }
      socket.onclose = () => {
        if (epoch === this.epoch) this.fail('실시간 연결이 끊어져 다시 연결합니다.')
      }
      socket.onmessage = (event) => {
        if (epoch !== this.epoch || typeof event.data !== 'string' || event.data.length > 2_000_000)
          return
        this.lastMessage = Date.now()
        let message: Record<string, unknown>
        try {
          message = JSON.parse(event.data)
        } catch {
          return
        }
        if (!message || typeof message !== 'object') return
        if (message.trnm === 'PING') {
          this.send(message)
          return
        }
        if (message.trnm === 'LOGIN') {
          if (String(message.return_code) !== '0') {
            const renew =
              ['8003', '8005', '401'].includes(String(message.return_code)) && !this.authRetried
            this.authRetried = renew
            this.fail('실시간 인증에 실패했습니다. 증권사 연결을 확인해 주세요.', renew)
            return
          }
          clearTimeout(this.deadline)
          this.authenticated = true
          this.connecting = false
          this.attempt = 0
          this.authRetried = false
          for (const state of this.states.values()) {
            state.book = undefined
            state.bookReceivedAt = undefined
            state.trades = []
          }
          this.status('connected')
          this.scheduleRegister()
          this.heartbeat = setInterval(() => {
            if (Date.now() - this.lastMessage > 90_000)
              this.fail('실시간 응답이 지연되어 다시 연결합니다.')
          }, 15_000)
          return
        }
        if (message.trnm === 'REG' && String(message.return_code ?? '0') !== '0') {
          this.fail('실시간 종목 등록이 거절되었습니다. 거래소와 연결을 확인해 주세요.', false)
          return
        }
        if (message.trnm !== 'REAL' || !this.authenticated || !Array.isArray(message.data)) return
        for (const item of message.data) {
          if (!item || typeof item !== 'object') continue
          const state = this.states.get(String(item.item))
          if (
            !state ||
            !item.values ||
            typeof item.values !== 'object' ||
            Array.isArray(item.values)
          )
            continue
          if (item.type === '0D') {
            const book = decodeBook(item.values)
            if (!Object.keys(book).length) continue
            state.book = { ...state.book, ...book }
            state.bookReceivedAt = new Date().toISOString()
          } else if (item.type === '0B') {
            const trade = decodeTrade(item.values, ++this.sequence)
            if (trade) state.trades = [trade, ...state.trades].slice(0, 100)
          }
        }
        this.batch()
      }
    } catch {
      if (epoch === this.epoch)
        this.fail('실시간 연결을 준비하지 못했습니다. 증권사 연결을 확인해 주세요.')
    }
  }
  dispose() {
    this.disposed = true
    this.close()
    this.owners.clear()
    this.states.clear()
  }
}
