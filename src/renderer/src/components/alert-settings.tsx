import {
  BellRing,
  Bot,
  Check,
  CircleAlert,
  CircleCheck,
  ExternalLink,
  Hash,
  ImageIcon,
  LoaderCircle,
  MessagesSquare,
  Search,
  Send,
  Unplug,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import {
  ALERT_KIND_HINTS,
  ALERT_KIND_LABELS,
  ALERT_KINDS,
  ALERT_OUTPUT_LABELS,
  ALERT_OUTPUTS,
  type AlertCommand,
  type AlertOutput,
  type AlertState,
  CHANNEL_IDS,
  CHANNEL_LABELS,
  type ChannelId,
  type ChannelStatus,
  RENOTIFY_MINUTES,
  STICKY_POSITION_LABELS,
  STICKY_POSITIONS,
  type StickyPosition,
  type TelegramChat,
} from '../../../shared/alerts'
import { useAlerts } from '../lib/use-alerts'
import { ipcError } from '../lib/use-ready'
import { cn } from '../lib/utils'
import { SettingRow, SettingsGroup, SettingsHeader, SettingsSwitch } from './settings-layout'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

type Run = (command: AlertCommand) => Promise<string | undefined>

const stamp = (value?: string) =>
  value
    ? new Date(value).toLocaleString('ko-KR', {
        timeZone: 'Asia/Seoul',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : ''

/** Why a system notification may not stay on screen, per platform. */
function guide(platform: string): { title: string; steps: string[] } {
  if (platform === 'darwin')
    return {
      title: 'macOS에서 알림이 안 보이거나 금방 사라질 때',
      steps: [
        '시스템 설정 › 알림 › ATS에서 "알림 허용"이 켜져 있어야 합니다.',
        '알림 스타일이 "임시"(예전 이름: 배너)이면 약 5초 뒤 사라집니다. "지속적 표시"로 바꾸면 닫을 때까지 남습니다.',
        '집중 모드(방해 금지)가 켜져 있으면 허용한 앱의 알림만 보입니다.',
        '화면이 꺼져 있거나 잠겨 있으면 화면에 뜨지 않고 알림 센터에만 쌓입니다.',
      ],
    }
  if (platform === 'win32')
    return {
      title: 'Windows에서 알림이 안 보일 때',
      steps: [
        '설정 › 시스템 › 알림에서 ATS 알림이 켜져 있어야 합니다.',
        '방해 금지(집중 지원)가 켜져 있으면 알림 센터에만 쌓입니다.',
      ],
    }
  return {
    title: '알림이 안 보일 때',
    steps: ['데스크탑 환경의 알림 설정에서 ATS 알림이 허용되어 있는지 확인해 주세요.'],
  }
}

/** A small screen whose four corners pick where the alert stack appears. */
function PositionPicker({
  value,
  disabled,
  onChange,
}: {
  value: StickyPosition
  disabled?: boolean
  onChange: (value: StickyPosition) => void
}) {
  return (
    <div
      role="radiogroup"
      aria-label="고정 알림 위치"
      className={cn(
        'relative h-[52px] w-[84px] shrink-0 rounded-lg border border-foreground/15 bg-muted/50',
        disabled && 'opacity-50',
      )}
    >
      {STICKY_POSITIONS.map((position) => (
        // biome-ignore lint/a11y/useSemanticElements: corner buttons of a picture of the screen
        <button
          key={position}
          type="button"
          role="radio"
          aria-checked={value === position}
          aria-label={STICKY_POSITION_LABELS[position]}
          title={STICKY_POSITION_LABELS[position]}
          disabled={disabled}
          onClick={() => onChange(position)}
          className={cn(
            'absolute h-[18px] w-[30px] rounded-[5px] border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[#3478f6]/40',
            position.startsWith('top') ? 'top-1' : 'bottom-1',
            position.endsWith('right') ? 'right-1' : 'left-1',
            value === position
              ? 'border-[#3478f6] bg-[#3478f6]'
              : 'border-foreground/15 bg-background hover:border-foreground/35',
          )}
        />
      ))}
    </div>
  )
}

const CHANNEL_STYLE: Record<ChannelId, { color: string; icon: ReactNode }> = {
  slack: { color: '#4A154B', icon: <Hash className="size-4" /> },
  discord: { color: '#5865F2', icon: <MessagesSquare className="size-4" /> },
  telegram: { color: '#229ED9', icon: <Send className="size-4" /> },
}
const CHANNEL_GUIDE: Record<
  ChannelId,
  { placeholder: string; field: string; steps: string[]; link: { label: string; url: string } }
> = {
  slack: {
    field: 'Webhook URL',
    placeholder: 'https://hooks.slack.com/services/…',
    steps: [
      'api.slack.com/apps 에서 Create New App → From scratch 로 앱을 만듭니다.',
      'Incoming Webhooks 를 켜고 Add New Webhook to Workspace 에서 알림 받을 채널을 고릅니다.',
      '만들어진 Webhook URL을 복사해 위 칸에 붙여 넣습니다.',
    ],
    link: { label: 'Slack 앱 관리 열기', url: 'https://api.slack.com/apps' },
  },
  discord: {
    field: '웹후크 URL',
    placeholder: 'https://discord.com/api/webhooks/…',
    steps: [
      '알림 받을 채널의 채널 편집 › 연동 › 웹후크에서 새 웹후크를 만듭니다.',
      '웹후크 URL 복사를 눌러 위 칸에 붙여 넣습니다.',
    ],
    link: {
      label: 'Discord 웹후크 안내',
      url: 'https://support.discord.com/hc/ko/articles/228383668',
    },
  },
  telegram: {
    field: '봇 토큰',
    placeholder: '123456789:AA…',
    steps: [
      '텔레그램에서 @BotFather 에게 /newbot 을 보내 봇을 만들고 토큰을 복사합니다.',
      '토큰을 위 칸에 붙여 넣고 연결합니다.',
      '만든 봇과의 대화방에서 /start 를 보냅니다(그룹·채널이면 봇을 초대). 그다음 "채팅 찾기"로 알림 받을 채팅을 고릅니다.',
    ],
    link: { label: 'BotFather 열기', url: 'https://t.me/BotFather' },
  },
}

const SLACK_BOT_STEPS = [
  'api.slack.com/apps 에서 지금 Webhook을 만든 앱을 엽니다.',
  'OAuth & Permissions › Bot Token Scopes에 files:write 를 추가하고, 위쪽의 Install(또는 Reinstall) to Workspace를 누릅니다.',
  '같은 화면의 Bot User OAuth Token(xoxb-…)을 복사해 붙여 넣습니다.',
  '알림 채널에서 /invite @앱이름 으로 봇을 채널에 초대합니다.',
  '채널 이름을 눌러 맨 아래의 채널 ID(C로 시작)를 복사해 붙여 넣습니다. 연결할 때 예시 차트를 한 번 올려 확인합니다.',
]

function ChannelCard({
  status,
  secure,
  run,
}: {
  status: ChannelStatus
  secure: boolean
  run: Run
}) {
  const id = status.id
  const info = CHANNEL_GUIDE[id]
  const [secret, setSecret] = useState('')
  const [chatId, setChatId] = useState('')
  const [busy, setBusy] = useState<
    'connect' | 'test' | 'chats' | 'chat' | 'disconnect' | 'bot' | 'bot-disconnect'
  >()
  const [notice, setNotice] = useState<{ ok: boolean; text: string }>()
  const [chats, setChats] = useState<TelegramChat[]>()
  const [replacing, setReplacing] = useState(false)
  const [botToken, setBotToken] = useState('')
  const [botChannel, setBotChannel] = useState('')
  const [botReplacing, setBotReplacing] = useState(false)
  const needsChat = id === 'telegram' && status.configured && !status.chatId
  const live = status.configured && status.enabled && !needsChat

  async function act(kind: NonNullable<typeof busy>, command: AlertCommand, done: string) {
    setBusy(kind)
    setNotice(undefined)
    const failure = await run(command)
    setBusy(undefined)
    setNotice(failure ? { ok: false, text: failure } : { ok: true, text: done })
    return !failure
  }
  async function connect() {
    if (
      await act(
        'connect',
        { type: 'connect', channel: id, secret },
        id === 'telegram'
          ? '봇을 연결했습니다. 이제 알림 받을 채팅을 골라 주세요.'
          : '연결했습니다. 채널에 확인 메시지를 보냈습니다.',
      )
    ) {
      setSecret('')
      setReplacing(false)
    }
  }
  async function findChats() {
    setBusy('chats')
    setNotice(undefined)
    try {
      const found = await window.desktop.getTelegramChats()
      setChats(found)
      if (!found.length)
        setNotice({
          ok: false,
          text: '봇에게 온 메시지가 없습니다. 봇과의 대화방에서 /start 를 보낸 뒤 다시 찾아 주세요.',
        })
    } catch (cause) {
      setNotice({ ok: false, text: ipcError(cause, '채팅을 찾지 못했습니다.') })
    } finally {
      setBusy(undefined)
    }
  }
  async function connectBot() {
    if (
      await act(
        'bot',
        { type: 'slack-bot', token: botToken, channelId: botChannel },
        '봇을 연결했습니다. 앞으로 종목 알림에 차트 이미지를 함께 올립니다.',
      )
    ) {
      setBotToken('')
      setBotChannel('')
      setBotReplacing(false)
    }
  }
  async function pick(chat: { id: string; title?: string }) {
    if (
      await act(
        'chat',
        { type: 'channel', channel: 'telegram', chatId: chat.id, chatTitle: chat.title },
        '이 채팅으로 알림을 보냅니다. 확인 메시지를 보냈습니다.',
      )
    ) {
      setChats(undefined)
      setChatId('')
    }
  }

  const form = (
    <form
      className="mt-3.5 flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        void connect()
      }}
    >
      <Input
        type="password"
        aria-label={`${CHANNEL_LABELS[id]} ${info.field}`}
        placeholder={info.placeholder}
        value={secret}
        onChange={(event) => setSecret(event.target.value)}
        autoComplete="off"
        spellCheck={false}
        className="flex-1 font-mono"
      />
      <Button type="submit" size="sm" disabled={!secret.trim() || !secure || busy === 'connect'}>
        {busy === 'connect' && <LoaderCircle className="animate-spin" />}
        연결
      </Button>
      {replacing && (
        <Button type="button" size="sm" variant="ghost" onClick={() => setReplacing(false)}>
          취소
        </Button>
      )}
    </form>
  )

  return (
    <div className="px-5 py-4.5">
      <div className="flex items-center gap-3">
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-[11px] text-white"
          style={{ background: CHANNEL_STYLE[id].color }}
        >
          {CHANNEL_STYLE[id].icon}
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-[13px] font-medium">
            {CHANNEL_LABELS[id]}
            <span
              className={cn(
                'inline-flex h-[18px] items-center gap-1 rounded-full px-1.5 text-[10px] font-medium',
                live
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : status.configured
                    ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                    : 'bg-muted text-muted-foreground',
              )}
            >
              {live
                ? '연결됨'
                : needsChat
                  ? '채팅 선택 필요'
                  : status.configured
                    ? '전송 꺼짐'
                    : '연결 안 됨'}
            </span>
          </p>
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
            {status.configured
              ? [
                  status.label,
                  id === 'telegram' && status.chatId
                    ? `채팅 ${status.chatTitle ?? status.chatId}`
                    : undefined,
                  `${info.field} ${status.hint ?? ''}`,
                  status.lastOkAt ? `마지막 전송 ${stamp(status.lastOkAt)}` : undefined,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : id === 'telegram'
                ? '봇 토큰으로 연결합니다. 나중에 봇 명령도 이 봇으로 받습니다.'
                : '채널의 Incoming Webhook 주소로 연결합니다.'}
          </p>
        </div>
        {status.configured && (
          <SettingsSwitch
            aria-label={`${CHANNEL_LABELS[id]}로 알림 보내기`}
            checked={status.enabled}
            onCheckedChange={(enabled) =>
              void act(
                'chat',
                { type: 'channel', channel: id, enabled },
                enabled ? '알림 전송을 켰습니다.' : '알림 전송을 껐습니다.',
              )
            }
          />
        )}
      </div>

      {status.lastError && (
        <p className="mt-3 flex items-start gap-1.5 rounded-lg bg-destructive/5 px-3 py-2 text-[11px] leading-5 text-destructive">
          <CircleAlert className="mt-[3px] size-3.5 shrink-0" />
          <span>
            {status.lastError}
            {status.lastErrorAt ? ` (${stamp(status.lastErrorAt)})` : ''}
          </span>
        </p>
      )}

      {!status.configured || replacing ? (
        form
      ) : (
        <>
          {id === 'telegram' && (
            <div className="mt-3.5 rounded-xl bg-muted/45 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[12px] font-medium">알림 받을 채팅</span>
                <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                  {status.chatId
                    ? `${status.chatTitle ?? ''} ${status.chatId}`.trim()
                    : '아직 고르지 않았습니다'}
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy === 'chats'}
                  onClick={() => void findChats()}
                >
                  {busy === 'chats' ? <LoaderCircle className="animate-spin" /> : <Search />}
                  채팅 찾기
                </Button>
              </div>
              {chats && chats.length > 0 && (
                <ul className="mt-2 divide-y divide-border/60 overflow-hidden rounded-lg border bg-background">
                  {chats.map((chat) => (
                    <li key={chat.id}>
                      <button
                        type="button"
                        disabled={busy === 'chat'}
                        onClick={() => void pick(chat)}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted/60"
                      >
                        <span className="min-w-0 flex-1 truncate font-medium">{chat.title}</span>
                        <span className="text-[10px] text-muted-foreground">
                          {chat.type === 'private'
                            ? '개인'
                            : chat.type === 'channel'
                              ? '채널'
                              : '그룹'}
                        </span>
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {chat.id}
                        </span>
                        {status.chatId === chat.id && <Check className="size-3.5" />}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <form
                className="mt-2 flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  void pick({ id: chatId.trim() })
                }}
              >
                <Input
                  aria-label="텔레그램 채팅 ID"
                  placeholder="채팅 ID 직접 입력 (예: 123456789, -1001234567890, @채널이름)"
                  value={chatId}
                  onChange={(event) => setChatId(event.target.value)}
                  spellCheck={false}
                  className="flex-1 font-mono"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  disabled={!chatId.trim() || busy === 'chat'}
                >
                  지정
                </Button>
              </form>
            </div>
          )}
          {id === 'slack' && (
            <div className="mt-3.5 rounded-xl bg-muted/45 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <ImageIcon className="size-3.5 text-muted-foreground" />
                <span className="text-[12px] font-medium">차트 이미지 첨부</span>
                <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                  {status.bot
                    ? [
                        status.bot.label,
                        `채널 ${status.bot.channelId}`,
                        `봇 토큰 ${status.bot.hint}`,
                        status.bot.lastOkAt
                          ? `마지막 이미지 ${stamp(status.bot.lastOkAt)}`
                          : undefined,
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : 'Webhook은 이미지를 보낼 수 없어 봇 토큰을 연결하면 차트를 올립니다'}
                </span>
                {status.bot && !botReplacing && (
                  <>
                    <Button size="xs" variant="ghost" onClick={() => setBotReplacing(true)}>
                      봇 바꾸기
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="text-muted-foreground"
                      disabled={busy === 'bot-disconnect'}
                      onClick={() =>
                        void act(
                          'bot-disconnect',
                          { type: 'slack-bot-disconnect' },
                          '봇 연결을 해제했습니다. 알림은 Webhook으로 글만 보냅니다.',
                        )
                      }
                    >
                      해제
                    </Button>
                  </>
                )}
              </div>
              {status.bot?.lastError && (
                <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-5 text-destructive">
                  <CircleAlert className="mt-[3px] size-3.5 shrink-0" />
                  <span>
                    {status.bot.lastError}
                    {status.bot.lastErrorAt ? ` (${stamp(status.bot.lastErrorAt)})` : ''}
                  </span>
                </p>
              )}
              {(!status.bot || botReplacing) && (
                <>
                  <form
                    className="mt-2 flex flex-wrap items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void connectBot()
                    }}
                  >
                    <Input
                      type="password"
                      aria-label="Slack 봇 토큰"
                      placeholder="xoxb-…"
                      value={botToken}
                      onChange={(event) => setBotToken(event.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                      className="min-w-48 flex-[2] font-mono"
                    />
                    <Input
                      aria-label="Slack 채널 ID"
                      placeholder="채널 ID (C…)"
                      value={botChannel}
                      onChange={(event) => setBotChannel(event.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                      className="min-w-32 flex-1 font-mono"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      variant="outline"
                      disabled={!botToken.trim() || !botChannel.trim() || !secure || busy === 'bot'}
                    >
                      {busy === 'bot' && <LoaderCircle className="animate-spin" />}봇 연결
                    </Button>
                    {botReplacing && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setBotReplacing(false)}
                      >
                        취소
                      </Button>
                    )}
                  </form>
                  <details className="mt-2 text-[11px] leading-5 text-muted-foreground">
                    <summary className="w-fit cursor-pointer hover:text-foreground">
                      봇 토큰 만드는 방법
                    </summary>
                    <ol className="mt-2 list-decimal space-y-1 pl-4">
                      {SLACK_BOT_STEPS.map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                  </details>
                </>
              )}
            </div>
          )}
          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={needsChat || busy === 'test'}
              onClick={() =>
                void act(
                  'test',
                  { type: 'test', output: id },
                  '테스트 메시지를 보냈습니다. 채널을 확인해 주세요.',
                )
              }
            >
              {busy === 'test' ? <LoaderCircle className="animate-spin" /> : <Send />}
              테스트 전송
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setReplacing(true)}>
              {info.field} 바꾸기
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto text-muted-foreground"
              disabled={busy === 'disconnect'}
              onClick={() =>
                void act('disconnect', { type: 'disconnect', channel: id }, '연결을 해제했습니다.')
              }
            >
              <Unplug />
              연결 해제
            </Button>
          </div>
        </>
      )}

      {notice && (
        <p
          role={notice.ok ? 'status' : 'alert'}
          className={cn(
            'mt-3 flex items-start gap-1.5 text-[11px] leading-5',
            notice.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-destructive',
          )}
        >
          {notice.ok ? (
            <CircleCheck className="mt-[3px] size-3.5 shrink-0" />
          ) : (
            <CircleAlert className="mt-[3px] size-3.5 shrink-0" />
          )}
          {notice.text}
        </p>
      )}

      {(!status.configured || replacing) && (
        <details className="mt-3 text-[11px] leading-5 text-muted-foreground">
          <summary className="w-fit cursor-pointer hover:text-foreground">연결 방법</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-4">
            {info.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <button
            type="button"
            className="mt-2 inline-flex items-center gap-1 text-[#3478f6] underline-offset-2 hover:underline"
            onClick={() => void window.desktop.openExternal(info.link.url).catch(() => {})}
          >
            {info.link.label}
            <ExternalLink className="size-3" />
          </button>
        </details>
      )}
    </div>
  )
}

function available(state: AlertState, output: AlertOutput) {
  if (output === 'desktop') return state.settings.desktop.enabled && state.desktop.supported
  if (output === 'sticky') return state.settings.sticky.enabled
  const channel = state.channels[output]
  return channel.configured && channel.enabled && (output !== 'telegram' || Boolean(channel.chatId))
}

/** Alerts: where each kind goes, the system notification check, and chat channel connections. */
export function AlertSettings({ onReadySettings }: { onReadySettings: () => void }) {
  const { state, error, command, run } = useAlerts()
  const [testing, setTesting] = useState<'desktop' | 'sticky'>()
  const [testedAt, setTestedAt] = useState(0)
  if (!state) return <p className="text-sm text-muted-foreground">설정을 불러오는 중…</p>
  const { settings, desktop } = state
  const save = (patch: Extract<AlertCommand, { type: 'settings' }>['settings']) =>
    void command({ type: 'settings', settings: patch })
  const help = guide(desktop.platform)
  const result = desktop.last && Date.parse(desktop.last.at) >= testedAt ? desktop.last : undefined

  async function test(output: 'desktop' | 'sticky') {
    setTesting(output)
    if (output === 'desktop') setTestedAt(Date.now() - 500)
    await command({ type: 'test', output })
    setTimeout(() => setTesting(undefined), 900)
  }

  return (
    <>
      <SettingsHeader
        title="알림"
        description="준비된 종목의 특이점과 AI 분석, 급등일보, 강제 매도를 어디로 알릴지 정합니다. 고정 알림은 확인을 누를 때까지 화면에 남습니다."
      />
      {error && (
        <p
          role="alert"
          className="mb-6 rounded-lg bg-destructive/5 px-3 py-2 text-xs leading-5 text-destructive"
        >
          {error}
        </p>
      )}

      <SettingsGroup
        title="고정 알림"
        caption="다른 앱 위에 떠 있는 ATS 자체 알림 창입니다. 시스템의 알림 스타일이나 집중 모드와 상관없이, 알림마다 확인을 누르거나 열어 볼 때까지 사라지지 않습니다. 앱을 다시 켜도 확인하지 않은 알림은 다시 나타납니다."
      >
        <SettingRow
          label="확인할 때까지 화면에 고정"
          htmlFor="alerts-sticky"
          description="아래 '알림 종류별 경로'에서 고정 알림으로 보낼 종류를 고릅니다."
        >
          <SettingsSwitch
            id="alerts-sticky"
            checked={settings.sticky.enabled}
            onCheckedChange={(enabled) => save({ sticky: { enabled } })}
          />
        </SettingRow>
        <SettingRow
          label="표시 위치"
          description={`ATS 창이 있는 모니터의 ${STICKY_POSITION_LABELS[settings.sticky.position]}에 쌓입니다.`}
        >
          <PositionPicker
            value={settings.sticky.position}
            disabled={!settings.sticky.enabled}
            onChange={(position) => save({ sticky: { position } })}
          />
        </SettingRow>
        <SettingRow
          label="확인하지 않으면 다시 알리기"
          htmlFor="alerts-renotify"
          description="확인하지 않은 고정 알림이 남아 있으면 이 간격으로 소리와 시스템 알림을 다시 보냅니다."
        >
          <NativeSelect
            id="alerts-renotify"
            size="sm"
            disabled={!settings.sticky.enabled}
            value={settings.renotifyMinutes}
            onChange={(event) => save({ renotifyMinutes: Number(event.target.value) })}
          >
            {RENOTIFY_MINUTES.map((minutes) => (
              <NativeSelectOption key={minutes} value={minutes}>
                {minutes ? `${minutes}분마다` : '다시 알리지 않음'}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SettingRow>
        <SettingRow
          label="고정 알림 확인"
          description="테스트 알림을 하나 띄웁니다. 확인을 누르면 사라집니다."
        >
          <Button
            size="sm"
            variant="outline"
            disabled={testing === 'sticky'}
            onClick={() => void test('sticky')}
          >
            {testing === 'sticky' ? <LoaderCircle className="animate-spin" /> : <BellRing />}
            테스트 알림
          </Button>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="시스템 알림">
        <SettingRow
          label="시스템 알림"
          htmlFor="alerts-desktop"
          description={
            !desktop.supported
              ? '이 시스템은 데스크탑 알림을 지원하지 않습니다.'
              : desktop.last
                ? desktop.last.ok
                  ? `마지막 알림 ${stamp(desktop.last.at)} · 시스템이 정상적으로 받았습니다.`
                  : `마지막 알림 ${stamp(desktop.last.at)} 실패 · ${desktop.last.error ?? ''}`
                : '운영체제의 알림 센터로 보냅니다. 알림을 누르면 해당 화면이 열립니다.'
          }
        >
          <SettingsSwitch
            id="alerts-desktop"
            checked={settings.desktop.enabled}
            disabled={!desktop.supported}
            onCheckedChange={(enabled) => save({ desktop: { enabled } })}
          />
        </SettingRow>
        <SettingRow
          label="알림 소리"
          htmlFor="alerts-sound"
          description="시스템 알림이 꺼져 있어도 고정 알림이 뜰 때 소리를 냅니다."
        >
          <SettingsSwitch
            id="alerts-sound"
            checked={settings.desktop.sound}
            onCheckedChange={(sound) => save({ desktop: { sound } })}
          />
        </SettingRow>
        <SettingRow
          label="알림 테스트"
          description={
            result ? (
              result.ok ? (
                <span className="text-emerald-700 dark:text-emerald-300">
                  시스템이 알림을 받았습니다. 화면에 보이지 않았다면 아래 점검 항목을 확인해 주세요.
                </span>
              ) : (
                <span className="text-destructive">알림을 표시하지 못했습니다: {result.error}</span>
              )
            ) : (
              '시스템 알림을 하나 보내고, 시스템이 받았는지 확인합니다.'
            )
          }
        >
          <Button
            size="sm"
            variant="outline"
            disabled={!desktop.supported || testing === 'desktop'}
            onClick={() => void test('desktop')}
          >
            {testing === 'desktop' ? <LoaderCircle className="animate-spin" /> : <BellRing />}
            테스트 알림
          </Button>
        </SettingRow>
        <SettingRow
          label="알림 권한 · 스타일"
          description={
            desktop.platform === 'darwin'
              ? '시스템 설정의 ATS 알림 화면을 엽니다. 허용 여부와 알림 스타일은 macOS가 관리하므로 그곳에서 바꿉니다.'
              : '운영체제의 알림 설정을 엽니다.'
          }
        >
          <Button
            size="sm"
            variant="outline"
            onClick={() => void command({ type: 'system-settings' })}
          >
            <ExternalLink />
            시스템 설정 열기
          </Button>
        </SettingRow>
        <div className="settings-card-body">
          <p className="text-[12px] font-medium">{help.title}</p>
          <ol className="mt-2 list-decimal space-y-1 pl-4 text-[12px] leading-6 text-muted-foreground">
            {help.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className="mt-2.5 text-[12px] leading-6 text-muted-foreground">
            놓치면 안 되는 알림은 시스템 알림에만 맡기지 말고 고정 알림을 함께 켜 두세요.
            {desktop.platform === 'darwin' && !desktop.packaged
              ? ' 지금은 서명되지 않은 개발 빌드라 macOS가 시스템 알림을 표시하지 않을 수 있습니다.'
              : ''}
          </p>
        </div>
      </SettingsGroup>

      <section className="settings-group" aria-label="알림 종류별 경로">
        <h3 className="settings-group-title">알림 종류별 경로</h3>
        <div className="settings-card overflow-x-auto!">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="text-[11px] whitespace-nowrap text-muted-foreground">
                <th className="py-3 pr-3 pl-5 font-normal">알림</th>
                {ALERT_OUTPUTS.map((output) => (
                  <th key={output} className="px-2 text-center font-normal">
                    <span className={cn(!available(state, output) && 'opacity-50')}>
                      {ALERT_OUTPUT_LABELS[output]}
                    </span>
                    {!available(state, output) && (
                      <span className="block text-[10px] font-normal opacity-70">
                        {output === 'desktop' || output === 'sticky' ? '꺼짐' : '연결 안 됨'}
                      </span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ALERT_KINDS.map((kind) => (
                <tr key={kind} className="border-t border-border/50">
                  <td className="py-3 pr-3 pl-5">
                    <span className="block text-[13px] font-medium">{ALERT_KIND_LABELS[kind]}</span>
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">
                      {ALERT_KIND_HINTS[kind]}
                    </span>
                  </td>
                  {ALERT_OUTPUTS.map((output) => {
                    const on = settings.routes[kind][output]
                    const usable = available(state, output)
                    return (
                      <td key={output} className="px-2 text-center">
                        {/* biome-ignore lint/a11y/useSemanticElements: a cell-sized checkbox */}
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={on}
                          aria-label={`${ALERT_KIND_LABELS[kind]} → ${ALERT_OUTPUT_LABELS[output]}`}
                          title={
                            usable
                              ? undefined
                              : `${ALERT_OUTPUT_LABELS[output]}${
                                  output === 'desktop' || output === 'sticky'
                                    ? '을 켜면'
                                    : '를 연결하면'
                                } 이 경로로 보냅니다`
                          }
                          onClick={() => save({ routes: { [kind]: { [output]: !on } } })}
                          className={cn(
                            'route-check',
                            on && 'route-check-on',
                            !usable && 'opacity-45',
                          )}
                        >
                          <Check className="size-3" strokeWidth={3} />
                        </button>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="settings-caption">
          급등일보 알림은 설정 › 급등일보에서 켜고 강도 기준을 정하며, 준비된 종목 알림의 조건은{' '}
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={onReadySettings}
          >
            설정 › 준비된 종목
          </button>
          에서 정합니다. 꺼져 있거나 연결되지 않은 경로는 체크해 두어도 보내지 않습니다.
        </p>
      </section>

      <SettingsGroup
        title="외부 채널"
        caption={
          state.secureStorage
            ? '웹후크 주소와 봇 토큰은 운영체제 보안 저장소로 암호화해 이 컴퓨터에만 저장하며, 화면에 다시 표시하지 않습니다. 알림에는 종목명·가격·분석 요약이 담기므로 본인만 보는 채널에 연결하세요.'
            : '운영체제 보안 저장소를 사용할 수 없어 채널을 연결할 수 없습니다. 키체인 잠금을 해제한 뒤 앱을 다시 실행해 주세요.'
        }
      >
        <SettingRow
          label="종목 알림에 차트·거래대금 첨부"
          htmlFor="alerts-charts"
          description="일봉 150개 · 월봉 최대 150개 · 당일 3분봉 전체를 이미지로, 현재 거래대금 · 1년 최고 대비 · 3분봉 최고 거래대금을 글로 함께 보냅니다. Slack은 아래에서 봇 토큰을 연결해야 이미지가 붙습니다."
        >
          <SettingsSwitch
            id="alerts-charts"
            checked={settings.charts}
            onCheckedChange={(charts) => save({ charts })}
          />
        </SettingRow>
        {CHANNEL_IDS.map((id) => (
          <ChannelCard
            key={id}
            status={state.channels[id]}
            secure={state.secureStorage}
            run={run}
          />
        ))}
      </SettingsGroup>

      <SettingsGroup
        title="원격 명령"
        caption="지금은 알림 보내기만 동작합니다. 명령 수신은 텔레그램에 연결한 봇을 그대로 쓰도록 준비되어 있으며, Slack·Discord는 그때 봇 토큰을 추가로 연결하게 됩니다."
      >
        <div className="settings-card-body">
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-muted text-muted-foreground">
              <Bot className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-2 text-[13px] font-medium">
                채팅에서 ATS 조작하기
                <span className="inline-flex h-[18px] items-center rounded-full bg-muted px-1.5 text-[10px] font-medium text-muted-foreground">
                  준비 중
                </span>
              </p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                연결한 채널에서 봇에게 명령을 보내 현황을 받거나 종목을 등록합니다.
              </p>
            </div>
          </div>
          <ul className="mt-3.5 grid gap-1.5 text-[12px] text-muted-foreground">
            {[
              ['/현황', '준비된 종목·관찰종목의 현재가와 오늘 특이점'],
              ['/분석 종목명', '그 종목을 지금 AI로 분석해 결과 받기'],
              ['/등록 종목명', 'AI가 조건을 확인하고 관찰종목·준비된 종목에 등록'],
            ].map(([name, text]) => (
              <li key={name} className="flex items-baseline gap-2.5">
                <code className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground/80">
                  {name}
                </code>
                <span>{text}</span>
              </li>
            ))}
          </ul>
        </div>
      </SettingsGroup>
    </>
  )
}
