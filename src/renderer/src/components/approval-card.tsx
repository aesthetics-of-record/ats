import { Check, Copy, LoaderCircle, ShieldCheck, ShieldQuestion, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { ApprovalRecord } from '../../../shared/approvals'

export function ApprovalCard({ approval }: { approval: ApprovalRecord }) {
  const [responding, setResponding] = useState(false)
  const [error, setError] = useState<string>()
  const [copied, setCopied] = useState(false)
  const pending = approval.status === 'pending'
  const allow = approval.options.find((option) => option.kind === 'allow_once')
  const reject = approval.options.find((option) => option.kind === 'reject_once')
  const status = pending
    ? '승인 대기'
    : approval.status === 'approved'
      ? approval.automatic
        ? '자동 승인됨'
        : '승인됨'
      : approval.status === 'rejected'
        ? '거절됨'
        : '취소됨'

  async function respond(optionId: string) {
    setResponding(true)
    setError(undefined)
    try {
      await window.desktop.chat({ type: 'resolve-approval', requestId: approval.id, optionId })
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
          : '승인 요청을 처리하지 못했습니다.',
      )
    } finally {
      setResponding(false)
    }
  }
  return (
    <section
      aria-label={`작업 승인: ${approval.title}`}
      className="w-full overflow-hidden rounded-lg border border-border bg-background text-left"
    >
      <div className="flex items-start gap-2.5 px-4 py-3">
        {pending ? (
          <ShieldQuestion className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        ) : approval.status === 'approved' ? (
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        ) : (
          <X className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-[11px] text-muted-foreground" role="status">
            {status}
          </p>
          <p className="mt-1 break-words text-xs font-medium leading-5">{approval.title}</p>
        </div>
      </div>
      <details open={pending} className="border-t border-border/60">
        <summary className="cursor-pointer px-4 py-2 text-[11px] text-muted-foreground">
          작업 내용
        </summary>
        <div className="relative border-t border-border/40 bg-muted/30 px-3 py-3">
          <Button
            size="icon-xs"
            variant="ghost"
            className="absolute top-1.5 right-1.5 text-muted-foreground"
            aria-label="승인 요청 내용 복사"
            onClick={() => {
              void navigator.clipboard
                .writeText(approval.input)
                .then(() => setCopied(true))
                .catch(() => setError('복사하지 못했습니다.'))
            }}
          >
            {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          </Button>
          <pre className="max-h-64 overflow-auto pr-7 font-mono text-[11px] leading-5 whitespace-pre-wrap break-all">
            {approval.input}
          </pre>
          {approval.paths.length > 0 && (
            <ul className="mt-3 space-y-1 border-t pt-2 font-mono text-[11px] leading-5 break-all text-muted-foreground">
              {approval.paths.map((path) => (
                <li key={path}>{path}</li>
              ))}
            </ul>
          )}
        </div>
      </details>
      {pending && (
        <div className="flex items-center justify-between gap-3 border-t px-4 py-3">
          <p className="text-[11px] text-muted-foreground">이 작업을 실행할까요?</p>
          <div className="flex gap-2">
            {reject && (
              <Button
                size="sm"
                variant="outline"
                disabled={responding}
                onClick={() => void respond(reject.id)}
              >
                거절
              </Button>
            )}
            {allow && (
              <Button size="sm" disabled={responding} onClick={() => void respond(allow.id)}>
                {responding && <LoaderCircle className="size-3 animate-spin" />}승인
              </Button>
            )}
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="border-t px-4 py-2 text-xs leading-5 text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}
