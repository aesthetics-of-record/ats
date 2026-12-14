import { AlertDialog } from '@base-ui/react/alert-dialog'
import {
  Bell,
  ChartCandlestick,
  Home,
  LoaderCircle,
  PanelLeft,
  PanelRight,
  Rocket,
  Search,
  ShieldAlert,
  SquarePen,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { ProfileMenu } from '@/components/profile-menu'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { ChatCommand, ChatState } from '../../../shared/desktop'
import { usePreview } from './preview-context'
import { PreviewPanel } from './preview-panel'

interface WorkspaceShellProps {
  watchlistOpen: boolean
  onWatchlist: () => void
  newsOpen: boolean
  onNews: () => void
  alertsOpen: boolean
  onAlerts: () => void
  /** Alerts waiting to be confirmed. */
  unacked: number
  onChart: () => void
  children: ReactNode
  onSettings: () => void
  state?: ChatState
  roomId?: string
  onSelect: (id: string) => void
  onNewRoom: () => void
  onCommand: (command: ChatCommand) => void
  marketOpen: boolean
  onToggleMarket: () => void
  marketPanel: ReactNode
}

export function WorkspaceShell({
  watchlistOpen,
  onWatchlist,
  newsOpen,
  onNews,
  alertsOpen,
  onAlerts,
  unacked,
  onChart,
  children,
  onSettings,
  state,
  roomId,
  onSelect,
  onNewRoom,
  onCommand,
  marketOpen,
  onToggleMarket,
  marketPanel,
}: WorkspaceShellProps) {
  const { preview, close: closePreview } = usePreview()
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try {
      return localStorage.getItem('ats:sidebar-open') !== 'false'
    } catch {
      return true
    }
  })
  const [platform, setPlatform] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [deleting, setDeleting] = useState<{ id: string; title: string }>()
  const cancelDeleteRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const runningRoom = state?.rooms.find((item) => item.id === state.busyRoomId)
  const awaitingApproval = runningRoom?.messages.some((message) =>
    message.approvals?.some((approval) => approval.status === 'pending'),
  )
  const protectedRoom = (id: string) => id === state?.busyRoomId || id === state?.configuringRoomId
  const room = state?.rooms.find((item) => item.id === roomId)
  const rooms =
    state?.rooms.filter(
      (item) =>
        (item.messages.length > 0 || item.id === state.busyRoomId) &&
        (!query.trim() ||
          `${item.title} ${item.messages.map((message) => message.text).join(' ')}`
            .toLocaleLowerCase()
            .includes(query.trim().toLocaleLowerCase())),
    ) ?? []

  useEffect(() => {
    void window.desktop
      .getAppInfo()
      .then((info) => setPlatform(info.platform))
      .catch(() => {})
  }, [])

  useEffect(() => {
    const resize = () => {
      if ((marketOpen || preview) && window.innerWidth < 1200) setSidebarOpen(false)
    }
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [marketOpen, preview])

  useEffect(() => {
    try {
      localStorage.setItem('ats:sidebar-open', String(sidebarOpen))
    } catch {
      /* Layout also works without storage. */
    }
  }, [sidebarOpen])

  useEffect(() => {
    if (sidebarOpen && searchOpen) searchRef.current?.focus()
  }, [sidebarOpen, searchOpen])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 'b' &&
        !event.altKey &&
        !event.shiftKey &&
        !event.repeat
      ) {
        event.preventDefault()
        if (sidebarRef.current?.contains(document.activeElement)) toggleRef.current?.focus()
        setSidebarOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [])

  function showSearch() {
    setSidebarOpen(true)
    setSearchOpen(true)
    searchRef.current?.focus()
  }

  function revealRoom(id: string) {
    onSelect(id)
    if (window.innerWidth < 1200 && (marketOpen || preview)) setSidebarOpen(false)
  }

  function startRoom() {
    onNewRoom()
    if (window.innerWidth < 1200 && (marketOpen || preview)) setSidebarOpen(false)
  }

  const shortcut = platform === 'darwin' ? '⌘ B' : 'Ctrl B'

  return (
    <TooltipProvider delay={350}>
      <div className="desktop-shell flex h-dvh min-h-0 flex-col overflow-hidden bg-background text-foreground">
        <header className="window-toolbar flex h-12 shrink-0 items-center gap-2 bg-chrome pr-4">
          <div
            className={cn(
              'flex shrink-0 items-center gap-1',
              platform === 'darwin' ? 'pl-25' : 'pl-3',
            )}
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    ref={toggleRef}
                    variant="ghost"
                    size="icon"
                    className="toolbar-button"
                    aria-label={sidebarOpen ? '사이드바 접기' : '사이드바 펼치기'}
                    aria-expanded={sidebarOpen}
                    aria-controls="chat-sidebar"
                    onClick={() => setSidebarOpen((open) => !open)}
                  />
                }
              >
                <PanelLeft className="size-4" />
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {sidebarOpen ? '사이드바 접기' : '사이드바 펼치기'}
                <span className="ml-2 opacity-60">{shortcut}</span>
              </TooltipContent>
            </Tooltip>
          </div>
          <div className="mx-2 h-4 w-px shrink-0 bg-border/70" />
          <h1 className="min-w-0 flex-1 truncate text-[13px] font-medium">
            {watchlistOpen
              ? '관심종목'
              : newsOpen
                ? '급등일보'
                : alertsOpen
                  ? '알림'
                  : room?.messages.length
                    ? room.title
                    : '새 채팅'}
          </h1>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="toolbar-button"
                  aria-label={marketOpen ? '시장 위젯 닫기' : '시장 위젯 열기'}
                  aria-expanded={marketOpen}
                  onClick={() => {
                    if (preview) {
                      closePreview()
                      if (!marketOpen) onToggleMarket()
                    } else onToggleMarket()
                  }}
                />
              }
            >
              <PanelRight className="size-4" />
            </TooltipTrigger>
            <TooltipContent side="bottom">시장 위젯</TooltipContent>
          </Tooltip>
        </header>

        {runningRoom && (watchlistOpen || newsOpen || alertsOpen || roomId !== runningRoom.id) && (
          <button
            type="button"
            className="flex h-9 shrink-0 items-center justify-center gap-2 bg-muted/40 px-4 text-xs text-muted-foreground hover:bg-muted/70 hover:text-foreground"
            onClick={() => revealRoom(runningRoom.id)}
            aria-label="진행 중인 대화로 이동"
          >
            {awaitingApproval ? (
              <ShieldAlert className="size-3.5 text-amber-500" />
            ) : (
              <LoaderCircle className="size-3.5 animate-spin" />
            )}
            <span className="max-w-64 truncate">{runningRoom.title}</span>
            <span>
              · {awaitingApproval ? '승인 필요' : state?.cancelling ? '중단 중' : '응답 중'}
            </span>
            <span className="ml-2 text-foreground/70">대화 보기</span>
          </button>
        )}

        <div className="flex min-h-0 flex-1">
          <nav
            className="flex w-13 shrink-0 flex-col items-center gap-2 bg-chrome pt-2 pb-3"
            aria-label="워크스페이스 탐색"
          >
            <RailButton
              label="대화 목록"
              active={sidebarOpen}
              onClick={() => setSidebarOpen((open) => !open)}
            >
              <Home className="size-5" />
            </RailButton>
            <RailButton label="새 채팅" onClick={startRoom} disabled={!state}>
              <SquarePen className="size-4.5" />
            </RailButton>
            <RailButton label="대화 검색" onClick={showSearch}>
              <Search className="size-4.5" />
            </RailButton>
            <RailButton label="관심종목" active={watchlistOpen} onClick={onWatchlist}>
              <Star className="size-4.5" />
            </RailButton>
            <RailButton label="급등일보" active={newsOpen} onClick={onNews}>
              <Rocket className="size-4.5" />
            </RailButton>
            <RailButton label="일봉 차트" onClick={onChart}>
              <ChartCandlestick className="size-4.5" />
            </RailButton>
            <RailButton
              label={unacked ? `알림 · 미확인 ${unacked}건` : '알림'}
              active={alertsOpen}
              onClick={onAlerts}
            >
              <span className="relative">
                <Bell className="size-4.5" />
                {unacked > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-1.5 -right-2 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-red-500 px-[3px] text-[9px] leading-none font-semibold text-white tabular-nums ring-2 ring-chrome"
                  >
                    {unacked > 99 ? '99+' : unacked}
                  </span>
                )}
              </span>
            </RailButton>
            <div className="mt-auto" />
            <ProfileMenu
              onSettings={onSettings}
              shortcut={platform === 'darwin' ? '⌘ ,' : 'Ctrl ,'}
            />
          </nav>

          <aside
            ref={sidebarRef}
            id="chat-sidebar"
            aria-label="대화 사이드바"
            aria-hidden={!sidebarOpen}
            inert={!sidebarOpen}
            className={cn(
              'sidebar-panel shrink-0 overflow-hidden bg-sidebar transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none',
              sidebarOpen ? 'w-67 opacity-100' : 'w-0 opacity-0',
            )}
          >
            <div className="flex h-full w-67 flex-col px-3 pt-4 pb-3">
              <div className="mb-5 flex items-center justify-between px-2">
                <span className="text-[18px] font-semibold tracking-tight">ATS</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground"
                  aria-label="대화 검색 열기"
                  onClick={showSearch}
                >
                  <Search className="size-4" />
                </Button>
              </div>
              <Button
                variant="ghost"
                className="mb-5 h-9 justify-start gap-2.5 px-2 text-[13px] font-normal"
                disabled={!state}
                onClick={startRoom}
              >
                <SquarePen className="size-4 text-muted-foreground" />새 채팅
              </Button>
              {searchOpen && (
                <div className="relative mb-5 px-1">
                  <Search className="pointer-events-none absolute top-2.5 left-3 size-3.5 text-muted-foreground" />
                  <Input
                    ref={searchRef}
                    aria-label="대화 검색어"
                    placeholder="대화 검색…"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        setQuery('')
                        setSearchOpen(false)
                      }
                    }}
                    className="h-8 bg-background pl-8 pr-8 text-xs"
                  />
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="absolute top-1 right-2 text-muted-foreground"
                    aria-label="검색 닫기"
                    onClick={() => {
                      setQuery('')
                      setSearchOpen(false)
                    }}
                  >
                    <X />
                  </Button>
                </div>
              )}
              <div className="mb-2 flex items-center justify-between px-2 text-[11px] text-muted-foreground">
                <h2>{query ? '검색 결과' : '최근 대화'}</h2>
                <span className="text-[10px] tabular-nums">{rooms.length}</span>
              </div>
              <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto" aria-label="저장된 대화">
                {rooms.map((item) => (
                  <div
                    key={item.id}
                    className={cn(
                      'group flex items-center rounded-lg transition-colors',
                      roomId === item.id ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent/55',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => revealRoom(item.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2.5 text-left text-[12px] leading-4"
                      aria-current={roomId === item.id ? 'page' : undefined}
                      title={item.title}
                    >
                      {state?.busyRoomId === item.id && (
                        <LoaderCircle className="size-3 shrink-0 animate-spin text-muted-foreground" />
                      )}
                      <span className="truncate">{item.title}</span>
                    </button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="mr-1 shrink-0 text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                      aria-label={`${item.title} 삭제`}
                      disabled={protectedRoom(item.id)}
                      onClick={() => setDeleting({ id: item.id, title: item.title })}
                    >
                      <Trash2 className="size-3" />
                    </Button>
                  </div>
                ))}
                {rooms.length === 0 && (
                  <p className="px-2 py-4 text-xs leading-6 text-muted-foreground">
                    일치하는 대화가 없습니다.
                  </p>
                )}
              </nav>
            </div>
          </aside>

          <main className="workspace-content relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background min-[700px]:rounded-tl-xl">
            {children}
          </main>
          {preview ? <PreviewPanel /> : marketOpen && marketPanel}
        </div>
      </div>
      <AlertDialog.Root
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(undefined)
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/25 dark:bg-black/55" />
          <AlertDialog.Popup
            initialFocus={cancelDeleteRef}
            className="fixed top-1/2 left-1/2 z-50 w-[min(400px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border/70 bg-background p-6 text-foreground shadow-xl outline-none"
          >
            <AlertDialog.Title className="text-base font-semibold">
              대화를 삭제할까요?
            </AlertDialog.Title>
            <AlertDialog.Description className="mt-3 text-[13px] leading-6 text-muted-foreground">
              <span className="font-medium text-foreground">{deleting?.title}</span> 대화의 메시지가
              삭제됩니다. 삭제한 대화는 복구할 수 없습니다.
            </AlertDialog.Description>
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Close
                render={<Button ref={cancelDeleteRef} variant="outline" size="sm" />}
              >
                취소
              </AlertDialog.Close>
              <Button
                variant="destructive"
                size="sm"
                disabled={!deleting || protectedRoom(deleting.id)}
                onClick={() => {
                  if (deleting) onCommand({ type: 'delete-room', roomId: deleting.id })
                  setDeleting(undefined)
                }}
              >
                삭제
              </Button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </TooltipProvider>
  )
}

function RailButton({
  label,
  children,
  onClick,
  active,
  disabled,
}: {
  label: string
  children: ReactNode
  onClick: () => void
  active?: boolean
  disabled?: boolean
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
            className={cn(
              'rounded-xl text-muted-foreground',
              active && 'bg-foreground/7 text-foreground',
            )}
            aria-label={label}
            aria-pressed={active}
            onClick={onClick}
            disabled={disabled}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  )
}
