import { addDays, parseIso, scheduledOn, todoStillKept, type Daily, type Todo } from "./model"

const LOG_KEY = "my-list-daily-log"
const LOG_KEEP_DAYS = 60

export type DayFill = "full" | "mid" | "empty" | "none"

export type WeekDayBar = {
  iso: string
  label: string
  fill: DayFill
}

export type DailyBoardStats = {
  due: number
  done: number
  open: number
  streak: number
  week: WeekDayBar[]
}

export type TodoRamp = {
  overdue: number
  today: number
  soon: number
  later: number
  dueNow: number
}

type DayEntry = { due: number; done: number }
type DayLog = Record<string, DayEntry>

export function dailyDueCounts(items: Daily[], today: string): { due: number; done: number; open: number } {
  const dueItems = items.filter((item) => scheduledOn(item.schedule, today))
  const done = dueItems.filter((item) => item.doneOn === today).length
  const due = dueItems.length
  return { due, done, open: due - done }
}

export function todoDueRamp(items: Todo[], today: string): TodoRamp {
  const open = items.filter((item) => item.doneOn === null && todoStillKept(item, today))
  const soonEnd = addDays(today, 2)
  let overdue = 0
  let todayCount = 0
  let soon = 0
  let later = 0
  for (const item of open) {
    if (item.due < today) overdue += 1
    else if (item.due === today) todayCount += 1
    else if (item.due <= soonEnd) soon += 1
    else later += 1
  }
  return { overdue, today: todayCount, soon, later, dueNow: overdue + todayCount }
}

export function rememberDailyDay(today: string, due: number, done: number) {
  const log = readLog()
  const prev = log[today]
  if (prev && prev.due === due && prev.done === done) return
  log[today] = { due, done }
  const cutoff = addDays(today, -LOG_KEEP_DAYS)
  for (const key of Object.keys(log)) {
    if (key < cutoff) delete log[key]
  }
  writeLog(log)
}

export function dailyBoardStats(items: Daily[], today: string): DailyBoardStats {
  const counts = dailyDueCounts(items, today)
  rememberDailyDay(today, counts.due, counts.done)
  const live = { due: counts.due, done: counts.done }
  return {
    ...counts,
    streak: dailyStreak(today, live),
    week: weekBars(today, live),
  }
}

function weekBars(today: string, live: DayEntry): WeekDayBar[] {
  const log = readLog()
  return weekDayIsos(today).map(({ iso, label }) => {
    const entry = iso === today ? live : log[iso]
    if (!entry || entry.due <= 0) return { iso, label, fill: "none" }
    if (entry.done >= entry.due) return { iso, label, fill: "full" }
    if (entry.done > 0) return { iso, label, fill: "mid" }
    return { iso, label, fill: "empty" }
  })
}

function dailyStreak(today: string, live: DayEntry): number {
  const log = readLog()
  let streak = 0
  let cursor = today
  for (let step = 0; step < LOG_KEEP_DAYS; step += 1) {
    const entry = cursor === today ? live : log[cursor]
    if (!entry || entry.due <= 0) {
      cursor = addDays(cursor, -1)
      continue
    }
    if (entry.done < entry.due) {
      if (cursor === today) {
        cursor = addDays(cursor, -1)
        continue
      }
      break
    }
    streak += 1
    cursor = addDays(cursor, -1)
  }
  return streak
}

function weekDayIsos(today: string): Array<{ iso: string; label: string }> {
  const weekday = parseIso(today).getDay()
  const mondayOffset = weekday === 0 ? -6 : 1 - weekday
  const monday = addDays(today, mondayOffset)
  const labels = ["M", "T", "W", "T", "F", "S", "S"]
  return labels.map((label, index) => ({ iso: addDays(monday, index), label }))
}

function readLog(): DayLog {
  try {
    const raw = localStorage.getItem(LOG_KEY)
    if (!raw) return {}
    const data = JSON.parse(raw) as DayLog
    if (!data || typeof data !== "object") return {}
    const log: DayLog = {}
    for (const [key, value] of Object.entries(data)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !value || typeof value !== "object") continue
      const due = Number((value as DayEntry).due)
      const done = Number((value as DayEntry).done)
      if (!Number.isFinite(due) || !Number.isFinite(done)) continue
      log[key] = { due: Math.max(0, Math.round(due)), done: Math.max(0, Math.round(done)) }
    }
    return log
  } catch {
    return {}
  }
}

function writeLog(log: DayLog) {
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(log))
  } catch {
    /* Storage can be blocked in a private window. */
  }
}
