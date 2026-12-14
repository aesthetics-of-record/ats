import { useCallback, useEffect, useState } from 'react'
import type { ReadyCommand, ReadyState } from '../../../shared/ready'

/** The message of a failed IPC call without Electron's prefix. */
export const ipcError = (cause: unknown, fallback: string) =>
  cause instanceof Error
    ? cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || fallback
    : fallback

/** Ready-list rules, checks, signals and analyses pushed by the main process. */
export function useReady() {
  const [state, setState] = useState<ReadyState>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let active = true
    const receive = (next?: ReadyState) => {
      if (active && next)
        setState((current) => (!current || next.revision >= current.revision ? next : current))
    }
    const unsubscribe = window.desktop.onReadyState(receive)
    void window.desktop
      .getReadyState()
      .then(receive)
      .catch(() => setError('준비된 종목 상태를 불러오지 못했습니다.'))
    return () => {
      active = false
      unsubscribe()
    }
  }, [])
  const command = useCallback(async (value: ReadyCommand) => {
    setError(undefined)
    try {
      await window.desktop.manageReady(value)
      return true
    } catch (cause) {
      setError(ipcError(cause, '요청에 실패했습니다.'))
      return false
    }
  }, [])
  return { state, error, setError, command }
}
