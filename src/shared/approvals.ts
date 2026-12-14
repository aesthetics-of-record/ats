export type ApprovalMode = 'manual' | 'auto'
export interface ApprovalRecord {
  id: string
  toolCallId: string
  title: string
  kind?: string
  input: string
  paths: string[]
  options: { id: string; name: string; kind: 'allow_once' | 'reject_once' }[]
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'
  automatic: boolean
  createdAt: string
  decidedAt?: string
}
export function isApprovalMode(value: unknown): value is ApprovalMode {
  return value === 'manual' || value === 'auto'
}
export function isApprovalRecord(value: unknown): value is ApprovalRecord {
  if (!value || typeof value !== 'object') return false
  const item = value as ApprovalRecord
  return (
    typeof item.id === 'string' &&
    typeof item.toolCallId === 'string' &&
    typeof item.title === 'string' &&
    typeof item.input === 'string' &&
    typeof item.automatic === 'boolean' &&
    typeof item.createdAt === 'string' &&
    ['pending', 'approved', 'rejected', 'cancelled'].includes(item.status) &&
    Array.isArray(item.paths) &&
    item.paths.every((path) => typeof path === 'string') &&
    Array.isArray(item.options) &&
    item.options.every(
      (option) =>
        option &&
        typeof option.id === 'string' &&
        typeof option.name === 'string' &&
        ['allow_once', 'reject_once'].includes(option.kind),
    )
  )
}
