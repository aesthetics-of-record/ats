/** Main-process modules the visual check runs for real, bundled by scripts/check-visualizations.mjs. */
export { AlertCenter } from '../../src/main/alert-center.ts'
export { AlertWindow } from '../../src/main/alert-window.ts'
export { parseAlertCommand } from '../../src/shared/alerts.ts'
export {
  defaultReadySettings,
  evaluateReadyRules,
  parseReadyCommand,
} from '../../src/shared/ready.ts'
