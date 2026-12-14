import { useEffect, useState } from 'react'
import type { WatchCommand, WatchState } from '../../../shared/watchlist'

export function useWatchlist() {
  const [state, setState] = useState<WatchState>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let active = true
    const receive = (next: WatchState) => {
      if (active) setState((old) => (!old || next.revision >= old.revision ? next : old))
    }
    const unsubscribe = window.desktop.onWatchState(receive)
    void window.desktop
      .getWatchState()
      .then(receive)
      .catch(() => setError('관심종목을 불러오지 못했습니다.'))
    return () => {
      active = false
      unsubscribe()
    }
  }, [])
  /** Resolves to the failure message, or undefined when the command went through. */
  async function run(value: WatchCommand) {
    try {
      await window.desktop.manageWatch(value)
      return undefined
    } catch (cause) {
      return cause instanceof Error
        ? cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
        : '관심종목 요청 실패'
    }
  }
  async function command(value: WatchCommand) {
    setError(undefined)
    const failure = await run(value)
    if (failure) setError(failure)
    return !failure
  }
  return { state, error, setError, command, run }
}
