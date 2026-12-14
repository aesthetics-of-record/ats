import { ArrowUp, Check, Copy, LoaderCircle, ShieldCheck, Sparkles, Square, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { AlertsPanel } from '@/components/alerts-panel'
import { WorkActivity } from '@/components/chat-activity'
import { ChatMarkdown } from '@/components/chat-markdown'
import { DailyDataStatus } from '@/components/daily-data-status'
import { MarketSidebar } from '@/components/market-sidebar'
import { ModelPicker } from '@/components/model-picker'
import { NewsPanel } from '@/components/news-panel'
import { usePreview } from '@/components/preview-context'
import { SettingsDialog, type SettingsSection } from '@/components/settings-dialog'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Button } from '@/components/ui/button'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from '@/components/ui/input-group'
import { Message, MessageContent, MessageFooter, MessageHeader } from '@/components/ui/message'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { type WatchFocus, WatchlistPanel } from '@/components/watchlist-panel'
import { WorkspaceShell } from '@/components/workspace-shell'
import { useAlerts } from '@/lib/use-alerts'
import { AGENTS, type AgentId, type AgentSetupState } from '../../shared/agents'
import { activityBlocks } from '../../shared/chat-activity'
import type { ChatCommand, ChatMessage, ChatState } from '../../shared/desktop'

function stored(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) ?? fallback
  } catch {
    return fallback
  }
}

