import { Popover } from '@base-ui/react/popover'
import { ChevronDown, LoaderCircle } from 'lucide-react'
import type { ChatCommand, ChatRoom } from '../../../shared/desktop'
import { Button } from './ui/button'
import { NativeSelect, NativeSelectOption } from './ui/native-select'

export function ModelPicker({
  room,
  agentName,
  disabled,
  loading,
  prepared,
  onCommand,
}: {
  room?: ChatRoom
  agentName: string
  disabled: boolean
  loading: boolean
  prepared: boolean
  onCommand: (command: ChatCommand) => void
}) {
  const options = prepared ? (room?.modelOptions ?? []) : []
  const model = options.find((item) => item.category === 'model')
  const name =
    model?.options.find((item) => item.value === model.currentValue)?.name ??
    room?.model ??
    agentName
  return (
    <Popover.Root>
      <Popover.Trigger
        render={
          <Button variant="ghost" size="sm" disabled={disabled || loading} aria-label="모델 선택" />
        }
        className="ml-auto mr-2 max-w-64 gap-1.5 truncate text-xs text-muted-foreground"
      >
        {loading ? (
          <>
            <LoaderCircle className="size-3 animate-spin" />
            모델 불러오는 중
          </>
        ) : (
          name
        )}
        <ChevronDown className="size-3 shrink-0" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={10} className="z-50">
          <Popover.Popup className="w-80 rounded-xl border bg-background p-4 shadow-lg outline-none">
            <Popover.Title className="text-sm font-medium">모델 설정</Popover.Title>
            <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
              {agentName} · 현재 대화에 적용됩니다.
            </p>
            {options.length ? (
              <div className="mt-4 space-y-3">
                {options.map((option) => (
                  <div key={option.id}>
                    <label htmlFor={`model-config-${option.id}`} className="mb-1.5 block text-xs">
                      {option.category === 'model'
                        ? '모델'
                        : option.category === 'thought_level'
                          ? '추론 수준'
                          : option.name}
                    </label>
                    <NativeSelect
                      id={`model-config-${option.id}`}
                      value={option.currentValue}
                      disabled={disabled || loading}
                      className="w-full"
                      onChange={(event) => {
                        if (room)
                          onCommand({
                            type: 'set-session-config',
                            roomId: room.id,
                            configId: option.id,
                            value: event.target.value,
                          })
                      }}
                    >
                      {!option.options.some((item) => item.value === option.currentValue) && (
                        <NativeSelectOption value={option.currentValue}>
                          {option.currentValue}
                        </NativeSelectOption>
                      )}
                      {option.options.map((item) => (
                        <NativeSelectOption
                          key={item.value}
                          value={item.value}
                          title={item.description}
                        >
                          {item.group ? `${item.group} · ` : ''}
                          {item.name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-4 text-xs leading-6 text-muted-foreground">
                {prepared
                  ? '이 에이전트는 선택 가능한 모델 목록을 제공하지 않습니다.'
                  : '모델 목록을 불러오지 못했습니다.'}
              </p>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="mt-3 px-0 text-[11px] text-muted-foreground"
              disabled={disabled || loading}
              onClick={() => {
                if (room) onCommand({ type: 'prepare-room', roomId: room.id })
              }}
            >
              모델 목록 새로고침
            </Button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
