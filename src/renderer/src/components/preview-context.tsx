import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from 'react'
import { type ArtifactKind, webUrl } from '../../../shared/visualization'

export type Artifact = { kind: ArtifactKind; source: string }
export type Preview = { kind: 'web'; url: string } | Artifact
const Context = createContext<{
  preview?: Preview
  open: (preview: Preview) => void
  close: () => void
} | null>(null)
export function PreviewProvider({ children }: { children: ReactNode }) {
  const [preview, setPreview] = useState<Preview>()
  const open = useCallback((next: Preview) => {
    if (next.kind === 'web') next = { ...next, url: webUrl(next.url) }
    setPreview(next)
  }, [])
  const close = useCallback(() => setPreview(undefined), [])
  const value = useMemo(() => ({ preview, open, close }), [preview, open, close])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
export function usePreview() {
  const context = useContext(Context)
  if (!context) throw new Error('미리보기 공급자가 필요합니다.')
  return context
}
