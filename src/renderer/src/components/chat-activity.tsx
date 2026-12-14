import { Check, LoaderCircle, ShieldCheck, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { type ActivityBlock, groupToolAttempts } from '../../../shared/chat-activity'
import type { ChatTool } from '../../../shared/desktop'
import { ApprovalCard } from './approval-card'

export function WorkActivity({
  block,
  streaming,
}: {
  block: Extract<ActivityBlock, { type: 'work' }>
  streaming: boolean
}) {
  const [open, setOpen] = useState(streaming)
  useEffect(() => {
    if (!streaming) setOpen(false)
  }, [streaming])
  const pending = block.approvals.filter((item) => item.status === 'pending')
  const groups = groupToolAttempts(block.tools)
  const active = block.tools.some((item) => !['completed', 'failed'].includes(item.status))
  const attemptNumber = (tool: ChatTool) => {
    const group = groups.find((item) => item.attempts.includes(tool))
    return group && group.attempts.length > 1 ? group.attempts.indexOf(tool) + 1 : undefined
  }
  function toolRow(tool: ChatTool) {
    const attempt = attemptNumber(tool)
    return (
      <div
        key={`tool:${tool.id}`}
        className="flex items-start gap-2 py-1.5 text-[11px] leading-5 text-muted-foreground"
      >
        {tool.status === 'completed' ? (
          <Check className="mt-1 size-3 shrink-0" />
        ) : tool.status === 'failed' ? (
          <X className="mt-1 size-3 shrink-0" />
        ) : (
          <LoaderCircle className="mt-1 size-3 shrink-0 animate-spin" />
        )}
        <span className="min-w-0 flex-1 break-all">{tool.title}</span>
        <span className="shrink-0 text-[10px]">
          {attempt ? `${attempt}차 시도 · ` : ''}
          {tool.status === 'completed'
            ? '완료'
            : tool.status === 'failed'
              ? '실패'
              : tool.status === 'pending'
                ? '대기'
                : '실행 중'}
        </span>
      </div>
    )
  }
  return (
    <section aria-label="도구 실행 내역" className="w-full space-y-2">
      <details
        open={open || pending.length > 0}
        onToggle={(event) => {
          if (pending.length && !event.currentTarget.open) event.currentTarget.open = true
          setOpen(event.currentTarget.open)
        }}
        className="text-[11px] text-muted-foreground"
      >
        <summary className="cursor-pointer py-1">
          {groups.length ? `도구 작업 ${groups.length}개` : '작업 승인'}
          {block.tools.length > groups.length && <span> · 실행 {block.tools.length}회</span>}
          {active && !pending.length && <span> · 진행 중</span>}
        </summary>
        <div className="mt-2 border-l pl-3">
          {block.legacy && <p className="mb-2 text-[10px]">이전 대화 · 세부 순서 미기록</p>}
          {block.tools.length > groups.length && (
            <p className="mb-2 text-[10px]">동일 명령의 재시도를 포함한 실행 기록입니다.</p>
          )}
          {block.events.map((event) => {
            if (event.type === 'text') return null
            if (event.type === 'tool') {
              if (block.approvals.some((item) => item.toolCallId === event.id)) return null
              const tool = block.tools.find((item) => item.id === event.id)
              return tool ? toolRow(tool) : null
            }
            const approval = block.approvals.find((item) => item.id === event.id)
            if (!approval) return null
            const tool = block.tools.find((item) => item.id === approval.toolCallId)
            return (
              <div key={`approval:${approval.id}`}>
                {approval.status === 'pending' ? (
                  <ApprovalCard approval={approval} />
                ) : (
                  <details className="py-1">
                    <summary className="cursor-pointer list-none text-[10px]">
                      <span className="inline-flex items-center gap-1.5">
                        <ShieldCheck className="size-3" />
                        {approval.status === 'approved'
                          ? approval.automatic
                            ? '자동 승인됨'
                            : '승인됨'
                          : approval.status === 'rejected'
                            ? '거절됨'
                            : '취소됨'}{' '}
                        · {approval.title}
                      </span>
                    </summary>
                    <div className="pt-2">
                      <ApprovalCard approval={approval} />
                    </div>
                  </details>
                )}
                {tool && toolRow(tool)}
              </div>
            )
          })}
        </div>
      </details>
    </section>
  )
}
