import { useEffect, useState } from 'react'
import type { ForceSellState } from '../../../shared/force-sell'

/** Today's judged buys and forced market sells, pushed by the main process as they change. */
export function useForceSell() {
  const [state, setState] = useState<ForceSellState>()
  useEffect(() => {
    let active = true
    const receive = (next: ForceSellState | undefined) => {
      if (active && next) setState(next)
    }
    const unsubscribe = window.desktop.onForceSell(receive)
    void window.desktop
      .getForceSell()
      .then(receive)
      .catch(() => {})
    return () => {
      active = false
      unsubscribe()
    }
  }, [])
  return state
}
