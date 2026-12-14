import { Download, ExternalLink, LoaderCircle, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { SettingsGroup, SettingsHeader } from '@/components/settings-layout'
import { Button } from '@/components/ui/button'
import { AGENTS, type AgentId, type AgentSetupState } from '../../../shared/agents'
import type { ChatCommand, ChatState } from '../../../shared/desktop'

interface Props {
  setup?: AgentSetupState
  state?: ChatState
  busy: boolean
  onSelect: (id: AgentId) => Promise<void>
  onCommand: (command: ChatCommand) => void
}

export function AgentSettings({ setup, state, busy, onSelect, onCommand }: Props) {
  const [error, setError] = useState<string>()
  const locked = busy || state?.connection === 'starting' || state?.connection === 'authenticating'
  async function run(operation: () => Promise<unknown>) {
    setError(undefined)
    try {
      await operation()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '요청을 처리하지 못했습니다.')
    }
  }

  return (
    <>
      <SettingsHeader
        title="에이전트"
        description="새 대화에 사용할 에이전트를 선택합니다."
        action={
          <Button
            variant="ghost"
            size="icon-sm"
            className="mt-1 text-muted-foreground"
            title="설치 상태 다시 확인"
            aria-label="설치 상태 다시 확인"
            disabled={setup?.scanning || Boolean(setup?.installing)}
            onClick={() => void run(() => window.desktop.manageAgent({ type: 'refresh' }))}
          >
            <RefreshCw className={setup?.scanning ? 'animate-spin' : ''} />
          </Button>
        }
      />

      <SettingsGroup
        title="기본 에이전트"
        caption="기존 대화는 처음 선택한 에이전트로 열립니다. 실행 파일은 설치 시 현재 OS와 CPU에 맞춰 다운로드합니다."
      >
        <fieldset className="min-w-0">
          <legend className="sr-only">사용할 에이전트</legend>
          <div className="divide-y divide-border/60">
            {!setup && (
              <p className="p-5 text-sm text-muted-foreground">설치 상태를 확인하고 있습니다…</p>
            )}
            {setup?.agents.map((agent) => {
              const active = state?.agentId === agent.id
              const ready = active && agent.available && state.connection === 'ready'
              const authenticating = active && state.connection === 'authenticating'
              const connecting = active && state.connection === 'starting'
              const installing = setup.installing === agent.id
              const name = AGENTS[agent.id].name
              const source = '앱에 설치됨'
              const status = !agent.available
                ? agent.needsRepair
                  ? '필수 실행 파일 누락 · 복구 필요'
                  : '설치 필요'
                : ready
                  ? state.account || '연결됨'
                  : authenticating
                    ? '브라우저에서 로그인을 완료해 주세요.'
                    : connecting
                      ? '연결 확인 중…'
                      : active && state.connection === 'signed-out'
                        ? '로그인 필요'
                        : source
              return (
                <section key={agent.id} className="p-5" aria-label={`${name} 설정`}>
                  <div className="flex items-center justify-between gap-5">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
                      <input
                        type="radio"
                        name="default-agent"
                        value={agent.id}
                        checked={active}
                        disabled={locked}
                        onChange={() => void run(() => onSelect(agent.id))}
                        className="mt-1 size-3.5 shrink-0 accent-[#3478f6]"
                        aria-label={`${name} 선택`}
                      />
                      <span className="min-w-0">
                        <span className="text-[13px] font-medium">{name}</span>
                        <span className="mt-1.5 flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                          {ready && <span className="size-1.5 rounded-full bg-emerald-500" />}
                          {status}
                        </span>
                      </span>
                    </label>
                    <div className="flex shrink-0 items-center gap-2">
                      {installing ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            void run(() =>
                              window.desktop.manageAgent({
                                type: 'cancel-install',
                                agentId: agent.id,
                              }),
                            )
                          }
                        >
                          설치 취소
                        </Button>
                      ) : !agent.available ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!agent.canInstall || Boolean(setup.installing) || locked}
                          onClick={() =>
                            void run(async () => {
                              await window.desktop.manageAgent({
                                type: 'install',
                                agentId: agent.id,
                              })
                              const next = await window.desktop.getAgentSetup()
                              if (next.agents.find((item) => item.id === agent.id)?.available) {
                                if (active) onCommand({ type: 'connect' })
                                else await onSelect(agent.id)
                              }
                            })
                          }
                        >
                          <Download className="size-3" />
                          {agent.needsRepair
                            ? '복구'
                            : agent.phase === 'failed'
                              ? '다시 설치'
                              : '설치'}
                        </Button>
                      ) : authenticating ? (
                        <>
                          <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" />
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => onCommand({ type: 'cancel-login' })}
                          >
                            취소
                          </Button>
                        </>
                      ) : ready ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-muted-foreground"
                          disabled={locked}
                          onClick={() => onCommand({ type: 'logout' })}
                        >
                          로그아웃
                        </Button>
                      ) : active ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={locked}
                          onClick={() =>
                            onCommand({ type: state.connection === 'error' ? 'connect' : 'login' })
                          }
                        >
                          {state.connection === 'error' ? '다시 연결' : '로그인'}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {installing && (
                    <div className="mt-4 pl-6.5">
                      <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                        <LoaderCircle className="size-3 animate-spin" />
                        {agent.phase === 'verifying'
                          ? '다운로드 확인 중'
                          : agent.phase === 'extracting'
                            ? '설치 중'
                            : `다운로드 중 ${agent.progress ?? 0}%`}
                      </div>
                      <progress
                        className="block h-1 w-full overflow-hidden rounded-full accent-[#3478f6]"
                        max={100}
                        value={agent.phase === 'downloading' ? agent.progress : undefined}
                        aria-label={`${name} 설치 진행률`}
                      />
                    </div>
                  )}
                  {active && state.loginNotice && !authenticating && (
                    <p className="mt-3 pl-6.5 text-xs text-muted-foreground" role="status">
                      {state.loginNotice}
                    </p>
                  )}
                  {agent.error && (
                    <p className="mt-3 pl-6.5 text-xs leading-5 text-destructive" role="alert">
                      {agent.error}
                    </p>
                  )}
                  {active && agent.available && state.error && !installing && (
                    <p className="mt-3 pl-6.5 text-xs leading-5 text-destructive" role="alert">
                      {state.error}
                    </p>
                  )}
                  {active && agent.available && !ready && !authenticating && !connecting && (
                    <div className="mt-3 flex gap-4 pl-6.5">
                      <button
                        type="button"
                        className="text-[11px] text-muted-foreground underline-offset-4 hover:underline disabled:opacity-50"
                        disabled={locked}
                        onClick={() => onCommand({ type: 'connect' })}
                      >
                        이미 로그인했나요? 연결 확인
                      </button>
                      <button
                        type="button"
                        className="flex items-center gap-1 text-[11px] text-muted-foreground underline-offset-4 hover:underline"
                        onClick={() =>
                          void run(() => window.desktop.openExternal(AGENTS[agent.id].docs))
                        }
                      >
                        도움말
                        <ExternalLink className="size-2.5" />
                      </button>
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        </fieldset>
      </SettingsGroup>

      {error && (
        <p className="mt-4 text-xs leading-5 text-destructive" role="alert">
          {error}
        </p>
      )}
      <details className="settings-details mb-8">
        <summary className="w-fit cursor-pointer">설치 정보</summary>
        <div className="mt-4 space-y-5 rounded-lg bg-muted/40 p-4">
          {setup?.agents.map((agent) => (
            <div key={agent.id} className="space-y-1.5 break-all text-[11px] leading-5">
              <p className="font-medium text-foreground">{AGENTS[agent.id].name}</p>
              <p>시스템 CLI: {agent.cliPath || '없음'}</p>
              {agent.runtimePath && <p>앱 실행 파일: {agent.runtimePath}</p>}
              <p>설치 버전: {agent.version || '미설치'}</p>
            </div>
          ))}
        </div>
      </details>
    </>
  )
}
