import { useEffect, useState } from 'react'
import type { AccountSnapshot } from '../../../shared/account'

/** Last snapshot across hook instances so remounts (stock switches) never flash empty. */
let lastKnown: AccountSnapshot | undefined

/**
 * Kiwoom holdings and today's orders as stored by the main process every 10 seconds. Reading
 * the stored snapshot costs no Kiwoom request, so polling it often is free.
 */
export function useAccount(enabled = true) {
  const [state, setState] = useState(lastKnown)
  useEffect(() => {
    if (!enabled) return
    let active = true
    const load = async () => {
      const next = await window.desktop.getAccountSnapshot().catch(() => undefined)
      if (active && next) {
        lastKnown = next
        setState(next)
      }
    }
    void load()
    const timer = setInterval(() => void load(), 3000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [enabled])
  return enabled ? state : undefined
}
