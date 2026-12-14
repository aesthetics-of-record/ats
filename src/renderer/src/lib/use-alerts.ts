import { useCallback, useEffect, useState } from 'react'
import type { AlertCommand, AlertState } from '../../../shared/alerts'
import { ipcError } from './use-ready'

/** Alerts, their routing and channel connections pushed by the main process. */
export function useAlerts() {
  const [state, setState] = useState<AlertState>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let active = true
    const receive = (next?: AlertState) => {
      if (active && next)
        setState((current) => (!current || next.revision >= current.revision ? next : current))
    }
    const unsubscribe = window.desktop.onAlertState(receive)
    void window.desktop
      .getAlertState()
      .then(receive)
      .catch(() => setError('알림을 불러오지 못했습니다.'))
    return () => {
      active = false
      unsubscribe()
    }
  }, [])
  /** Resolves to the failure message, or undefined when the command went through. */
  const run = useCallback(async (value: AlertCommand) => {
    try {
      await window.desktop.manageAlerts(value)
      return undefined
    } catch (cause) {
      return ipcError(cause, '알림 요청에 실패했습니다.')
    }
  }, [])
  const command = useCallback(
    async (value: AlertCommand) => {
      setError(undefined)
      const failure = await run(value)
      if (failure) setError(failure)
      return !failure
    },
    [run],
  )
  return { state, error, setError, command, run }
}
