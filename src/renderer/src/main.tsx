import React from 'react'
import ReactDOM from 'react-dom/client'
import { isWidgetKind, WIDGETS } from '../../shared/widgets'
import App from './App'
import { MarketWidgets } from './components/market-widgets'
import { PreviewProvider } from './components/preview-context'
import { StickyAlerts } from './components/sticky-alerts'
import { StockMentionsProvider } from './components/stock-mentions'
import './styles/globals.css'

const root = document.getElementById('root')
if (!root) throw new Error('Root element not found')

const kind = new URLSearchParams(window.location.hash.slice(1)).get('widget')
/** The always-on-top alert stack runs in its own transparent window. */
const alertStack = window.location.hash === '#alerts'
if (alertStack) document.documentElement.classList.add('alert-window')
if (isWidgetKind(kind) || alertStack) {
  document.title = isWidgetKind(kind) ? `${WIDGETS[kind]} · ATS` : 'ATS 알림'
  const applyTheme = () => {
    let dark = false
    try {
      dark = localStorage.getItem('ats:theme') === 'dark'
    } catch {
      /* Default light. */
    }
    document.documentElement.classList.toggle('dark', dark)
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  }
  applyTheme()
  window.addEventListener('storage', applyTheme)
}
ReactDOM.createRoot(root).render(
  <React.StrictMode>
    {alertStack ? (
      <StickyAlerts />
    ) : isWidgetKind(kind) ? (
      <MarketWidgets detachedKind={kind} />
    ) : (
      <StockMentionsProvider>
        <PreviewProvider>
          <App />
        </PreviewProvider>
      </StockMentionsProvider>
    )}
  </React.StrictMode>,
)
