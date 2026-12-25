import { GripVertical, StickyNote } from 'lucide-react'
import type { MouseEvent } from 'react'
import type { WatchStock } from '../../../shared/watchlist'
import { orderHint } from '../lib/use-stock-order'
import { cn } from '../lib/utils'

/** Name buttons already support keyboard selection. Row actions must not change the chart. */
export function selectStockRow(event: MouseEvent<HTMLTableRowElement>, select: () => void) {
  if (
    event.defaultPrevented ||
    !(event.target instanceof Element) ||
    event.target.closest('button, a, input, select, [role="button"]')
  )
    return
  select()
}

export function WatchStockName({
  stock,
  draggable,
  onSelect,
}: {
  stock: WatchStock
  draggable: boolean
  onSelect: () => void
}) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      {draggable && (
        <span
          title={orderHint}
          className="hidden cursor-grab text-muted-foreground/50 hover:text-foreground active:cursor-grabbing @[290px]:block"
        >
          <GripVertical className="size-3" />
        </span>
      )}
      <button
        type="button"
        className={cn(
          'flex min-w-0 items-baseline gap-1.5 text-left font-medium hover:underline',
          stock.tier === 'ready' && 'text-red-600 dark:text-red-400',
        )}
        title={`${stock.name} · ${stock.symbol}${draggable ? ` · ${orderHint}` : ''}`}
        onClick={onSelect}
      >
        <span className="truncate">{stock.name}</span>
        <span className="hidden text-[10px] font-normal text-muted-foreground @3xl:inline">
          {stock.symbol}
        </span>
      </button>
      {stock.comment.trim() && (
        <StickyNote
          className="hidden size-3 shrink-0 text-muted-foreground @[260px]:block"
          aria-label="코멘트 있음"
        />
      )}
    </div>
  )
}

export const stockTable =
  'mt-1.5 w-full border-separate border-spacing-0 text-left text-[11px] whitespace-nowrap tabular-nums [&_th]:h-6 [&_th]:border-b [&_th]:font-normal [&_th]:text-[10px] [&_th]:text-muted-foreground [&_td]:h-[30px] [&_td]:border-b [&_td]:border-border/45 [&_tr>*+*]:pl-1.5 [&_tbody_tr:hover]:bg-muted/40'
