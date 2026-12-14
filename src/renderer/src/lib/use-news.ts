import { useCallback, useEffect, useMemo, useState } from 'react'
import type { NewsCommand, NewsMessage, NewsState } from '../../../shared/news'

const errorText = (cause: unknown, fallback: string) =>
  cause instanceof Error
    ? cause.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
    : fallback

/** 급등일보 state pushed by the main process, plus older pages loaded on request. */
export function useNews() {
  const [state, setState] = useState<NewsState>()
  const [older, setOlder] = useState<{ channel: string; messages: NewsMessage[]; more: boolean }>()
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    let active = true
    const receive = (next?: NewsState) => {
      if (active && next)
        setState((current) => (!current || next.revision >= current.revision ? next : current))
    }
    const unsubscribe = window.desktop.onNewsState(receive)
    void window.desktop
      .getNewsState()
      .then(receive)
      .catch(() => setError('급등일보를 불러오지 못했습니다.'))
    return () => {
      active = false
      unsubscribe()
    }
  }, [])
  const channel = state?.settings.channel
  const messages = useMemo(() => {
    const live = state?.messages ?? []
    if (!older || older.channel !== channel) return live
    const ids = new Set(live.map((item) => item.id))
    return [...older.messages.filter((item) => !ids.has(item.id)), ...live]
  }, [state?.messages, older, channel])
  const hasOlder = older && older.channel === channel ? older.more : Boolean(state?.hasOlder)

  const loadOlder = useCallback(async () => {
    const first = messages[0]
    if (!first || !channel || loadingOlder) return
    setLoadingOlder(true)
    try {
      const page = await window.desktop.getOlderNews(first.id)
      setOlder((current) => ({
        channel,
        messages: [...page.messages, ...(current?.channel === channel ? current.messages : [])],
        more: page.hasOlder,
      }))
    } catch (cause) {
      setError(errorText(cause, '이전 메시지를 불러오지 못했습니다.'))
    } finally {
      setLoadingOlder(false)
    }
  }, [messages, channel, loadingOlder])

  const command = useCallback(async (value: NewsCommand) => {
    setError(undefined)
    try {
      await window.desktop.manageNews(value)
      return true
    } catch (cause) {
      setError(errorText(cause, '급등일보 요청에 실패했습니다.'))
      return false
    }
  }, [])

  return { state, messages, hasOlder, loadOlder, loadingOlder, error, setError, command }
}

export { errorText as newsErrorText }
