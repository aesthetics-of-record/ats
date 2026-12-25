import { Dialog } from '@base-ui/react/dialog'
import {
  Bell,
  BrainCircuit,
  Crosshair,
  Database,
  Landmark,
  Rocket,
  ScrollText,
  Settings2,
  Terminal,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { AgentSettings } from '@/components/agent-settings'
import { AlertSettings } from '@/components/alert-settings'
import { BrokerSettings } from '@/components/broker-settings'
import { ContextSettings } from '@/components/context-settings'
import { DataSettings } from '@/components/data-settings'
import { NewsSettings } from '@/components/news-settings'
import { ReadySettings } from '@/components/ready-settings'
import { SettingRow, SettingsGroup, SettingsHeader } from '@/components/settings-layout'
import { StockMentionSettings } from '@/components/stock-mentions'
import { TradingPrinciplesSettings } from '@/components/trading-principles-settings'
import { Button } from '@/components/ui/button'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { cn } from '@/lib/utils'
import type { AgentId, AgentSetupState } from '../../../shared/agents'
import type { ChatCommand, ChatState } from '../../../shared/desktop'

export type SettingsSection =
  | 'general'
  | 'principles'
  | 'ready'
  | 'alerts'
  | 'context'
  | 'news'
  | 'agents'
  | 'broker'
  | 'data'
type Section = SettingsSection
const LABELS: Record<Section, string> = {
  general: '일반',
  principles: '매매원칙',
  ready: '준비된 종목',
  alerts: '알림',
  context: 'AI 컨텍스트',
  news: '급등일보',
  agents: '에이전트',
  broker: '증권사',
  data: '데이터',
}

interface Props {
  agentRequested?: boolean
  brokerRequested?: boolean
  principlesRequested?: boolean
  newsRequested?: boolean
  /** Section to show when the dialog opens. */
  requested?: Section
  open: boolean
  onOpenChange: (open: boolean) => void
  setup?: AgentSetupState
  state?: ChatState
  busy: boolean
  theme: string
  onThemeChange: (theme: string) => void
  onSelect: (id: AgentId) => Promise<void>
  onCommand: (command: ChatCommand) => void
}

export function SettingsDialog({
  agentRequested,
  brokerRequested,
  principlesRequested,
  newsRequested,
  requested,
  open,
  onOpenChange,
  setup,
  state,
  busy,
  theme,
  onThemeChange,
  onSelect,
  onCommand,
}: Props) {
  const [section, setSection] = useState<Section>('general')
  const content = useRef<HTMLElement>(null)
  // A section opens at its top, not where the previous one was scrolled to.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the section changes
  useEffect(() => {
    content.current?.scrollTo({ top: 0 })
  }, [section])
  useEffect(() => {
    if (open && agentRequested) setSection('agents')
  }, [open, agentRequested])
  useEffect(() => {
    if (open && brokerRequested) setSection('broker')
  }, [open, brokerRequested])
  useEffect(() => {
    if (open && principlesRequested) setSection('principles')
  }, [open, principlesRequested])
  useEffect(() => {
    if (open && newsRequested) setSection('news')
  }, [open, newsRequested])
  useEffect(() => {
    if (open && requested) setSection(requested)
  }, [open, requested])
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/25 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 dark:bg-black/55 motion-reduce:transition-none" />
        <Dialog.Popup className="settings-dialog fixed top-1/2 left-1/2 z-50 flex h-[min(780px,calc(100dvh-48px))] w-[min(1040px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-3xl border border-border/60 bg-background text-foreground shadow-2xl outline-none transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none">
          <aside className="flex w-46 shrink-0 flex-col border-r border-border/40 bg-sidebar/70 p-3.5">
            <Dialog.Title className="px-3 pt-4 pb-8 text-[15px] font-semibold">설정</Dialog.Title>
            <Dialog.Description className="sr-only">
              앱 모양과 에이전트, 증권사 연결을 관리합니다.
            </Dialog.Description>
            <nav aria-label="설정 항목" className="space-y-1">
              {(
                [
                  { id: 'general', label: '일반', icon: Settings2 },
                  { id: 'principles', label: '매매원칙', icon: ScrollText },
                  { id: 'ready', label: '준비된 종목', icon: Crosshair },
                  { id: 'alerts', label: '알림', icon: Bell },
                  { id: 'context', label: 'AI 컨텍스트', icon: BrainCircuit },
                  { id: 'news', label: '급등일보', icon: Rocket },
                  { id: 'agents', label: '에이전트', icon: Terminal },
                  { id: 'broker', label: '증권사', icon: Landmark },
                  { id: 'data', label: '데이터', icon: Database },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-current={section === item.id ? 'page' : undefined}
                  onClick={() => setSection(item.id)}
                  className={cn(
                    'flex h-10 w-full items-center gap-2.5 rounded-xl px-3 text-left text-[13px] transition-colors hover:bg-sidebar-accent/65 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                    section === item.id ? 'bg-sidebar-accent font-medium' : 'text-muted-foreground',
                  )}
                >
                  <item.icon className="size-4" />
                  {item.label}
                </button>
              ))}
            </nav>
            <p className="mt-auto px-3 pb-1 text-[11px] text-muted-foreground/65">ATS · 0.1.0</p>
          </aside>
          <div className="relative min-w-0 flex-1">
            <Dialog.Close
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="absolute top-4 right-4 z-10 rounded-full! text-muted-foreground"
                  aria-label="설정 닫기"
                />
              }
            >
              <X className="size-4" />
            </Dialog.Close>
            <main
              ref={content}
              className="settings-content h-full overflow-y-auto px-7 pt-10 pb-12 sm:px-10"
              aria-label={`${LABELS[section]} 설정`}
            >
              {section === 'agents' ? (
                <>
                  <AgentSettings
                    setup={setup}
                    state={state}
                    busy={busy}
                    onSelect={onSelect}
                    onCommand={onCommand}
                  />
                  <SettingsGroup title="작업 권한">
                    <SettingRow
                      label="작업 승인"
                      htmlFor="agent-approval-mode"
                      description={
                        state?.approvalMode === 'auto'
                          ? '작업 승인 요청을 자동으로 허용하며, 내역은 대화에 남습니다.'
                          : '대화에서 작업 내용을 확인하고 승인하거나 거절합니다.'
                      }
                    >
                      <NativeSelect
                        id="agent-approval-mode"
                        size="sm"
                        value={state?.approvalMode ?? 'manual'}
                        disabled={!state}
                        onChange={(event) =>
                          onCommand({
                            type: 'approval-mode',
                            mode: event.target.value === 'auto' ? 'auto' : 'manual',
                          })
                        }
                      >
                        <NativeSelectOption value="manual">수동 승인</NativeSelectOption>
                        <NativeSelectOption value="auto">자동 승인</NativeSelectOption>
                      </NativeSelect>
                    </SettingRow>
                  </SettingsGroup>
                </>
              ) : section === 'data' ? (
                <DataSettings />
              ) : section === 'principles' ? (
                <TradingPrinciplesSettings />
              ) : section === 'ready' ? (
                <ReadySettings
                  setup={setup}
                  onPrinciples={() => setSection('principles')}
                  onAlertSettings={() => setSection('alerts')}
                />
              ) : section === 'alerts' ? (
                <AlertSettings onReadySettings={() => setSection('ready')} />
              ) : section === 'context' ? (
                <ContextSettings />
              ) : section === 'news' ? (
                <NewsSettings setup={setup} />
              ) : section === 'broker' ? (
                <BrokerSettings />
              ) : (
                <>
                  <SettingsHeader title="일반" />
                  <SettingsGroup title="화면">
                    <SettingRow
                      label="테마"
                      htmlFor="settings-theme"
                      description="앱의 화면 밝기를 선택합니다."
                    >
                      <NativeSelect
                        id="settings-theme"
                        aria-label="앱 테마"
                        value={theme}
                        onChange={(event) => onThemeChange(event.target.value)}
                        size="sm"
                      >
                        <NativeSelectOption value="light">라이트</NativeSelectOption>
                        <NativeSelectOption value="dark">다크</NativeSelectOption>
                      </NativeSelect>
                    </SettingRow>
                  </SettingsGroup>
                  <StockMentionSettings />
                </>
              )}
            </main>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
