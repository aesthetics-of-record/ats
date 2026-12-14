// Korean local time, independent of the computer's timezone.
// 07:50 pre-market discovery; hourly from 08:00 through 19:00 on weekdays.
export function catalogSlot(now: number): string | undefined {
  const local = new Date(now + 9 * 3600_000)
  const weekday = local.getUTCDay()
  if (weekday === 0 || weekday === 6) return undefined
  const date = local.toISOString().slice(0, 10)
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes()
  if (minutes < 470) return undefined
  if (minutes < 480) return `${date}:pre`
  return `${date}:${Math.min(local.getUTCHours(), 19)}`
}
