import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { receivedTime } from '../lib/market-format'
import { Textarea } from './ui/textarea'

/**
 * Free-text editor that saves automatically after typing pauses or on blur.
 * The local draft is never overwritten by incoming state while it has unsaved edits.
 */
export function NoteEditor({
  id,
  label,
  value,
  updatedAt,
  limit,
  placeholder,
  className,
  textareaClassName,
  onSave,
}: {
  id: string
  label: string
  value: string
  updatedAt?: string
  limit: number
  placeholder?: string
  className?: string
  textareaClassName?: string
  onSave: (text: string) => Promise<boolean>
}) {
  const [draft, setDraft] = useState(value)
  const [status, setStatus] = useState<'idle' | 'saving' | 'error'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const dirty = draft !== value
  const latest = useRef({ draft, value, onSave })
  latest.current = { draft, value, onSave }
  const base = useRef(value)

  useEffect(() => {
    // Adopt external changes only when the user has not edited since the last known value.
    if (latest.current.draft === base.current) setDraft(value)
    base.current = value
  }, [value])

  async function save() {
    clearTimeout(timer.current)
    const { draft: text, value: saved, onSave: persist } = latest.current
    if (text === saved) return
    setStatus('saving')
    setStatus((await persist(text)) ? 'idle' : 'error')
  }
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      const { draft: text, value: saved, onSave: persist } = latest.current
      if (text !== saved) void persist(text)
    },
    [],
  )

  return (
    <div className={cn('space-y-1.5', className)}>
      <Textarea
        id={id}
        aria-label={label}
        value={draft}
        maxLength={limit}
        placeholder={placeholder}
        onChange={(event) => {
          setDraft(event.target.value)
          clearTimeout(timer.current)
          timer.current = setTimeout(() => void save(), 800)
        }}
        onBlur={() => void save()}
        className={cn('min-h-20 resize-y text-[13px] leading-6 md:text-[13px]', textareaClassName)}
      />
      <p
        className="flex justify-between gap-3 text-[10px] text-muted-foreground"
        aria-live="polite"
      >
        <span>
          {status === 'saving'
            ? '저장 중…'
            : status === 'error'
              ? '저장하지 못했습니다. 입력 내용은 유지됩니다.'
              : dirty
                ? '입력 중…'
                : updatedAt
                  ? `저장됨 · ${receivedTime(updatedAt)}`
                  : '자동 저장'}
        </span>
        <span className="tabular-nums">
          {draft.length.toLocaleString('ko-KR')}/{limit.toLocaleString('ko-KR')}
        </span>
      </p>
    </div>
  )
}
