import { tagLabel, type Daily, type DailySchedule, type MonthWeek, type Step, type Todo } from "./model"

export type DailyLog = Record<string, { due: number; done: number }>

export type ListDocument = {
  version: 1
  dailies: Daily[]
  todos: Todo[]
  tags: string[]
  dailyLog: DailyLog
  updatedAt: string
}

export function emptyListDocument(): ListDocument {
  return { version: 1, dailies: [], todos: [], tags: [], dailyLog: {}, updatedAt: "" }
}

export function listHasData(doc: ListDocument): boolean {
  return doc.dailies.length > 0 || doc.todos.length > 0
}

export function withUpdatedAt(doc: ListDocument, when = new Date()): ListDocument {
  return { ...doc, updatedAt: when.toISOString() }
}

/** Three-way merge so concurrent edits on different devices keep both sides' changes. */
export function mergeListDocuments(base: ListDocument, local: ListDocument, remote: ListDocument): ListDocument {
  return {
    version: 1,
    dailies: mergeById(base.dailies, local.dailies, remote.dailies),
    todos: mergeById(base.todos, local.todos, remote.todos),
    tags: uniqueTags([...remote.tags, ...local.tags]),
    dailyLog: mergeDailyLogs(local.dailyLog, remote.dailyLog),
    updatedAt: newerStamp(local.updatedAt, remote.updatedAt),
  }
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

const DATE = /^\d{4}-\d{2}-\d{2}$/

export function serializeList(doc: ListDocument): string {
  return `${JSON.stringify(
    {
      version: 1,
      dailies: doc.dailies,
      todos: doc.todos,
      tags: doc.tags,
      dailyLog: doc.dailyLog ?? {},
      updatedAt: doc.updatedAt ?? "",
    },
    null,
    2,
  )}\n`
}

export function parseListDocument(text: string): ListDocument | null {
  if (text.trim() === "") return emptyListDocument()
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(data) || data.version !== 1) return null
  if (!Array.isArray(data.dailies) || !Array.isArray(data.todos)) return null
  const dailies: Daily[] = []
  for (const item of data.dailies) {
    const daily = parseDaily(item)
    if (!daily) return null
    dailies.push(daily)
  }
  const todos: Todo[] = []
  for (const item of data.todos) {
    const todo = parseTodo(item)
    if (!todo) return null
    todos.push(todo)
  }
  const tags = uniqueTags([parseTagList(data.tags), dailies.flatMap((item) => item.tags ?? []), todos.flatMap((item) => item.tags ?? [])].flat())
  const updatedAt = typeof data.updatedAt === "string" ? data.updatedAt : ""
  return { version: 1, dailies, todos, tags, dailyLog: parseDailyLog(data.dailyLog), updatedAt }
}

function mergeById<T extends { id: string }>(base: T[], local: T[], remote: T[]): T[] {
  const baseMap = indexById(base)
  const localMap = indexById(local)
  const remoteMap = indexById(remote)
  const ids = new Set([...baseMap.keys(), ...localMap.keys(), ...remoteMap.keys()])
  const merged: T[] = []
  for (const id of ids) {
    const baseItem = baseMap.get(id)
    const localItem = localMap.get(id)
    const remoteItem = remoteMap.get(id)
    if (localItem && remoteItem) {
      if (stableEqual(localItem, remoteItem) || !baseItem || stableEqual(baseItem, remoteItem)) merged.push(localItem)
      else if (stableEqual(baseItem, localItem)) merged.push(remoteItem)
      else merged.push(localItem)
      continue
    }
    if (localItem && !remoteItem) {
      if (!baseItem || !stableEqual(baseItem, localItem)) merged.push(localItem)
      continue
    }
    if (!localItem && remoteItem) {
      if (!baseItem || !stableEqual(baseItem, remoteItem)) merged.push(remoteItem)
    }
  }
  return merged
}

function indexById<T extends { id: string }>(items: T[]): Map<string, T> {
  const map = new Map<string, T>()
  for (const item of items) map.set(item.id, item)
  return map
}

function stableEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function newerStamp(left: string, right: string): string {
  if (!left) return right
  if (!right) return left
  return left >= right ? left : right
}

export function parseDailyLog(value: unknown): DailyLog {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  const log: DailyLog = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!DATE.test(key) || !isRecord(entry)) continue
    const due = Number(entry.due)
    const done = Number(entry.done)
    if (!Number.isFinite(due) || !Number.isFinite(done)) continue
    log[key] = { due: Math.max(0, Math.round(due)), done: Math.max(0, Math.round(done)) }
  }
  return log
}

function parseDaily(value: unknown): Daily | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.title !== "string") return null
  const schedule = parseSchedule(value.schedule)
  const steps = parseSteps(value.steps)
  const doneOn = parseOptionalDate(value.doneOn)
  if (!schedule || !steps || doneOn === undefined) return null
  return {
    id: value.id,
    title: value.title,
    description: typeof value.description === "string" ? value.description : "",
    schedule,
    steps,
    doneOn,
    tags: parseTagList(value.tags),
  }
}

function parseTodo(value: unknown): Todo | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.title !== "string") return null
  const start = value.start === null ? null : parseOptionalDate(value.start)
  const due = typeof value.due === "string" && DATE.test(value.due) ? value.due : null
  const steps = parseSteps(value.steps)
  const doneOn = parseOptionalDate(value.doneOn)
  if (start === undefined || !due || !steps || doneOn === undefined) return null
  return {
    id: value.id,
    title: value.title,
    description: typeof value.description === "string" ? value.description : "",
    start,
    due,
    steps,
    doneOn,
    tags: parseTagList(value.tags),
  }
}

function parseSchedule(value: unknown): DailySchedule | null {
  if (!isRecord(value)) return null
  if (value.kind === "every-day" || value.kind === "weekdays") return { kind: value.kind }
  if (value.kind === "month-day" && typeof value.day === "number" && value.day >= 1 && value.day <= 31) {
    return { kind: "month-day", day: value.day }
  }
  if (
    value.kind === "month-weekday" &&
    typeof value.week === "number" &&
    value.week >= 1 &&
    value.week <= 5 &&
    typeof value.day === "number" &&
    value.day >= 0 &&
    value.day <= 6
  ) {
    return { kind: "month-weekday", week: value.week as MonthWeek, day: value.day }
  }
  if (value.kind !== "days" || !Array.isArray(value.days)) return null
  const days = value.days.filter((day): day is number => typeof day === "number" && day >= 0 && day <= 6)
  return { kind: "days", days }
}

function parseSteps(value: unknown): Step[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const steps: Step[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.title !== "string" || typeof item.done !== "boolean") return null
    steps.push({ id: item.id, title: item.title, done: item.done })
  }
  return steps
}

function parseOptionalDate(value: unknown): string | null | undefined {
  if (value === null) return null
  if (typeof value === "string" && DATE.test(value)) return value
  return undefined
}

function parseTagList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return uniqueTags(value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter((item) => item !== ""))
}

function uniqueTags(tags: string[]): string[] {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const tag of tags) {
    const label = tagLabel(tag)
    if (!label || seen.has(label)) continue
    seen.add(label)
    unique.push(label)
  }
  return unique
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