export default function App() {
  const [theme, setTheme] = useState(() => stored('ats:theme', 'light'))
  const [state, setState] = useState<ChatState>()
  const [setup, setSetup] = useState<AgentSetupState>()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [agentSettingsRequested, setAgentSettingsRequested] = useState(false)
  const [brokerSettingsRequested, setBrokerSettingsRequested] = useState(false)
  const [principlesRequested, setPrinciplesRequested] = useState(false)
  const [newsSettingsRequested, setNewsSettingsRequested] = useState(false)
  /** Settings section to show when the dialog opens. */
  const [settingsSection, setSettingsSection] = useState<SettingsSection>()
  const [view, setView] = useState<'chat' | 'watchlist' | 'news' | 'alerts'>('chat')
  const watchlistOpen = view === 'watchlist'
  const newsOpen = view === 'news'
  const alertsOpen = view === 'alerts'
  /** Post to show after a notification click. */
  const [newsFocus, setNewsFocus] = useState<number>()
  /** Watchlist tab (and stock) to show after an alert click. */
  const [watchFocus, setWatchFocus] = useState<WatchFocus>()
  const alerts = useAlerts()
  const unacked = alerts.state?.items.filter((item) => !item.ackAt).length ?? 0
  const { close: closePreview } = usePreview()
  const [marketOpen, setMarketOpen] = useState(() => stored('ats:market-open', 'true') !== 'false')
  const [switching, setSwitching] = useState(false)
  const [selected, setSelected] = useState(() => stored('ats:room', ''))
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState<string>()
  const [submittingRoomId, setSubmittingRoomId] = useState<string>()
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const modelAttempt = useRef('')
  const room = state?.rooms.find((item) => item.id === selected) ?? state?.rooms[0]
  const draft = drafts[room?.id ?? ''] ?? ''
  const agentId = room?.agentId ?? state?.agentId ?? 'codex'
  const agentName = AGENTS[agentId].name
  const ready = state?.connection === 'ready' && state.agentId === agentId && !switching
  const authenticating = state?.connection === 'authenticating'
  const respondingRoomId = state?.busyRoomId ?? submittingRoomId
  const responding = Boolean(respondingRoomId)
  const respondingHere = responding && respondingRoomId === room?.id
  const modelLoading = Boolean(state?.configuringRoomId)
  const busy = responding || switching || modelLoading
  // The sidebar shows the order book, chart and watchlist together.
  const openChart = () => setMarketOpen(true)
  const setDraft = (text: string) => {
    if (room) setDrafts((values) => ({ ...values, [room.id]: text }))
  }

  useEffect(() => {
    return window.desktop.onRevealWidget(() => setMarketOpen(true))
  }, [])

  useEffect(() => {
    return window.desktop.onNewsOpen((id) => {
      setView('news')
      setNewsFocus(id)
    })
  }, [])

  useEffect(() => {
    return window.desktop.onAlertOpen((target) => {
      if (target.type === 'alerts') return setView('alerts')
      if (target.type === 'news') {
        setView('news')
        return setNewsFocus(target.id)
      }
      if (target.type === 'settings') {
        setSettingsSection(target.section)
        return setSettingsOpen(true)
      }
      // A stock alert shows the ready list beside its order book and chart.
      setSettingsOpen(false)
      setView('watchlist')
      setWatchFocus({ tab: 'ready', symbol: target.type === 'ready' ? target.symbol : undefined })
      if (target.type !== 'stock') return
      void window.desktop
        .manageWidget({ type: 'select', symbol: target.symbol, name: target.name, venue: 'SOR' })
        .then(() => setMarketOpen(true))
        .catch(() => setError('종목 위젯을 열지 못했습니다.'))
    })
  }, [])

  useEffect(() => {
    return window.desktop.onOpenSettings(() => {
      setBrokerSettingsRequested(true)
      setSettingsOpen(true)
    })
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem('ats:market-open', String(marketOpen))
    } catch {
      /* Layout remains usable without storage. */
    }
  }, [marketOpen])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    document.documentElement.style.colorScheme = theme
    try {
      localStorage.setItem('ats:theme', theme)
    } catch {
      /* Theme works without storage. */
    }
  }, [theme])

  useEffect(() => {
    const openSettings = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key === ',' &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault()
        setSettingsOpen(true)
      }
    }
    window.addEventListener('keydown', openSettings)
    return () => window.removeEventListener('keydown', openSettings)
  }, [])

  useEffect(() => {
    let active = true
    const receive = (next: ChatState) => {
      if (active)
        setState((current) => (!current || next.revision >= current.revision ? next : current))
    }
    const unsubscribe = window.desktop.onChatState(receive)
    void window.desktop
      .getChatState()
      .then(receive)
      .catch(() => setError('데스크톱 연결을 확인하지 못했습니다. 앱을 다시 실행해 주세요.'))
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    let active = true
    const receive = (next: AgentSetupState) => {
      if (active)
        setSetup((current) => (!current || next.revision >= current.revision ? next : current))
    }
    const unsubscribe = window.desktop.onAgentSetup(receive)
    void window.desktop
      .getAgentSetup()
      .then(receive)
      .catch(() => setError('에이전트 설치 상태를 확인하지 못했습니다.'))
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (room) {
      try {
        if (room.messages.length) localStorage.setItem('ats:room', room.id)
        else localStorage.removeItem('ats:room')
      } catch {
        /* Selection is optional. */
      }
    }
  }, [room])

  useEffect(() => {
    if (!state || !room || busy || authenticating || state.connection === 'starting') return
    const id = room.agentId ?? 'codex'
    if (id === state.agentId) return
    setSwitching(true)
    void window.desktop
      .chat({ type: 'select-agent', agentId: id })
      .catch(() => setError('대화의 에이전트에 연결하지 못했습니다.'))
      .finally(() => setSwitching(false))
  }, [state, room, busy, authenticating])

  useEffect(() => {
    if (!ready) {
      modelAttempt.current = ''
      return
    }
    if (!room || responding || switching || modelLoading || state?.preparedRoomId === room.id)
      return
    const key = `${agentId}:${room.id}`
    if (modelAttempt.current === key) return
    modelAttempt.current = key
    void window.desktop
      .chat({ type: 'prepare-room', roomId: room.id })
      .catch((cause) =>
        setError(cause instanceof Error ? cause.message : '모델 목록을 불러오지 못했습니다.'),
      )
  }, [ready, room, responding, switching, modelLoading, state?.preparedRoomId, agentId])

  async function command(value: ChatCommand) {
    setError(undefined)
    try {
      await window.desktop.chat(value)
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
          : '요청에 실패했습니다.',
      )
    }
  }

  async function newRoom() {
    await command({ type: 'new-room' })
    const next = await window.desktop.getChatState()
    setState((current) => (!current || next.revision >= current.revision ? next : current))
    if (next.rooms[0]) setSelected(next.rooms[0].id)
    inputRef.current?.focus()
  }

  async function selectAgent(id: AgentId, createRoom = true) {
    if (busy || authenticating || state?.connection === 'starting') return
    setSwitching(true)
    setError(undefined)
    try {
      await window.desktop.chat({ type: 'select-agent', agentId: id })
      let next = await window.desktop.getChatState()
      if (createRoom) {
        const empty = next.rooms.find(
          (item) => (item.agentId ?? 'codex') === id && !item.messages.length,
        )
        if (empty) setSelected(empty.id)
        else {
          await window.desktop.chat({ type: 'new-room' })
          next = await window.desktop.getChatState()
          if (next.rooms[0]) setSelected(next.rooms[0].id)
        }
      }
      setState((current) => (!current || next.revision >= current.revision ? next : current))
      if (!setup?.agents.find((item) => item.id === id)?.available) setSettingsOpen(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '에이전트를 전환하지 못했습니다.')
    } finally {
      setSwitching(false)
    }
  }

  async function selectRoom(id: string) {
    const target = state?.rooms.find((item) => item.id === id)
    if (!target) return
    if (room && room.id !== id && !room.messages.length && room.id !== respondingRoomId) {
      const discarded = room.id
      setDrafts((values) => {
        const next = { ...values }
        delete next[discarded]
        return next
      })
    }
    setSelected(id)
    await command({ type: 'select-room', roomId: id })
  }

  async function send() {
    if (!room || !ready || busy || !draft.trim()) return
    const text = draft.trim()
    const roomId = room.id
    setError(undefined)
    setSubmittingRoomId(roomId)
    setDraft('')
    inputRef.current?.focus()
    try {
      await window.desktop.chat({ type: 'send', roomId, text })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '메시지를 보내지 못했습니다.')
      setDrafts((values) => ({ ...values, [roomId]: values[roomId] || text }))
    } finally {
      setSubmittingRoomId(undefined)
    }
  }

  return (
    <>
      <WorkspaceShell
        onChart={openChart}
        watchlistOpen={watchlistOpen}
        onWatchlist={() => setView((value) => (value === 'watchlist' ? 'chat' : 'watchlist'))}
        newsOpen={newsOpen}
        onNews={() => setView((value) => (value === 'news' ? 'chat' : 'news'))}
        alertsOpen={alertsOpen}
        onAlerts={() => setView((value) => (value === 'alerts' ? 'chat' : 'alerts'))}
        unacked={unacked}
        marketOpen={marketOpen}
        onToggleMarket={() => setMarketOpen((open) => !open)}
        marketPanel={<MarketSidebar onClose={() => setMarketOpen(false)} />}
        state={state}
        roomId={room?.id}
        onSettings={() => setSettingsOpen(true)}
        onSelect={(id) => {
          setView('chat')
          void selectRoom(id)
        }}
        onNewRoom={() => {
          setView('chat')
          void newRoom().catch(() => setError('새 대화를 만들지 못했습니다.'))
        }}
        onCommand={(value) => void command(value)}
      >
        {watchlistOpen ? (
          <WatchlistPanel
            focus={watchFocus}
            onFocused={() => setWatchFocus(undefined)}
            onPrinciples={() => {
              setPrinciplesRequested(true)
              setSettingsOpen(true)
            }}
            onReadySettings={() => {
              setSettingsSection('ready')
              setSettingsOpen(true)
            }}
            onSelect={(stock) => {
              void window.desktop
                .manageWidget({
                  type: 'select',
                  symbol: stock.symbol,
                  name: stock.name,
                  venue: 'SOR',
                })
                .then(() => setMarketOpen(true))
                .catch(() => setError('종목 위젯을 열지 못했습니다.'))
            }}
          />
        ) : alertsOpen ? (
          <AlertsPanel
            onSettings={() => {
              setSettingsSection('alerts')
              setSettingsOpen(true)
            }}
          />
        ) : newsOpen ? (
          <NewsPanel
            focus={newsFocus}
            onFocused={() => setNewsFocus(undefined)}
            onSettings={() => {
              setNewsSettingsRequested(true)
              setSettingsOpen(true)
            }}
            onSelectStock={(stock) => {
              void window.desktop
                .manageWidget({
                  type: 'select',
                  symbol: stock.symbol,
                  name: stock.name,
                  venue: 'SOR',
                })
                .then(() => {
                  // The trading screen shares the right side with the web preview.
                  closePreview()
                  setMarketOpen(true)
                })
                .catch(() => setError('종목 위젯을 열지 못했습니다.'))
            }}
          />
        ) : (
          <>
            {authenticating && !settingsOpen && (
              <div
                className="flex items-center justify-between gap-4 border-b bg-muted/50 px-7 py-3 text-xs"
                role="status"
              >
                <span className="flex items-center gap-2">
                  <LoaderCircle className="size-3.5 animate-spin" />
                  {`열린 브라우저에서 ${state?.agentId === 'claude' ? 'Claude' : 'ChatGPT'} 로그인을 완료해 주세요.`}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => void command({ type: 'cancel-login' })}
                >
                  취소
                </Button>
              </div>
            )}
            {(error || state?.error) && !settingsOpen && (
              <div
                className="flex items-start justify-between gap-4 border-b border-destructive/20 bg-destructive/5 px-7 py-3 text-xs text-destructive"
                role="alert"
              >
                <p className="max-h-28 overflow-auto whitespace-pre-wrap break-words">
                  {error || state?.error}
                </p>
                {error && (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="오류 닫기"
                    onClick={() => setError(undefined)}
                  >
                    <X />
                  </Button>
                )}
              </div>
            )}
            <div className="min-h-0 flex-1">
              {!room?.messages.length ? (
                <div className="mx-auto flex h-full w-full max-w-3xl flex-col items-center overflow-y-auto px-5 py-6 text-center">
                  <div className="my-auto flex w-full shrink-0 flex-col items-center">
                    <h2 className="text-2xl font-medium tracking-tight">무엇을 살펴볼까요?</h2>
                    <p className="mt-3 text-[13px] leading-6 text-muted-foreground">
                      종목과 시장을 함께 살펴보세요.
                    </p>
                    {setup && !setup.agents.find((agent) => agent.id === agentId)?.available && (
                      <Button
                        variant="outline"
                        className="mt-6"
                        onClick={() => {
                          setBrokerSettingsRequested(false)
                          setPrinciplesRequested(false)
                          setAgentSettingsRequested(true)
                          setSettingsOpen(true)
                        }}
                      >
                        {agentName} 설치하기
                      </Button>
                    )}
                    <DailyDataStatus onOpenChart={openChart} />
                  </div>
                </div>
              ) : (
                <MessageScrollerProvider key={room.id} autoScroll>
                  <MessageScroller>
                    <MessageScrollerViewport aria-label="대화 내용">
                      <MessageScrollerContent className="mx-auto w-full max-w-4xl gap-9 px-6 pt-10 pb-10 lg:px-10">
                        {room.messages.map((message) => (
                          <MessageScrollerItem
                            key={message.id}
                            messageId={message.id}
                            scrollAnchor={message.role === 'user'}
                          >
                            <ChatTurn
                              message={message}
                              agentId={room.agentId ?? 'codex'}
                              onError={setError}
                            />
                          </MessageScrollerItem>
                        ))}
                      </MessageScrollerContent>
                    </MessageScrollerViewport>
                    <MessageScrollerButton
                      className="z-20 rounded-full shadow-sm"
                      aria-label="최신 메시지로 이동"
                    />
                  </MessageScroller>
                </MessageScrollerProvider>
              )}
            </div>
            <div className="chat-composer-dock relative z-10 mx-auto w-full max-w-4xl shrink-0 px-6 pt-4 pb-5 lg:px-10">
              {responding && (
                <p
                  className="mb-2 flex items-center gap-1.5 text-[11px] text-muted-foreground"
                  role="status"
                >
                  <LoaderCircle className="size-3 animate-spin" />
                  {respondingHere && state?.cancelling
                    ? '응답을 중단하고 있습니다…'
                    : !respondingHere
                      ? '다른 대화의 응답이 끝나면 메시지를 보낼 수 있습니다.'
                      : `${agentName}가 응답하고 있습니다…`}
                </p>
              )}
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void send()
                }}
              >
                <InputGroup className="chat-composer">
                  <InputGroupTextarea
                    ref={inputRef}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    maxLength={100_000}
                    rows={2}
                    aria-label={`${agentName}에게 메시지 보내기`}
                    placeholder={
                      responding && !respondingHere
                        ? '다음 메시지를 미리 작성해 두세요…'
                        : ready
                          ? `${agentName}와 함께 작업하세요…`
                          : `${agentName}를 연결하고 대화를 시작하세요…`
                    }
                    className="max-h-48 min-h-18 px-5 pt-4 text-[13px] leading-6 placeholder:text-muted-foreground/50"
                    onKeyDown={(event) => {
                      if (
                        event.key === 'Enter' &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing &&
                        event.keyCode !== 229
                      ) {
                        event.preventDefault()
                        void send()
                      }
                    }}
                  />
                  <InputGroupAddon align="block-end" className="justify-between gap-3 px-4 pb-3.5">
                    <div className="flex min-w-0 items-center gap-2.5 text-[11px] text-muted-foreground">
                      <div className="flex items-center gap-1.5">
                        <ShieldCheck className="size-3.5" />
                        <NativeSelect
                          size="sm"
                          aria-label="승인 모드"
                          value={state?.approvalMode ?? 'manual'}
                          disabled={!state}
                          onChange={(event) =>
                            void command({
                              type: 'approval-mode',
                              mode: event.target.value === 'auto' ? 'auto' : 'manual',
                            })
                          }
                          className="h-7 border-0 bg-transparent py-0 text-[11px] shadow-none"
                        >
                          <NativeSelectOption value="manual">수동 승인</NativeSelectOption>
                          <NativeSelectOption value="auto">자동 승인</NativeSelectOption>
                        </NativeSelect>
                      </div>
                    </div>
                    <div className="ml-auto flex min-w-0 items-center gap-2">
                      <ModelPicker
                        room={room}
                        agentName={agentName}
                        disabled={!ready || responding || switching}
                        loading={modelLoading}
                        prepared={state?.preparedRoomId === room?.id}
                        onCommand={(value) => void command(value)}
                      />
                      {respondingHere ? (
                        <InputGroupButton
                          size="icon-sm"
                          className="rounded-full"
                          variant="default"
                          aria-label="응답 중단"
                          disabled={state?.cancelling}
                          onClick={() => void command({ type: 'cancel' })}
                        >
                          {state?.cancelling ? (
                            <LoaderCircle className="size-3.5 animate-spin" />
                          ) : (
                            <Square className="size-3 fill-current" />
                          )}
                        </InputGroupButton>
                      ) : (
                        <InputGroupButton
                          type="submit"
                          size="icon-sm"
                          className="rounded-full"
                          variant="default"
                          aria-label="메시지 전송"
                          disabled={!ready || busy || !draft.trim() || !room}
                        >
                          <ArrowUp className="size-4" />
                        </InputGroupButton>
                      )}
                    </div>
                  </InputGroupAddon>
                </InputGroup>
              </form>
            </div>
          </>
        )}
      </WorkspaceShell>
      <SettingsDialog
        agentRequested={agentSettingsRequested}
        principlesRequested={principlesRequested}
        newsRequested={newsSettingsRequested}
        brokerRequested={brokerSettingsRequested}
        requested={settingsSection}
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open)
          if (!open) {
            setAgentSettingsRequested(false)
            setBrokerSettingsRequested(false)
            setPrinciplesRequested(false)
            setNewsSettingsRequested(false)
            setSettingsSection(undefined)
          }
        }}
        setup={setup}
        state={state}
        busy={busy}
        theme={theme}
        onThemeChange={setTheme}
        onSelect={selectAgent}
        onCommand={(value) => void command(value)}
      />
    </>
  )
}

