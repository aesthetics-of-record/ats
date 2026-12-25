/** Main-process modules the visual check runs for real, bundled by scripts/check-visualizations.mjs. */
export { AlertCenter } from '../../src/main/alert-center.ts'
export { AlertWindow } from '../../src/main/alert-window.ts'
export { ChartRenderer } from '../../src/main/chart-renderer.ts'
export { StockSnapshots } from '../../src/main/stock-snapshot.ts'
export { parseAlertCommand } from '../../src/shared/alerts.ts'
export {
  defaultReadySettings,
  defaultSignalConditions,
  evaluateReadyRules,
  parseReadyCommand,
} from '../../src/shared/ready.ts'
export { parseWatchCommand, reorderWatchStocks } from '../../src/shared/watchlist.ts'
