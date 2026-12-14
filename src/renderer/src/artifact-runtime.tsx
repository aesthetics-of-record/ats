import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import * as CardParts from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from '@/components/ui/native-select'
import { Separator } from '@/components/ui/separator'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import * as TableParts from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import {
  Chart,
  DashboardGrid,
  DataTable,
  MetricCard,
  SourceList,
  StatusBadge,
} from './components/artifact-components'
import './styles/artifact-runtime.css'

function failure(message: string) {
  const root = document.getElementById('root')
  if (root) {
    root.replaceChildren()
    const error = document.createElement('p')
    error.setAttribute('role', 'alert')
    error.className = 'rounded-lg border border-border p-4 text-sm text-muted-foreground'
    error.textContent = `시각화를 실행하지 못했습니다: ${message.slice(0, 300)}`
    root.append(error)
  }
}
class Boundary extends React.Component<{ children: React.ReactNode }, { error?: string }> {
  state: { error?: string } = {}
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
  render() {
    return this.state.error ? (
      <p role="alert" className="rounded-lg border border-border p-4 text-sm text-muted-foreground">
        시각화를 실행하지 못했습니다: {this.state.error.slice(0, 300)}
      </p>
    ) : (
      this.props.children
    )
  }
}
const runtime = {
  React,
  useState: React.useState,
  useEffect: React.useEffect,
  useMemo: React.useMemo,
  useRef: React.useRef,
  useCallback: React.useCallback,
  useReducer: React.useReducer,
  Button,
  Badge,
  Input,
  Textarea,
  Slider,
  Switch,
  Separator,
  ...CardParts,
  ...TableParts,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  NativeSelect,
  NativeSelectOption,
  NativeSelectOptGroup,
  Chart,
  DashboardGrid,
  DataTable,
  MetricCard,
  SourceList,
  StatusBadge,
  fail: failure,
  mount: (App: React.ComponentType) => {
    const root = document.getElementById('root')
    if (!root) throw new Error('시각화 루트가 없습니다.')
    createRoot(root).render(
      <Boundary>
        <App />
      </Boundary>,
    )
  },
}
Object.defineProperty(globalThis, 'ATS', {
  value: Object.freeze(runtime),
  writable: false,
  configurable: false,
})
window.addEventListener('error', (event) => failure(event.message))
window.addEventListener('unhandledrejection', (event) => failure(String(event.reason)))
