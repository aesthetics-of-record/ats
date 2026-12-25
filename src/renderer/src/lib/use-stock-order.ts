import { type DragEvent, type KeyboardEvent, useRef, useState } from 'react'
import type { WatchReorder, WatchStock } from '../../../shared/watchlist'

type Item = Pick<WatchStock, 'symbol' | 'tier'>
export type MoveRow = (change: WatchReorder) => void
export const orderHint = '드래그 또는 ⌥ + ↑ ↓ 로 순서 변경'

/** One drag per table. Only a local row of the same tier can be a drop target. */
export function useStockOrder(items: Item[], move?: MoveRow) {
  const source = useRef<Item | null>(null)
  const [marker, setMarker] = useState<Pick<WatchReorder, 'target' | 'edge'>>()
  function clear() {
    source.current = null
    setMarker(undefined)
  }
  return (item: Item) => {
    const { symbol, tier } = item
    if (!move || items.length < 2) return {}
    function destination(event: DragEvent<HTMLTableRowElement>): WatchReorder | undefined {
      const from = source.current
      if (!from || tier !== from.tier || from.symbol === symbol) return
      const bounds = event.currentTarget.getBoundingClientRect()
      const offset = (event.clientY - bounds.top) / bounds.height
      const down =
        items.findIndex((s) => s.symbol === from.symbol) <
        items.findIndex((s) => s.symbol === symbol)
      const after = offset > 0.65 || (offset >= 0.35 && down)
      return {
        type: 'reorder',
        tier,
        symbol: from.symbol,
        target: symbol,
        edge: after ? 'after' : 'before',
      }
    }
    return {
      draggable: true,
      'data-drop-edge': marker?.target === symbol ? marker.edge : undefined,
      onDragStart(event: DragEvent<HTMLTableRowElement>) {
        source.current = item
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('application/x-ats-watch-stock', symbol)
      },
      onDragEnd: clear,
      onDragLeave(event: DragEvent<HTMLTableRowElement>) {
        if (
          !(
            event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
          )
        )
          setMarker(undefined)
      },
      onDragOver(event: DragEvent<HTMLTableRowElement>) {
        const next = destination(event)
        if (!next) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        if (marker?.target !== next.target || marker.edge !== next.edge) setMarker(next)
      },
      onDrop(event: DragEvent<HTMLTableRowElement>) {
        const next = destination(event)
        event.preventDefault()
        clear()
        if (next) move(next)
      },
      onKeyDown(event: KeyboardEvent<HTMLTableRowElement>) {
        if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
        event.preventDefault()
        const up = event.key === 'ArrowUp'
        const next = items[items.findIndex((s) => s.symbol === symbol) + (up ? -1 : 1)]
        if (next?.tier === tier)
          move({
            type: 'reorder',
            tier,
            symbol,
            target: next.symbol,
            edge: up ? 'before' : 'after',
          })
      },
    }
  }
}
