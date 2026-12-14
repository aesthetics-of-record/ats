import { Check } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { cn } from '../lib/utils'

/** Inline number input that commits on blur or Enter and snaps into its range. */
export function NumberField({
  label,
  value,
  min,
  max,
  integer,
  suffix,
  placeholder,
  disabled,
  className,
  onCommit,
  onClear,
}: {
  label: string
  value: number | null
  min: number
  max: number
  integer?: boolean
  suffix?: ReactNode
  placeholder?: string
  disabled?: boolean
  className?: string
  onCommit: (value: number) => void
  /** Present when the field may be left empty. */
  onClear?: () => void
}) {
  const text = (number: number | null) =>
    number === null ? '' : number.toLocaleString('ko-KR', { maximumFractionDigits: 2 })
  const [draft, setDraft] = useState(text(value))
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the saved value changes
  useEffect(() => setDraft(text(value)), [value])
  const commit = () => {
    const raw = draft.replaceAll(',', '').trim()
    if (!raw) {
      if (onClear) {
        if (value !== null) onClear()
      } else setDraft(text(value))
      return
    }
    let next = Number(raw)
    if (!Number.isFinite(next)) {
      setDraft(text(value))
      return
    }
    next = Math.min(max, Math.max(min, integer ? Math.round(next) : Math.round(next * 100) / 100))
    setDraft(text(next))
    if (next !== value) onCommit(next)
  }
  return (
    <span className={cn('rule-number', disabled && 'opacity-50')}>
      <input
        type="text"
        inputMode={integer ? 'numeric' : 'decimal'}
        aria-label={label}
        value={draft}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          }
          if (event.key === 'Escape') setDraft(text(value))
        }}
        className={cn('rule-input', className)}
        spellCheck={false}
        autoComplete="off"
      />
      {suffix && <span className="rule-suffix">{suffix}</span>}
    </span>
  )
}

/** Pill-shaped choice between a few options. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
  className,
}: {
  label: string
  value: T
  options: { value: T; label: ReactNode; title?: string }[]
  disabled?: boolean
  onChange: (value: T) => void
  className?: string
}) {
  return (
    <span role="radiogroup" aria-label={label} className={cn('segmented', className)}>
      {options.map((option) => (
        // biome-ignore lint/a11y/useSemanticElements: a styled radio group of buttons
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          title={option.title}
          disabled={disabled}
          onClick={() => {
            if (value !== option.value) onChange(option.value)
          }}
          className="segmented-item"
        >
          {option.label}
        </button>
      ))}
    </span>
  )
}

/** A selectable tile with a check mark, for including or leaving out one thing. */
export function ToggleTile({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string
  hint?: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a tile-sized checkbox
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="toggle-tile"
    >
      <span className="toggle-tile-mark" aria-hidden="true">
        <Check className="size-2.5" strokeWidth={3.2} />
      </span>
      <span className="min-w-0">
        <span className="block text-[13px] leading-5 font-medium">{label}</span>
        {hint && (
          <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">{hint}</span>
        )}
      </span>
    </button>
  )
}
