import { Switch } from '@base-ui/react/switch'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function SettingsHeader({
  title,
  description,
  action,
}: {
  title: string
  description?: ReactNode
  action?: ReactNode
}) {
  return (
    <header className="settings-header">
      <div>
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </header>
  )
}

export function SettingsGroup({
  title,
  children,
  caption,
}: {
  title: string
  children: ReactNode
  caption?: ReactNode
}) {
  return (
    <section className="settings-group">
      <h3 className="settings-group-title">{title}</h3>
      <div className="settings-card">{children}</div>
      {caption && <div className="settings-caption">{caption}</div>}
    </section>
  )
}

export function SettingRow({
  label,
  description,
  htmlFor,
  children,
  className,
}: {
  label: ReactNode
  description?: ReactNode
  htmlFor?: string
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('settings-row', className)}>
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="settings-row-label">
            {label}
          </label>
        ) : (
          <div className="settings-row-label">{label}</div>
        )}
        {description && <p className="settings-row-description">{description}</p>}
      </div>
      {children && <div className="settings-row-control">{children}</div>}
    </div>
  )
}

export function SettingsSwitch(props: Switch.Root.Props) {
  return (
    <Switch.Root {...props} className={cn('settings-switch', props.className)}>
      <Switch.Thumb className="settings-switch-thumb" />
    </Switch.Root>
  )
}
