import { parseDailyLog, type DailyLog } from "./document"
import { addDays, parseIso, scheduledOn, todoStillKept, type Daily, type Todo } from "./model"

export const LOG_KEEP_DAYS = 60
const LEGACY_LOG_KEY = "my-list-daily-log"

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

export type TodoDueBand = "overdue" | "today" | "soon" | "later"

export type TodoRamp = {
  overdue: number
  today: number
  soon: number
  later: number
  dueNow: number
}

type DayEntry = { due: number; done: number }

export function dailyDueCounts(items: Daily[], today: string): { due: number; done: number; open: number } {
  const dueItems = items.filter((item) => scheduledOn(item.schedule, today))
  const done = dueItems.filter((item) => item.doneOn === today).length
  const due = dueItems.length
  return { due, done, open: due - done }
}

export function todoDueBand(item: Todo, today: string): TodoDueBand | null {
  if (item.doneOn !== null) return null
  if (item.due < today) return "overdue"
  if (item.due === today) return "today"
  if (item.due <= addDays(today, 2)) return "soon"
  return "later"
}

export function todoDueRamp(items: Todo[], today: string): TodoRamp {
  const open = items.filter((item) => item.doneOn === null && todoStillKept(item, today))
  let overdue = 0
  let todayCount = 0
  let soon = 0
  let later = 0
  for (const item of open) {
    const band = todoDueBand(item, today)
    if (band === "overdue") overdue += 1
    else if (band === "today") todayCount += 1
    else if (band === "soon") soon += 1
    else if (band === "later") later += 1
  }
  return { overdue, today: todayCount, soon, later, dueNow: overdue + todayCount }
}

export function todosInDueBand(items: Todo[], band: TodoDueBand, today: string): Todo[] {
  return items
    .filter((item) => todoStillKept(item, today) && todoDueBand(item, today) === band)
    .sort((a, b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title))
}

export function dailyBoardStats(items: Daily[], today: string, log: DailyLog): DailyBoardStats {
  const counts = dailyDueCounts(items, today)
  const live = { due: counts.due, done: counts.done }
  return {
    ...counts,
    streak: dailyStreak(today, live, log),
    week: weekBars(today, live, log),
  }
}

/** Write today's due/done into the synced log and drop entries older than the keep window. */
export function withTodayLogged(log: DailyLog, today: string, due: number, done: number): DailyLog {
  const prev = log[today]
  const cutoff = addDays(today, -LOG_KEEP_DAYS)
  let changed = !prev || prev.due !== due || prev.done !== done
  const next: DailyLog = { ...log, [today]: { due, done } }
  for (const key of Object.keys(next)) {
    if (key < cutoff) {
      delete next[key]
      changed = true
    }
  }
  return changed ? next : log
}

export function sameDailyLog(a: DailyLog, b: DailyLog): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    const left = a[key]
    const right = b[key]
    if (!left || !right) return false
    if (left.due !== right.due || left.done !== right.done) return false
  }
  return true
}

export function mergeDailyLogs(primary: DailyLog, secondary: DailyLog): DailyLog {
  const next: DailyLog = { ...primary }
  for (const [key, value] of Object.entries(secondary)) {
    const current = next[key]
    if (!current) {
      next[key] = value
      continue
    }
    next[key] = {
      due: Math.max(current.due, value.due),
      done: Math.max(current.done, value.done),
    }
  }
  return next
}

/** One-time read of the old device-local log, then remove it. */
export function takeLegacyDailyLog(): DailyLog {
  try {
    const raw = localStorage.getItem(LEGACY_LOG_KEY)
    if (!raw) return {}
    localStorage.removeItem(LEGACY_LOG_KEY)
    return parseDailyLog(JSON.parse(raw))
  } catch {
    return {}
  }
}

function weekBars(today: string, live: DayEntry, log: DailyLog): WeekDayBar[] {
  return weekDayIsos(today).map(({ iso, label }) => {
    const entry = iso === today ? live : log[iso]
    if (!entry || entry.due <= 0) return { iso, label, fill: "none" }
    if (entry.done >= entry.due) return { iso, label, fill: "full" }
    if (entry.done > 0) return { iso, label, fill: "mid" }
    return { iso, label, fill: "empty" }
  })
}

function dailyStreak(today: string, live: DayEntry, log: DailyLog): number {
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
