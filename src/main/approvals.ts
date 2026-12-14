import { randomUUID } from 'node:crypto'
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import type { ApprovalMode, ApprovalRecord } from '../shared/approvals.ts'
import type { ChatMessage } from '../shared/desktop.ts'

interface Pending {
  record: ApprovalRecord
  finish: (optionId?: string, automatic?: boolean) => void
}
export class ApprovalManager {
  private mode: ApprovalMode = 'manual'
  private pending = new Map<string, Pending>()
  private changed: () => void
  constructor(changed: () => void) {
    this.changed = changed
  }

  setMode(mode: ApprovalMode) {
    this.mode = mode
    if (mode === 'auto') {
      for (const item of this.pending.values()) {
        const option = item.record.options.find((option) => option.kind === 'allow_once')
        if (option) item.finish(option.id, true)
      }
    }
  }

  request(
    request: RequestPermissionRequest,
    signal: AbortSignal,
    message: ChatMessage,
  ): Promise<RequestPermissionResponse> {
    if (signal.aborted) return Promise.resolve({ outcome: { outcome: 'cancelled' } })
    const options = request.options
      .filter((option) => option.kind === 'allow_once' || option.kind === 'reject_once')
      .map((option) => ({
        id: option.optionId,
        name: option.name,
        kind: option.kind as 'allow_once' | 'reject_once',
      }))
    const content = request.toolCall.content
      ?.flatMap((item) =>
        item.type === 'content' && item.content.type === 'text' ? [item.content.text] : [],
      )
      .join('\n')
    const record: ApprovalRecord = {
      id: randomUUID(),
      toolCallId: request.toolCall.toolCallId,
      title: request.toolCall.title || '작업 실행',
      kind: request.toolCall.kind ?? undefined,
      input:
        typeof request.toolCall.rawInput === 'string'
          ? request.toolCall.rawInput
          : request.toolCall.rawInput == null
            ? content || request.toolCall.title || '작업 상세 정보가 제공되지 않았습니다.'
            : JSON.stringify(request.toolCall.rawInput, null, 2),
      paths: request.toolCall.locations?.map((location) => location.path) ?? [],
      options,
      status: 'pending',
      automatic: false,
      createdAt: new Date().toISOString(),
    }
    message.approvals ??= []
    message.approvals.push(record)
    message.activity ??= []
    message.activity.push({ type: 'approval', id: record.id })
    return new Promise((resolve) => {
      const finish = (optionId?: string, automatic = false) => {
        if (!this.pending.has(record.id)) return
        this.pending.delete(record.id)
        signal.removeEventListener('abort', abort)
        const option = options.find((item) => item.id === optionId)
        record.status = option
          ? option.kind === 'allow_once'
            ? 'approved'
            : 'rejected'
          : 'cancelled'
        record.automatic = automatic
        record.decidedAt = new Date().toISOString()
        this.changed()
        resolve(
          option
            ? { outcome: { outcome: 'selected', optionId: option.id } }
            : { outcome: { outcome: 'cancelled' } },
        )
      }
      const abort = () => finish()
      this.pending.set(record.id, { record, finish })
      signal.addEventListener('abort', abort, { once: true })
      const automatic =
        this.mode === 'auto' && options.find((option) => option.kind === 'allow_once')
      if (signal.aborted || !options.length) finish()
      else if (automatic) finish(automatic.id, true)
      else this.changed()
    })
  }

  respond(requestId: string, optionId: string) {
    const pending = this.pending.get(requestId)
    if (!pending) throw new Error('이미 처리되었거나 취소된 승인 요청입니다.')
    if (!pending.record.options.some((option) => option.id === optionId))
      throw new Error('이 요청에 없는 승인 선택지입니다.')
    pending.finish(optionId)
  }
  cancelAll() {
    for (const item of this.pending.values()) item.finish()
  }
}
