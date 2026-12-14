import { Check, Eye, EyeOff, LoaderCircle, RefreshCw } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { SettingRow, SettingsGroup, SettingsHeader } from '@/components/settings-layout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { BrokerCommand, BrokerState } from '../../../shared/broker'

function timestamp(value?: string) {
  return value
    ? new Date(value).toLocaleString('ko-KR', {
        timeZone: 'Asia/Seoul',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '아직 없음'
}
function cleanError(error: unknown) {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error|BrokerError): /, '')
    : '요청을 처리하지 못했습니다.'
}

export function BrokerSettings() {
  const [state, setState] = useState<BrokerState>()
  const [appKey, setAppKey] = useState('')
  const [secretKey, setSecretKey] = useState('')
  const [editing, setEditing] = useState(false)
  const [visible, setVisible] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [deleting, setDeleting] = useState(false)
  const keyId = useId()
  const secretId = useId()
  const profile = state?.connection
  const showFields = editing || !profile?.configured

  useEffect(() => {
    let active = true
    const unsubscribe = window.desktop.onBrokerState((next) => {
      if (active) setState(next)
    })
    void window.desktop
      .getBrokerState()
      .then((next) => {
        if (active) {
          setState(next)
        }
      })
      .catch((cause) => {
        if (active) setError(cleanError(cause))
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  async function manage(command: BrokerCommand) {
    setPending(true)
    setError(undefined)
    try {
      await window.desktop.manageBroker(command)
      if (command.type === 'save') {
        setEditing(false)
        setAppKey('')
        setSecretKey('')
        setVisible(false)
      }
      if (command.type === 'delete') setDeleting(false)
    } catch (cause) {
      setError(cleanError(cause))
    } finally {
      try {
        const next = await window.desktop.getBrokerState()
        setState(next)
        if (command.type === 'save' && next.connection.configured) {
          setAppKey('')
          setSecretKey('')
          setVisible(false)
          setEditing(false)
        }
      } catch {
        /* Existing state remains usable. */
      }
      setPending(false)
    }
  }

  return (
    <>
      <SettingsHeader
        title="증권사"
        description="키움증권 실전계좌를 연결하고 인증 정보를 관리합니다."
      />
      <SettingsGroup
        title="계좌 연결"
        caption={
          <>
            키움에서 API 사용 신청과 허용 IP 등록이 필요합니다.{' '}
            <button
              type="button"
              className="text-[#3478f6] hover:underline underline-offset-4"
              onClick={() =>
                void window.desktop
                  .openExternal('https://openapi.kiwoom.com/intro/serviceInfo')
                  .catch((cause) => setError(cleanError(cause)))
              }
            >
              이용 안내
            </button>
          </>
        }
      >
        <SettingRow label="키움증권" description="실전계좌 · 국내주식">
          <span className="flex items-center gap-1.5 rounded-full bg-muted/65 px-2.5 py-1 text-[11px] text-muted-foreground">
            {profile?.connected && <Check className="size-3 text-emerald-500" />}
            {profile?.connected ? '연결됨' : profile?.configured ? '키 저장됨' : '연결 안 됨'}
          </span>
        </SettingRow>
        {!state ? (
          <p role="status" className="settings-card-body text-xs text-muted-foreground">
            연결 정보를 불러오는 중…
          </p>
        ) : (
          <>
            {!state.secureStorage && (
              <p role="alert" className="settings-card-body text-xs leading-6 text-destructive">
                OS 보안 저장소를 사용할 수 없습니다. 키체인이나 자격 증명 저장소를 활성화한 후 다시
                실행해 주세요.
              </p>
            )}
            {showFields ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void manage({ type: 'save', appKey, secretKey })
                }}
              >
                <SettingRow label="앱키" htmlFor={keyId} className="settings-field">
                  <Input
                    id={keyId}
                    type="password"
                    value={appKey}
                    onChange={(event) => setAppKey(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={1024}
                    disabled={pending || !state.secureStorage}
                    placeholder="실전투자 앱키"
                  />
                </SettingRow>
                <SettingRow label="시크릿키" htmlFor={secretId} className="settings-field">
                  <div className="relative w-full">
                    <Input
                      id={secretId}
                      type={visible ? 'text' : 'password'}
                      value={secretKey}
                      onChange={(event) => setSecretKey(event.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={1024}
                      disabled={pending || !state.secureStorage}
                      placeholder="시크릿키"
                      className="pr-10"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={visible ? '시크릿키 숨기기' : '시크릿키 보기'}
                      onClick={() => setVisible(!visible)}
                      className="absolute top-1 right-1"
                    >
                      {visible ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                    </Button>
                  </div>
                </SettingRow>
                <div className="settings-card-body pt-3!">
                  <p className="mb-4 text-xs leading-6 text-muted-foreground">
                    키는 이 기기에 암호화해 저장합니다. 접근토큰은 자동으로 발급·갱신합니다.
                  </p>
                  <div className="flex justify-end gap-2">
                    {editing && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={pending}
                        onClick={() => {
                          setEditing(false)
                          setAppKey('')
                          setSecretKey('')
                          setVisible(false)
                        }}
                      >
                        취소
                      </Button>
                    )}
                    <Button
                      type="submit"
                      size="sm"
                      disabled={
                        pending || !state.secureStorage || !appKey.trim() || !secretKey.trim()
                      }
                    >
                      {pending && <LoaderCircle className="size-3.5 animate-spin" />}저장 및 연결
                    </Button>
                  </div>
                </div>
              </form>
            ) : (
              <>
                <SettingRow
                  label="인증 정보"
                  description={
                    <>
                      키가 안전하게 저장되어 있습니다.
                      <br />
                      토큰 만료: {timestamp(profile?.expiresAt)}
                    </>
                  }
                >
                  <div className="flex flex-wrap justify-end gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={pending}
                      onClick={() => void manage({ type: 'check' })}
                    >
                      {pending && <LoaderCircle className="size-3 animate-spin" />}연결 확인
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={pending}
                      onClick={() => setEditing(true)}
                    >
                      키 변경
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="text-muted-foreground"
                      disabled={pending}
                      onClick={() => setDeleting(true)}
                    >
                      삭제
                    </Button>
                  </div>
                </SettingRow>
                {deleting && (
                  <div className="settings-card-body flex items-center gap-2 text-xs">
                    <span className="mr-auto">저장된 키를 삭제할까요?</span>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={pending}
                      onClick={() => setDeleting(false)}
                    >
                      취소
                    </Button>
                    <Button
                      size="xs"
                      variant="destructive"
                      disabled={pending}
                      onClick={() => void manage({ type: 'delete' })}
                    >
                      삭제
                    </Button>
                  </div>
                )}
              </>
            )}
          </>
        )}
        {(error || profile?.error) && (
          <p
            role="alert"
            className="settings-card-body break-words text-xs leading-6 text-destructive"
          >
            {error || profile?.error}
          </p>
        )}
      </SettingsGroup>
      {state && (
        <SettingsGroup
          title="종목 데이터"
          caption="종목명과 코드는 매일 자동 갱신합니다. 현재가·호가·잔고는 요청할 때 조회합니다."
        >
          <SettingRow
            label="종목 목록"
            description={`${state.symbols.count.toLocaleString('ko-KR')}개 · 마지막 갱신 ${timestamp(state.symbols.updatedAt)}`}
          >
            <Button
              size="sm"
              variant="outline"
              disabled={pending || state.symbols.syncing || !state.connection.configured}
              onClick={() => void manage({ type: 'sync' })}
            >
              <RefreshCw className={`size-3.5 ${state.symbols.syncing ? 'animate-spin' : ''}`} />
              {state.symbols.syncing ? '갱신 중' : '갱신'}
            </Button>
          </SettingRow>
          {state.symbols.error && (
            <p role="status" className="settings-card-body text-xs leading-6 text-destructive">
              {state.symbols.error}
            </p>
          )}
        </SettingsGroup>
      )}
    </>
  )
}