function CodexMark({ className }: { className?: string }) {
  return <Sparkles className={className} aria-hidden="true" />
}

function ChatTurn({
  message,
  agentId,
  onError,
}: {
  message: ChatMessage
  agentId: AgentId
  onError: (message: string) => void
}) {
  const user = message.role === 'user'
  const blocks = activityBlocks(message)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <Message align={user ? 'end' : 'start'}>
      <MessageContent>
        {!user && (
          <MessageHeader className="gap-2 px-0">
            <span className="flex size-6 items-center justify-center rounded-md border bg-muted/40">
              <CodexMark className="size-3" />
            </span>
            <span className="text-xs text-foreground">{AGENTS[agentId].name}</span>
          </MessageHeader>
        )}
        {user ? (
          <>
            <Bubble variant="default" align="end" className="chat-user-message max-w-[88%]">
              <BubbleContent className="rounded-2xl px-4 py-3">
                <p className="whitespace-pre-wrap">{message.text}</p>
              </BubbleContent>
            </Bubble>
            {message.context?.length ? (
              <p
                className="mt-1 text-right text-[10px] text-muted-foreground"
                title="설정 → AI 컨텍스트에 따라 질문과 함께 전달한 자료"
              >
                첨부: {message.context.join(' · ')}
              </p>
            ) : null}
          </>
        ) : blocks.length ? (
          blocks.map((block) =>
            block.type === 'work' ? (
              <WorkActivity
                key={block.id}
                block={block}
                streaming={message.status === 'streaming'}
              />
            ) : (
              <Bubble key={block.id} variant="ghost" align="start" className="w-full">
                <BubbleContent className="w-full">
                  <ChatMarkdown
                    text={block.text}
                    onError={onError}
                    streaming={message.status === 'streaming'}
                  />
                </BubbleContent>
              </Bubble>
            ),
          )
        ) : message.status === 'streaming' ? (
          <span role="status" className="inline-flex gap-1 py-3" aria-label="응답 기다리는 중">
            <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground" />
            <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground [animation-delay:150ms]" />
            <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground [animation-delay:300ms]" />
          </span>
        ) : (
          <p className="text-xs text-muted-foreground">응답 내용이 없습니다.</p>
        )}
        {message.error && (
          <p role="alert" className="text-xs leading-6 text-destructive">
            {message.error}
          </p>
        )}
        {!user && (
          <MessageFooter className="gap-2 px-0">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="응답 복사"
              disabled={!message.text}
              onClick={() => {
                void navigator.clipboard
                  .writeText(message.text)
                  .then(() => setCopied(true))
                  .catch(() => onError('클립보드에 복사하지 못했습니다.'))
              }}
            >
              {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
            </Button>
            <span className="text-[10px] font-normal">
              {message.status === 'cancelled'
                ? '응답 중단됨'
                : message.status === 'error'
                  ? '응답 오류'
                  : message.status === 'streaming'
                    ? '응답 중'
                    : '완료'}
            </span>
          </MessageFooter>
        )}
      </MessageContent>
    </Message>
  )
}
