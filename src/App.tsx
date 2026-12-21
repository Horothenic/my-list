import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react"
import { flushSync } from "react-dom"
import {
  emptyListDocument,
  listHasData,
  mergeDailyLogs,
  parseListDocument,
  serializeList,
  type DailyLog,
  type ListDocument,
} from "./document"
import {
  claimDriveSessionFromUrl,
  clearDriveToken,
  commitDriveList,
  currentDriveToken,
  driveConfigured,
  driveNeedsSignIn,
  driveSignInCancelled,
  driveTokenFresh,
  driveTokenForSave,
  ensureDriveToken,
  hasDriveSession,
  loadGoogleIdentity,
  openDriveList,
  requestDriveToken,
  type DriveSync,
} from "./drive"
import { Editor, type Draft } from "./Editor"
import { usePopupExit } from "./popupExit"
import { Logo } from "./Logo"
import { Settings } from "./Settings"
import {
  allowStoredFile,
  downloadList,
  filePickerAvailable,
  forgetListFile,
  loadLocal,
  loadLocalCopy,
  openListFile,
  persistLocal,
  pickerWasCancelled,
  readGrantedList,
  saveDriveLink,
  saveDriveSynced,
  saveListFile,
  saveSource,
  saveVisible,
  rememberEmptyList,
} from "./localStore"
import {
  dailyDoneFor,
  dailyFilterLabel,
  dueMarker,
  formatMonthDay,
  formatToolbarDate,
  isoDate,
  itemTags,
  matchesTags,
  tagLabel,
  scheduleLabel,
  scheduledOn,
  todoFilterLabel,
  todoStillKept,
  visibleDailies,
  visibleTodos,
  type Daily,
  type DailyFilter,
  type DailySchedule,
  type OpenMenu,
  type Pane,
  type SourceId,
  type Step,
  type Todo,
  type TodoFilter,
} from "./model"
import {
  dailyBoardStats,
  dailyDueCounts,
  takeLegacyDailyLog,
  todoDueRamp,
  todosInDueBand,
  withTodayLogged,
  type TodoDueBand,
} from "./boards"
import { DailyBoard, TodoBoard } from "./SectionBoards"
import { sampleDailies, sampleTodos } from "./sample"
import { accentPaint, rememberColors, rememberTheme, storedColors, storedTheme, surfacePaint, type CustomColors, type ThemeName } from "./theme"

const NOTE_MS = 5000
const NOTE_EXIT_MS = 180
const HOLD_MS = 125
const CLOSE_MS = 280

type ActionNote = { id: number; pane: Pane; label: string; detail: string; undo: () => void }
type PendingDelete = { mode: "daily" | "todo"; id: string; title: string }
const PANE_KEY = "my-list-pane"
const DAILY_FILTER_KEY = "my-list-daily-filter"
const TODO_FILTER_KEY = "my-list-todo-filter"
const TAG_FILTER_KEY = "my-list-tag-filter"
const WIDTH_KEY = "my-list-dailies-width"
const REFRESH_EVERY_MS = 15_000

function storedPane(): Pane {
  try {
    return localStorage.getItem(PANE_KEY) === "todos" ? "todos" : "dailies"
  } catch {
    return "dailies"
  }
}

function storedDailyFilter(): DailyFilter {
  try {
    return localStorage.getItem(DAILY_FILTER_KEY) === "all" ? "all" : "due"
  } catch {
    return "due"
  }
}

function storedTodoFilter(): TodoFilter {
  try {
    const value = localStorage.getItem(TODO_FILTER_KEY)
    return value === "all" || value === "planned" ? value : "due"
  } catch {
    return "due"
  }
}

function storedDailiesWidth(): number {
  try {
    const raw = localStorage.getItem(WIDTH_KEY)
    const value = Number(raw)
    if (raw && Number.isFinite(value)) return Math.round(Math.min(Math.max(value, 260), 1600))
  } catch {
    /* Storage can be blocked in a private window. */
  }
  return 500
}

function rememberDailiesWidth(width: number) {
  try {
    localStorage.setItem(WIDTH_KEY, String(width))
  } catch {
    /* Storage can be blocked in a private window. */
  }
}

function storedTagFilter(): string[] {
  try {
    const raw = localStorage.getItem(TAG_FILTER_KEY)
    const data: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(data) ? data.filter((item): item is string => typeof item === "string").map(tagLabel).filter((tag) => tag !== "") : []
  } catch {
    return []
  }
}

function catalogTags(doc: ListDocument): string[] {
  const fromItems = [...doc.dailies.flatMap((item) => itemTags(item)), ...doc.todos.flatMap((item) => itemTags(item))]
  const names = [...(Array.isArray(doc.tags) ? doc.tags : []), ...fromItems]
  const seen = new Set<string>()
  const tags: string[] = []
  for (const tag of names) {
    const label = tagLabel(tag)
    if (!label || seen.has(label)) continue
    seen.add(label)
    tags.push(label)
  }
  return tags
}

function scheduleFromDraft(draft: Extract<Draft, { mode: "daily" }>): DailySchedule {
  if (draft.scheduleKind === "days") return { kind: "days", days: [...draft.days].sort((a, b) => a - b) }
  if (draft.scheduleKind === "month-day") return { kind: "month-day", day: draft.monthDay }
  if (draft.scheduleKind === "month-weekday") return { kind: "month-weekday", week: draft.monthWeek, day: draft.monthWeekday }
  return { kind: draft.scheduleKind }
}

const dailyFilters: DailyFilter[] = ["all", "due"]
const todoFilters: TodoFilter[] = ["all", "due", "planned"]

export function App() {
  const [today, setToday] = useState(() => isoDate(new Date()))
  const [toolbarDate, setToolbarDate] = useState(() => formatToolbarDate(new Date()))
  const [source, setSource] = useState<SourceId>("local")
  const [pane, setPane] = useState<Pane>(storedPane)
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [theme, setTheme] = useState<ThemeName>(storedTheme)
  const [colors, setColors] = useState<CustomColors>(storedColors)
  const [dailyFilter, setDailyFilter] = useState<DailyFilter>(storedDailyFilter)
  const [todoFilter, setTodoFilter] = useState<TodoFilter>(storedTodoFilter)
  const [todoDueBand, setTodoDueBand] = useState<TodoDueBand | null>(null)
  const [selectedTags, setSelectedTags] = useState<string[]>(storedTagFilter)
  const [dailies, setDailies] = useState<Daily[]>([])
  const [todos, setTodos] = useState<Todo[]>([])
  const [tags, setTags] = useState<string[]>([])
  const [dailyLog, setDailyLog] = useState<DailyLog>({})
  const [loaded, setLoaded] = useState(false)
  const [fileName, setFileName] = useState<string | null>(null)
  const [needsPermission, setNeedsPermission] = useState(false)
  const [storageNote, setStorageNote] = useState<string | null>(null)
  const [driveFileName, setDriveFileName] = useState<string | null>(null)
  const [, setDriveSignedIn] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [driveConnectChoice, setDriveConnectChoice] = useState<{ token: string; gen: number } | null>(null)
  const [driveBanner, setDriveBanner] = useState<{ kind: "conflict" | "signin" | "error"; message: string } | null>(null)
  const [actionNote, setActionNote] = useState<ActionNote | null>(null)
  const [noteLeaving, setNoteLeaving] = useState(false)
  const noteExit = useRef(0)
  const noteLeavingRef = useRef(false)
  const dismissNoteRef = useRef<(id: number) => void>(() => {})
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)
  const noteSeq = useRef(0)
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null)
  const [installed, setInstalled] = useState(
    () => window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true,
  )
  const [editor, setEditor] = useState<Draft | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const sourceRef = useRef<SourceId>("local")
  const driveFileRef = useRef<{ id: string; name: string } | null>(null)
  const driveBaseRef = useRef<string | null>(null)
  const conflictRef = useRef(false)
  const pendingDriveDoc = useRef<ListDocument | null>(null)
  const lastSent = useRef<string | null>(null)
  const saveGen = useRef(0)
  const saveQueue = useRef(Promise.resolve())
  const connectingRef = useRef(false)
  const connectGen = useRef(0)
  const refreshingRef = useRef(false)
  const refreshFromSourceRef = useRef<(manual: boolean, retrySignIn?: boolean) => Promise<void>>(async () => {})
  const editorRef = useRef<Draft | null>(null)
  const pullRef = useRef<{ pane: Pane; id: number; y: number; pulling: boolean } | null>(null)
  const suppressClickRef = useRef(false)
  const [pull, setPull] = useState(0)
  const [pullPane, setPullPane] = useState<Pane | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const dailiesRef = useRef(dailies)
  const todosRef = useRef(todos)
  const tagsRef = useRef(tags)
  const dailyLogRef = useRef(dailyLog)
  const todayRef = useRef(today)
  const updatedAtRef = useRef("")
  dailiesRef.current = dailies
  todosRef.current = todos
  tagsRef.current = tags
  dailyLogRef.current = dailyLog
  todayRef.current = today
  editorRef.current = editor

  function refreshCalendarDay() {
    const now = new Date()
    const next = isoDate(now)
    setToolbarDate(formatToolbarDate(now))
    if (next === todayRef.current) return false
    todayRef.current = next
    setToday(next)
    return true
  }
  const [openSteps, setOpenSteps] = useState<Record<string, boolean>>({})
  const [dailiesWidth, setDailiesWidth] = useState(storedDailiesWidth)
  const [dragging, setDragging] = useState(false)
  const columnsRef = useRef<HTMLDivElement>(null)
  const dailiesRowsRef = useRef<HTMLUListElement>(null)
  const todosRowsRef = useRef<HTMLUListElement>(null)
  const pendingExit = useRef<Record<string, number>>({})
  const closing = useRef(new Set<string>())
  const [leaving, setLeaving] = useState<Record<string, true>>({})
  const editorPopup = usePopupExit(() => {
    setPendingDelete(null)
    setEditor(null)
  })
  const deletePopup = usePopupExit(() => setPendingDelete(null))

  useEffect(() => {
    if (!openMenu) return
    const close = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest("[data-menu-root]")) return
      setOpenMenu(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenMenu(null)
    }
    document.addEventListener("pointerdown", close)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("pointerdown", close)
      document.removeEventListener("keydown", onKey)
    }
  }, [openMenu])

  useEffect(() => () => {
    window.clearTimeout(noteExit.current)
    for (const timer of Object.values(pendingExit.current)) window.clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!actionNote) return
    const id = actionNote.id
    const timer = window.setTimeout(() => dismissNoteRef.current(id), NOTE_MS)
    return () => window.clearTimeout(timer)
  }, [actionNote])

  useEffect(() => {
    if (!pendingDelete) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.stopImmediatePropagation()
      deletePopup.finish()
    }
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
  }, [pendingDelete])

  function listDocument(): ListDocument {
    const day = todayRef.current
    return {
      version: 1,
      dailies: dailiesRef.current,
      todos: todosRef.current.filter((item) => todoStillKept(item, day)),
      tags: tagsRef.current,
      dailyLog: dailyLogRef.current,
      updatedAt: updatedAtRef.current,
    }
  }

  function applyDriveSync(sync: DriveSync, browserDoc: ListDocument) {
    saveGen.current += 1
    driveFileRef.current = sync.link
    setDriveFileName(sync.link.name)
    conflictRef.current = sync.kind === "conflict"
    if (sync.kind === "opened") {
      driveBaseRef.current = sync.base
      showDocument(sync.document)
      lastSent.current = serializeList(listDocument())
      setDriveBanner(null)
      void saveDriveSynced(sync.document, sync.link, sync.base)
      return
    }
    if (sync.kind === "in-sync") {
      driveBaseRef.current = sync.base
      lastSent.current = serializeList(browserDoc)
      setDriveBanner(null)
      void saveDriveSynced(browserDoc, sync.link, sync.base)
      return
    }
    pendingDriveDoc.current = sync.document
    void saveVisible(browserDoc)
    void saveDriveLink(sync.link)
    setDriveBanner({ kind: "conflict", message: "This browser and Google Drive both have changes." })
  }

  async function refreshFromSource(manual: boolean, retrySignIn = manual) {
    if (refreshingRef.current || connectingRef.current || conflictRef.current || editorRef.current) return
    const currentText = serializeList(listDocument())
    const dirty = lastSent.current !== null && currentText !== lastSent.current
    // A failed Drive sign-in leaves local edits unsaved. Still pull so the page can catch up after sleep.
    if (dirty && !manual && (sourceRef.current !== "drive" || currentDriveToken())) return
    refreshingRef.current = true
    setRefreshing(true)
    const startedAt = performance.now()
    try {
      if (sourceRef.current === "drive") {
        const token = await ensureDriveToken(retrySignIn)
        if (!token || sourceRef.current !== "drive" || editorRef.current) {
          if (sourceRef.current === "drive" && !token && retrySignIn && !hasDriveSession()) {
            setDriveSignedIn(false)
            setDriveBanner({ kind: "signin", message: "Sign in to Google Drive to update this list." })
          }
          return
        }
        setDriveSignedIn(true)
        const doc = listDocument()
        const started = serializeList(doc)
        const sync = await openDriveList(token, doc, driveFileRef.current, driveBaseRef.current, todayRef.current)
        if (sourceRef.current !== "drive" || editorRef.current || conflictRef.current) return
        if (serializeList(listDocument()) !== started) return
        applyDriveSync(sync, doc)
        return
      }
      const fresh = await readGrantedList()
      if (editorRef.current || sourceRef.current !== "local") return
      if (!fresh.document) {
        if (manual && fresh.needsPermission) setNeedsPermission(true)
        return
      }
      const latest = serializeList(listDocument())
      if (!manual && lastSent.current !== null && latest !== lastSent.current) return
      const text = serializeList(fresh.document)
      if (text === latest) return
      await persistLocal(fresh.document)
      lastSent.current = text
      showDocument(fresh.document)
    } catch (error) {
      if (sourceRef.current === "drive" && driveNeedsSignIn(error)) {
        if (!hasDriveSession()) {
          clearDriveToken()
          setDriveSignedIn(false)
          if (retrySignIn || manual) setDriveBanner({ kind: "signin", message: "Sign in to Google Drive to update this list." })
        } else if (manual) {
          setDriveBanner({ kind: "signin", message: "Sign in to Google Drive to update this list." })
        }
      } else if ((manual || retrySignIn) && sourceRef.current === "drive" && (currentDriveToken() || hasDriveSession())) {
        if (manual) setDriveBanner({ kind: "error", message: driveErrorMessage(error, "Could not update from Google Drive.") })
      } else if (manual && sourceRef.current === "local") {
        setStorageNote("Could not update the list.")
      }
    } finally {
      // Keep the busy state visible long enough that taps feel acknowledged on phones.
      const minMs = manual ? 480 : 320
      const wait = Math.max(0, minMs - (performance.now() - startedAt))
      if (wait > 0) await new Promise<void>((resolve) => window.setTimeout(resolve, wait))
      refreshingRef.current = false
      setRefreshing(false)
      if (manual) setPullPane(null)
    }
  }
  refreshFromSourceRef.current = refreshFromSource

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault()
      setInstallEvent(event as BeforeInstallPromptEvent)
    }
    const onInstalled = () => {
      setInstalled(true)
      setInstallEvent(null)
    }
    window.addEventListener("beforeinstallprompt", onPrompt)
    window.addEventListener("appinstalled", onInstalled)
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt)
      window.removeEventListener("appinstalled", onInstalled)
    }
  }, [])

  useEffect(() => {
    let cancel = false
    const fallback: ListDocument = {
      version: 1,
      dailies: sampleDailies,
      todos: sampleTodos.filter((item) => todoStillKept(item, today)),
      tags: [],
      dailyLog: {},
      updatedAt: "",
    }
    if (driveConfigured()) void loadGoogleIdentity().catch(() => undefined)
    void claimDriveSessionFromUrl()
      .catch(() => undefined)
      .then(() => loadLocal(fallback))
      .then(async (snapshot) => {
        if (cancel) return
        sourceRef.current = snapshot.source
        driveFileRef.current = snapshot.driveFile
        driveBaseRef.current = snapshot.driveBase
        showDocument(snapshot.document)
        lastSent.current = serializeList(listDocument())
        setFileName(snapshot.fileName)
        setNeedsPermission(snapshot.needsPermission)
        setSource(snapshot.source)
        setDriveFileName(snapshot.driveFile?.name ?? null)
        setLoaded(true)
        if (snapshot.source !== "drive") return
        if (!driveConfigured()) {
          setDriveBanner({ kind: "error", message: "Add a Google client ID to save to Google Drive." })
          return
        }
        const gen = ++connectGen.current
        connectingRef.current = true
        try {
          const token = await ensureDriveToken(true)
          if (cancel || connectGen.current !== gen) return
          if (!token) {
            setDriveSignedIn(false)
            if (!hasDriveSession()) {
              setDriveBanner({ kind: "signin", message: "Sign in to Google Drive to update this list." })
            }
            return
          }
          setDriveSignedIn(true)
          const saved = listDocument()
          const sync = await openDriveList(token, saved, snapshot.driveFile, snapshot.driveBase, todayRef.current)
          if (cancel || connectGen.current !== gen || sourceRef.current !== "drive") return
          if (serializeList(listDocument()) !== serializeList(saved)) return
          applyDriveSync(sync, saved)
          if (
            sync.kind === "opened" &&
            saved.dailies.length + saved.todos.length === 0 &&
            sync.document.dailies.length + sync.document.todos.length > 0
          ) {
            setDriveBanner({ kind: "error", message: "Brought your list back from the previous copy on Google Drive." })
          }
        } catch (error) {
          if (cancel || connectGen.current !== gen) return
          if (driveNeedsSignIn(error) && !hasDriveSession()) {
            clearDriveToken()
            setDriveSignedIn(false)
            setDriveBanner({ kind: "signin", message: "Sign in to Google Drive to update this list." })
            return
          }
          if (driveNeedsSignIn(error)) {
            setDriveSignedIn(false)
            setDriveBanner({ kind: "signin", message: "Sign in to Google Drive to update this list." })
            return
          }
          setDriveBanner({ kind: "error", message: driveErrorMessage(error, "Could not open Google Drive.") })
        } finally {
          if (connectGen.current === gen) connectingRef.current = false
        }
      })
      .catch(() => {
        if (cancel) return
        lastSent.current = serializeList(fallback)
        showDocument(fallback)
        setStorageNote("Could not open the saved list.")
        setLoaded(true)
      })
    return () => {
      cancel = true
    }
  }, [])

  useEffect(() => {
    if (!loaded) return
    const doc: ListDocument = {
      version: 1,
      dailies,
      todos: todos.filter((item) => todoStillKept(item, today)),
      tags,
      dailyLog,
      updatedAt: updatedAtRef.current,
    }
    const text = serializeList(doc)
    if (text === lastSent.current) return
    const timer = window.setTimeout(() => {
      const gen = ++saveGen.current
      saveQueue.current = saveQueue.current
        .catch(() => undefined)
        .then(async () => {
          while (connectingRef.current) await new Promise((resolve) => window.setTimeout(resolve, 40))
          if (saveGen.current !== gen) return
          const latest = listDocument()
          try {
            if (sourceRef.current === "drive") {
              if (conflictRef.current) {
                await saveVisible(latest)
                return
              }
              const token = await driveTokenForSave()
              if (saveGen.current !== gen || sourceRef.current !== "drive") return
              const link = driveFileRef.current
              if (!token || !link) {
                await saveVisible(latest)
                if (!hasDriveSession()) {
                  setDriveSignedIn(false)
                  setDriveBanner({ kind: "signin", message: "Sign in to Google Drive to save this list." })
                }
                return
              }
              const committed = await commitDriveList(token, link, latest, driveBaseRef.current)
              if (saveGen.current !== gen || sourceRef.current !== "drive") return
              driveBaseRef.current = committed.base
              updatedAtRef.current = committed.document.updatedAt
              const localComparable = serializeList({ ...latest, updatedAt: "" })
              const mergedComparable = serializeList({ ...committed.document, updatedAt: "" })
              if (localComparable !== mergedComparable) showDocument(committed.document)
              await saveDriveSynced(committed.document, link, committed.base)
              lastSent.current = committed.base
              setDriveBanner(null)
              setDriveSignedIn(true)
              rememberEmptyList(committed.document.dailies.length === 0 && committed.document.todos.length === 0)
              return
            } else {
              const result = await persistLocal(latest)
              if (saveGen.current !== gen || sourceRef.current !== "local") return
              setFileName(result.fileName)
              setNeedsPermission(result.needsPermission)
              setStorageNote(null)
            }
            if (saveGen.current === gen) lastSent.current = serializeList(latest)
            rememberEmptyList(latest.dailies.length === 0 && latest.todos.length === 0)
          } catch (error) {
            if (sourceRef.current === "drive") {
              await saveVisible(latest).catch(() => undefined)
              if (driveNeedsSignIn(error)) {
                if (!hasDriveSession()) {
                  setDriveSignedIn(false)
                  setDriveBanner({ kind: "signin", message: "Sign in to Google Drive to save this list." })
                } else {
                  setDriveBanner({ kind: "signin", message: "Sign in to Google Drive to save this list." })
                }
              } else {
                setDriveBanner({ kind: "error", message: driveErrorMessage(error, "Could not save to Google Drive.") })
              }
              return
            }
            setStorageNote("Could not save the list.")
          }
        })
    }, 200)
    return () => window.clearTimeout(timer)
  }, [loaded, dailies, todos, tags, dailyLog])

  useEffect(() => {
    if (!loaded) return
    const counts = dailyDueCounts(dailies, today)
    const next = withTodayLogged(dailyLog, today, counts.due, counts.done)
    if (next === dailyLog) return
    dailyLogRef.current = next
    setDailyLog(next)
  }, [loaded, dailies, dailyLog])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    const root = document.documentElement
    const surfaceNames = ["--bar", "--raised", "--row", "--line", "--text", "--text-soft", "--muted", "--faint", "--warn", "--danger", "--warn-bg"]
    if (theme === "custom") {
      const paint = accentPaint(colors.accent, colors.background)
      const surface = surfacePaint(colors.background)
      root.style.setProperty("--custom-bg", colors.background)
      root.style.setProperty("--bar", surface.bar)
      root.style.setProperty("--raised", surface.raised)
      root.style.setProperty("--row", surface.row)
      root.style.setProperty("--line", surface.line)
      root.style.setProperty("--text", surface.text)
      root.style.setProperty("--text-soft", surface.textSoft)
      root.style.setProperty("--muted", surface.muted)
      root.style.setProperty("--faint", surface.faint)
      root.style.setProperty("--warn", surface.warn)
      root.style.setProperty("--danger", colors.late)
      root.style.setProperty("--ok", colors.today)
      root.style.setProperty("--warn-bg", surface.warnBg)
      root.style.setProperty("--accent", paint.accent)
      root.style.setProperty("--accent-bg", paint.bg)
      root.style.setProperty("--accent-ink", paint.ink)
      root.style.setProperty("--due-late", colors.late)
      root.style.setProperty("--due-today", colors.today)
      root.style.setProperty("--due-waiting", colors.waiting)
      root.style.setProperty("--due-soon", surface.warn)
      root.style.colorScheme = surface.scheme
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", surface.bar)
    } else {
      root.style.removeProperty("--custom-bg")
      for (const name of surfaceNames) root.style.removeProperty(name)
      root.style.removeProperty("--ok")
      root.style.removeProperty("--accent")
      root.style.removeProperty("--accent-bg")
      root.style.removeProperty("--accent-ink")
      root.style.removeProperty("--due-late")
      root.style.removeProperty("--due-today")
      root.style.removeProperty("--due-waiting")
      root.style.removeProperty("--due-soon")
      root.style.colorScheme = ""
      document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#f6f8fa" : "#24292F")
    }
    rememberTheme(theme)
  }, [theme, colors.background, colors.accent, colors.late, colors.today, colors.waiting])

  useEffect(() => {
    rememberColors(colors)
  }, [colors])

  useEffect(() => {
    try {
      localStorage.setItem(DAILY_FILTER_KEY, dailyFilter)
      localStorage.setItem(TODO_FILTER_KEY, todoFilter)
      localStorage.setItem(TAG_FILTER_KEY, JSON.stringify(selectedTags))
    } catch {
      /* Storage can be blocked in a private window. */
    }
  }, [dailyFilter, todoFilter, selectedTags])

  useEffect(() => {
    try {
      localStorage.setItem(PANE_KEY, pane)
    } catch {
      /* Storage can be blocked in a private window. */
    }
  }, [pane])

  useEffect(() => {
    if (!loaded) return
    let focusTimer = 0
    let midnightTimer = 0
    const softRefresh = () => {
      if (document.visibilityState !== "visible") return
      refreshCalendarDay()
      void refreshFromSourceRef.current(false, !driveTokenFresh())
    }
    const wakeRefresh = () => {
      if (document.visibilityState !== "visible") return
      refreshCalendarDay()
      void refreshFromSourceRef.current(false, true)
    }
    const onFocus = () => {
      window.clearTimeout(focusTimer)
      focusTimer = window.setTimeout(wakeRefresh, 50)
    }
    const armMidnight = () => {
      window.clearTimeout(midnightTimer)
      const now = new Date()
      const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime() + 250
      midnightTimer = window.setTimeout(() => {
        refreshCalendarDay()
        armMidnight()
      }, Math.max(1000, nextMidnight))
    }
    refreshCalendarDay()
    armMidnight()
    const timer = window.setInterval(softRefresh, REFRESH_EVERY_MS)
    document.addEventListener("visibilitychange", wakeRefresh)
    window.addEventListener("pageshow", wakeRefresh)
    window.addEventListener("focus", onFocus)
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(focusTimer)
      window.clearTimeout(midnightTimer)
      document.removeEventListener("visibilitychange", wakeRefresh)
      window.removeEventListener("pageshow", wakeRefresh)
      window.removeEventListener("focus", onFocus)
    }
  }, [loaded])

  function showDocument(doc: ListDocument) {
    const nextTags = catalogTags(doc)
    const nextTodos = doc.todos.filter((item) => todoStillKept(item, today))
    const legacy = takeLegacyDailyLog()
    const nextLog = Object.keys(legacy).length > 0 ? mergeDailyLogs(doc.dailyLog ?? {}, legacy) : (doc.dailyLog ?? {})
    dailiesRef.current = doc.dailies
    todosRef.current = nextTodos
    tagsRef.current = nextTags
    dailyLogRef.current = nextLog
    updatedAtRef.current = doc.updatedAt ?? ""
    setDailies(doc.dailies)
    setTodos(nextTodos)
    setTags(nextTags)
    setDailyLog(nextLog)
  }

  function driveDetail(): string {
    if (!driveConfigured()) return "Add a Google client ID to sign in. The list stays in the local file."
    if (connecting) return "Signing in…"
    if (source === "drive" && driveFileName) return driveFileName
    return "One my-list.json file in your Drive."
  }

  async function chooseLocal() {
    connectGen.current += 1
    connectingRef.current = false
    setConnecting(false)
    saveGen.current += 1
    sourceRef.current = "local"
    conflictRef.current = false
    pendingDriveDoc.current = null
    setSource("local")
    setDriveBanner(null)
    setOpenMenu(null)
    try {
      await saveSource("local")
      const copy = await loadLocalCopy()
      if (!copy) return
      lastSent.current = serializeList(copy.document)
      showDocument(copy.document)
      setFileName(copy.fileName)
      setNeedsPermission(copy.needsPermission)
    } catch {
      setStorageNote("Could not open the saved list.")
    }
  }

  async function connectDrive() {
    if (!driveConfigured()) {
      setStorageNote("Add a Google client ID to sign in.")
      return
    }
    const gen = ++connectGen.current
    connectingRef.current = true
    setConnecting(true)
    setStorageNote(null)
    setDriveConnectChoice(null)
    try {
      const token = currentDriveToken() ?? (await requestDriveToken("select_account"))
      if (connectGen.current !== gen) return
      setDriveSignedIn(true)
      if (sourceRef.current === "drive") {
        await finishDriveConnect(token, listDocument(), gen, false)
        return
      }
      const localDoc = listDocument()
      if (listHasData(localDoc)) {
        // Ask before uploading or wiping whatever is already in this browser.
        connectingRef.current = false
        setConnecting(false)
        setDriveConnectChoice({ token, gen })
        return
      }
      await finishDriveConnect(token, emptyListDocument(), gen, true)
    } catch (error) {
      if (connectGen.current === gen && !driveSignInCancelled(error)) setStorageNote(driveErrorMessage(error, "Could not open Google Drive."))
      if (connectGen.current === gen) {
        connectingRef.current = false
        setConnecting(false)
      }
    }
  }

  async function finishDriveConnect(token: string, doc: ListDocument, gen: number, firstDrive: boolean) {
    connectingRef.current = true
    setConnecting(true)
    setDriveConnectChoice(null)
    try {
      if (connectGen.current !== gen) return
      if (firstDrive) rememberEmptyList(!listHasData(doc))
      const sync = await openDriveList(
        token,
        doc,
        firstDrive ? null : driveFileRef.current,
        firstDrive ? null : driveBaseRef.current,
        todayRef.current,
      )
      if (connectGen.current !== gen) return
      sourceRef.current = "drive"
      setSource("drive")
      await saveSource("drive")
      if (connectGen.current !== gen) return
      applyDriveSync(sync, doc)
      if (firstDrive && sync.kind === "in-sync") showDocument(doc)
      setOpenMenu(null)
      setSettingsOpen(false)
    } catch (error) {
      if (connectGen.current === gen && !driveSignInCancelled(error)) setStorageNote(driveErrorMessage(error, "Could not open Google Drive."))
    } finally {
      if (connectGen.current === gen) {
        connectingRef.current = false
        setConnecting(false)
      }
    }
  }

  async function signOutOfDrive() {
    clearDriveToken()
    setDriveSignedIn(false)
    await chooseLocal()
  }

  async function keepBrowserList() {
    const link = driveFileRef.current
    if (!link) return
    try {
      const token = currentDriveToken() ?? (await requestDriveToken("select_account"))
      setDriveSignedIn(true)
      const doc = listDocument()
      const committed = await commitDriveList(token, link, doc, driveBaseRef.current)
      saveGen.current += 1
      driveBaseRef.current = committed.base
      lastSent.current = committed.base
      updatedAtRef.current = committed.document.updatedAt
      conflictRef.current = false
      pendingDriveDoc.current = null
      showDocument(committed.document)
      setDriveBanner(null)
      await saveDriveSynced(committed.document, link, committed.base)
    } catch (error) {
      if (!driveSignInCancelled(error)) setDriveBanner({ kind: "error", message: driveErrorMessage(error, "Could not save to Google Drive.") })
    }
  }

  async function useDriveFile() {
    const doc = pendingDriveDoc.current
    const link = driveFileRef.current
    if (!doc || !link) return
    const base = serializeList(doc)
    saveGen.current += 1
    driveBaseRef.current = base
    lastSent.current = base
    conflictRef.current = false
    pendingDriveDoc.current = null
    showDocument(doc)
    setDriveBanner(null)
    try {
      await saveDriveSynced(doc, link, base)
    } catch {
      setDriveBanner({ kind: "error", message: "Could not save to Google Drive." })
    }
  }

  function toggleMenu(menu: Exclude<OpenMenu, null>) {
    setOpenMenu((current) => (current === menu ? null : menu))
  }

  function dismissNote(id: number) {
    if (noteLeavingRef.current) return
    if (!motionOk()) {
      setActionNote((current) => (current?.id === id ? null : current))
      return
    }
    noteLeavingRef.current = true
    setNoteLeaving(true)
    noteExit.current = window.setTimeout(() => {
      noteLeavingRef.current = false
      setNoteLeaving(false)
      setActionNote((current) => (current?.id === id ? null : current))
    }, NOTE_EXIT_MS)
  }
  dismissNoteRef.current = dismissNote

  function showNote(pane: Pane, label: string, detail: string, undo: () => void) {
    window.clearTimeout(noteExit.current)
    noteLeavingRef.current = false
    setNoteLeaving(false)
    noteSeq.current += 1
    setActionNote({ id: noteSeq.current, pane, label, detail, undo })
  }

  function undoNote() {
    const current = actionNote
    if (!current) return
    dismissNote(current.id)
    current.undo()
  }

  function motionOk() {
    return !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  }

  function settleRows(list: HTMLUListElement | null, apply: () => void) {
    if (!list || !motionOk()) {
      apply()
      return
    }
    const before = new Map<string, number>()
    for (const child of list.children) {
      if (child instanceof HTMLElement && child.dataset.id) before.set(child.dataset.id, child.getBoundingClientRect().top)
    }
    apply()
    window.requestAnimationFrame(() => {
      for (const child of list.children) {
        if (!(child instanceof HTMLElement) || !child.dataset.id) continue
        const previous = before.get(child.dataset.id)
        if (previous == null) continue
        const shift = previous - child.getBoundingClientRect().top
        if (Math.abs(shift) < 1) continue
        child.style.transition = "none"
        child.style.transform = `translateY(${shift}px)`
        window.requestAnimationFrame(() => {
          child.style.transition = "transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)"
          child.style.transform = ""
        })
      }
    })
  }

  function rowElements(list: HTMLUListElement) {
    return [...list.children].filter((child): child is HTMLLIElement => child instanceof HTMLLIElement)
  }

  function placeClosing(list: HTMLUListElement) {
    let offset = 0
    for (const child of rowElements(list)) {
      const rowId = child.dataset.id
      if (rowId && closing.current.has(rowId)) {
        child.style.opacity = "0"
        child.style.transform = ""
        offset += child.getBoundingClientRect().height
        continue
      }
      child.style.opacity = ""
      child.style.transform = offset > 0 ? `translateY(-${offset}px)` : ""
    }
  }

  function dropClosingStyles(list: HTMLUListElement | null) {
    if (!list) return
    for (const child of rowElements(list)) {
      child.style.transition = "none"
      child.style.transform = ""
      child.style.opacity = ""
    }
    list.getBoundingClientRect()
    for (const child of rowElements(list)) child.style.transition = ""
  }

  function listsWith(id: string) {
    return [dailiesRowsRef.current, todosRowsRef.current].filter(
      (list): list is HTMLUListElement => list?.querySelector(`[data-id="${CSS.escape(id)}"]`) != null,
    )
  }

  function cancelExit(id: string) {
    const timer = pendingExit.current[id]
    if (timer == null) return false
    window.clearTimeout(timer)
    delete pendingExit.current[id]
    closing.current.delete(id)
    setLeaving((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
    for (const list of listsWith(id)) placeClosing(list)
    return true
  }

  function finishExit(id: string, list: HTMLUListElement | null, apply: () => void) {
    delete pendingExit.current[id]
    closing.current.delete(id)
    flushSync(() => {
      setLeaving((current) => {
        const next = { ...current }
        delete next[id]
        return next
      })
      apply()
    })
    if (closing.current.size === 0) dropClosingStyles(list)
    else if (list) placeClosing(list)
  }

  function playExit(id: string, list: HTMLUListElement | null, apply: () => void) {
    setLeaving((current) => ({ ...current, [id]: true }))
    pendingExit.current[id] = window.setTimeout(() => {
      if (pendingExit.current[id] == null) return
      closing.current.add(id)
      if (list) placeClosing(list)
      pendingExit.current[id] = window.setTimeout(() => finishExit(id, list, apply), CLOSE_MS)
    }, HOLD_MS)
  }

  function toggleDaily(id: string, silent = false) {
    const item = dailies.find((entry) => entry.id === id)
    if (!item) return
    const completing = !dailyDoneFor(item, today)
    const apply = () => {
      setDailies((items) =>
        items.map((entry) =>
          entry.id === id ? { ...entry, doneOn: dailyDoneFor(entry, today) ? null : today } : entry,
        ),
      )
    }
    const leaves = completing && dailyFilter !== "all"
    if (!silent && leaves && motionOk()) {
      playExit(id, dailiesRowsRef.current, apply)
      showNote("dailies", "Completed", item.title, () => {
        if (!cancelExit(id)) settleRows(dailiesRowsRef.current, () => toggleDaily(id, true))
      })
      return
    }
    if (!silent && !completing && dailyFilter !== "all" && motionOk()) settleRows(dailiesRowsRef.current, apply)
    else apply()
    if (!silent) showNote("dailies", completing ? "Completed" : "Marked open", item.title, () => toggleDaily(id, true))
  }

  function toggleTodo(id: string, silent = false) {
    const item = todos.find((entry) => entry.id === id)
    if (!item) return
    const completing = item.doneOn === null
    const apply = () => {
      setTodos((items) =>
        items.map((entry) => (entry.id === id ? { ...entry, doneOn: entry.doneOn ? null : today } : entry)),
      )
    }
    const filtered = todoFilter !== "all" || todoDueBand !== null
    const leaves = completing && filtered
    if (!silent && leaves && motionOk()) {
      playExit(id, todosRowsRef.current, apply)
      showNote("todos", "Completed", item.title, () => {
        if (!cancelExit(id)) settleRows(todosRowsRef.current, () => toggleTodo(id, true))
      })
      return
    }
    if (!silent && !completing && filtered && motionOk()) settleRows(todosRowsRef.current, apply)
    else apply()
    if (!silent) showNote("todos", completing ? "Completed" : "Marked open", item.title, () => toggleTodo(id, true))
  }

  function openNewDaily() {
    setOpenMenu(null)
    setEditor({
      mode: "daily",
      id: null,
      title: "",
      description: "",
      scheduleKind: "every-day",
      days: [],
      monthDay: 1,
      monthWeek: 1,
      monthWeekday: 4,
      steps: [],
      tags: [],
    })
  }

  function openNewTodo() {
    setOpenMenu(null)
    setEditor({ mode: "todo", id: null, title: "", description: "", start: null, due: today, steps: [], tags: [] })
  }

  function openDaily(item: Daily) {
    setOpenMenu(null)
    setEditor({
      mode: "daily",
      id: item.id,
      title: item.title,
      description: item.description,
      scheduleKind: item.schedule.kind,
      days: item.schedule.kind === "days" ? item.schedule.days : [],
      monthDay: item.schedule.kind === "month-day" ? item.schedule.day : 1,
      monthWeek: item.schedule.kind === "month-weekday" ? item.schedule.week : 1,
      monthWeekday: item.schedule.kind === "month-weekday" ? item.schedule.day : 4,
      steps: item.steps.map((step) => ({ ...step })),
      tags: itemTags(item),
    })
  }

  function openTodo(item: Todo) {
    setOpenMenu(null)
    setEditor({
      mode: "todo",
      id: item.id,
      title: item.title,
      description: item.description,
      start: item.start,
      due: item.due,
      steps: item.steps.map((step) => ({ ...step })),
      tags: itemTags(item),
    })
  }

  function rememberTags(names: string[]) {
    setTags((current) => {
      const next = [...current]
      for (const name of names.map(tagLabel)) {
        if (name && !next.includes(name)) next.push(name)
      }
      tagsRef.current = next
      return next
    })
  }

  function addCatalogTag(name: string) {
    const trimmed = name.trim()
    if (!trimmed) return
    rememberTags([trimmed])
  }

  function renameTag(from: string, to: string) {
    const name = tagLabel(to)
    const previous = tagLabel(from)
    if (!name || name === previous) return
    const swap = (list: string[]) => {
      const next: string[] = []
      for (const tag of list.map((item) => (tagLabel(item) === previous ? name : tagLabel(item)))) {
        if (!next.some((item) => item.toLocaleLowerCase() === tag.toLocaleLowerCase())) next.push(tag)
      }
      return next
    }
    setTags((current) => {
      const next = swap(current)
      tagsRef.current = next
      return next
    })
    setDailies((items) => items.map((item) => ({ ...item, tags: swap(itemTags(item)) })))
    setTodos((items) => items.map((item) => ({ ...item, tags: swap(itemTags(item)) })))
    setSelectedTags((current) => swap(current))
  }

  function deleteTag(name: string) {
    const label = tagLabel(name)
    setTags((current) => {
      const next = current.filter((tag) => tagLabel(tag) !== label)
      tagsRef.current = next
      return next
    })
    setDailies((items) => items.map((item) => ({ ...item, tags: itemTags(item).filter((tag) => tag !== label) })))
    setTodos((items) => items.map((item) => ({ ...item, tags: itemTags(item).filter((tag) => tag !== label) })))
    setSelectedTags((current) => current.filter((tag) => tagLabel(tag) !== label))
  }

  function saveDraft(draft: Draft) {
    if (draft.mode === "daily") {
      const previous = draft.id ? dailies.find((item) => item.id === draft.id) : undefined
      const schedule = scheduleFromDraft(draft)
      const id = draft.id ?? crypto.randomUUID()
      const next: Daily = {
        id,
        title: draft.title,
        description: draft.description,
        schedule,
        steps: draft.steps,
        doneOn: previous?.doneOn ?? null,
        tags: draft.tags,
      }
      setDailies((items) => (draft.id ? items.map((item) => (item.id === draft.id ? next : item)) : [next, ...items]))
      rememberTags(draft.tags)
      if (!draft.id) setDailyFilter(scheduledOn(schedule, today) ? "due" : "all")
      setPane("dailies")
      showNote("dailies", "Saved", next.title, () => {
        if (previous) setDailies((items) => items.map((item) => (item.id === id ? previous : item)))
        else setDailies((items) => items.filter((item) => item.id !== id))
      })
    } else {
      const previous = draft.id ? todos.find((item) => item.id === draft.id) : undefined
      const id = draft.id ?? crypto.randomUUID()
      const next: Todo = {
        id,
        title: draft.title,
        description: draft.description,
        start: draft.start,
        due: draft.due,
        steps: draft.steps,
        doneOn: previous?.doneOn ?? null,
        tags: draft.tags,
      }
      setTodos((items) => (draft.id ? items.map((item) => (item.id === draft.id ? next : item)) : [next, ...items]))
      rememberTags(draft.tags)
      setTodoFilter(next.doneOn ? "all" : next.start !== null && next.start > today ? "planned" : "due")
      setPane("todos")
      showNote("todos", "Saved", next.title, () => {
        if (previous) setTodos((items) => items.map((item) => (item.id === id ? previous : item)))
        else setTodos((items) => items.filter((item) => item.id !== id))
      })
    }
    editorPopup.finish()
  }

  function toggleDailyStep(itemId: string, stepId: string) {
    setDailies((items) => items.map((item) => (item.id === itemId ? { ...item, steps: flipStep(item.steps, stepId) } : item)))
  }

  function toggleTodoStep(itemId: string, stepId: string) {
    setTodos((items) => items.map((item) => (item.id === itemId ? { ...item, steps: flipStep(item.steps, stepId) } : item)))
  }

  function toggleSteps(id: string) {
    setOpenSteps((current) => ({ ...current, [id]: !current[id] }))
  }

  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    const columns = columnsRef.current
    if (!columns) return
    event.preventDefault()
    const originX = event.clientX
    const originWidth = columns.querySelector(".pane-dailies")?.getBoundingClientRect().width ?? dailiesWidth
    let next = originWidth
    setDragging(true)
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"
    const move = (ev: PointerEvent) => {
      const total = columns.getBoundingClientRect().width
      next = Math.round(Math.min(Math.max(originWidth + ev.clientX - originX, 260), total - 260))
      setDailiesWidth(next)
    }
    const stop = () => {
      setDragging(false)
      document.body.style.cursor = ""
      document.body.style.userSelect = ""
      rememberDailiesWidth(next)
      document.removeEventListener("pointermove", move)
      document.removeEventListener("pointerup", stop)
    }
    document.addEventListener("pointermove", move)
    document.addEventListener("pointerup", stop)
  }

  async function chooseFile() {
    setStorageNote(null)
    try {
      if (!filePickerAvailable()) {
        fileInputRef.current?.click()
        return
      }
      const opened = await openListFile()
      if (!opened) return
      showDocument(opened.document)
      setFileName(opened.handle.name)
      setNeedsPermission(false)
      setOpenMenu(null)
    } catch (error) {
      if (pickerWasCancelled(error)) return
      setStorageNote(error instanceof Error && error.message === "invalid" ? "That file is not a My List file." : "Could not open that file.")
    }
  }

  async function saveAsFile() {
    setStorageNote(null)
    const doc: ListDocument = { version: 1, dailies, todos, tags, dailyLog, updatedAt: updatedAtRef.current }
    try {
      if (!filePickerAvailable()) {
        downloadList(doc, fileName)
        return
      }
      const handle = await saveListFile(doc)
      if (!handle) return
      setFileName(handle.name)
      setNeedsPermission(false)
      setOpenMenu(null)
    } catch (error) {
      if (pickerWasCancelled(error)) return
      setStorageNote("Could not save that file.")
    }
  }

  async function allowFile() {
    setStorageNote(null)
    try {
      const opened = await allowStoredFile()
      if (!opened) return
      showDocument(opened.document)
      setFileName(opened.handle.name)
      setNeedsPermission(false)
    } catch (error) {
      setStorageNote(error instanceof Error && error.message === "invalid" ? "That file is not a My List file." : "Could not open that file.")
    }
  }

  async function disconnectFile() {
    setStorageNote(null)
    try {
      await forgetListFile()
      setFileName(null)
      setNeedsPermission(false)
    } catch {
      setStorageNote("Could not disconnect that file.")
    }
  }

  async function installApp() {
    if (!installEvent) return
    await installEvent.prompt()
    const choice = await installEvent.userChoice
    if (choice.outcome === "accepted") setInstallEvent(null)
    setOpenMenu(null)
  }

  async function onFileInput(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file) return
    const doc = parseListDocument(await file.text())
    if (!doc) {
      setStorageNote("That file is not a My List file.")
      return
    }
    showDocument(doc)
    setOpenMenu(null)
  }

  function deleteDraft() {
    if (!editor?.id) return
    setPendingDelete({ mode: editor.mode, id: editor.id, title: editor.title })
  }

  function confirmDelete() {
    if (!pendingDelete) return
    if (pendingDelete.mode === "daily") setDailies((items) => items.filter((item) => item.id !== pendingDelete.id))
    else setTodos((items) => items.filter((item) => item.id !== pendingDelete.id))
    deletePopup.finish()
    editorPopup.finish()
  }

  function beginPull(which: Pane, id: number, y: number, scrollTop: number) {
    if (refreshingRef.current || scrollTop > 2) return
    pullRef.current = { pane: which, id, y, pulling: false }
  }

  function dragPull(id: number, y: number, scrollTop: number, list: HTMLUListElement, pointerId?: number) {
    const pullState = pullRef.current
    if (!pullState || pullState.id !== id) return false
    if (scrollTop > 2 && !pullState.pulling) {
      pullRef.current = null
      setPull(0)
      setPullPane(null)
      return false
    }
    const distance = y - pullState.y
    if (distance < 8) return false
    if (!pullState.pulling) {
      pullState.pulling = true
      const active = document.activeElement
      if (active instanceof HTMLElement) active.blur()
      if (pointerId !== undefined) {
        try {
          list.setPointerCapture(pointerId)
        } catch {
          /* The pointer can already be gone. The gesture still finishes on pointerup. */
        }
      }
      setPullPane(pullState.pane)
    }
    setPull(Math.min(72, distance))
    return true
  }

  function finishPull(id: number, y: number) {
    const pullState = pullRef.current
    if (!pullState || pullState.id !== id) return
    pullRef.current = null
    const distance = y - pullState.y
    if (pullState.pulling) {
      suppressClickRef.current = true
      window.setTimeout(() => {
        suppressClickRef.current = false
      }, 400)
    }
    setPull(0)
    if (pullState.pulling && distance >= 48) {
      setPullPane(pullState.pane)
      void refreshFromSourceRef.current(true)
      return
    }
    setPullPane(null)
  }

  function startPull(which: Pane, event: ReactPointerEvent<HTMLUListElement>) {
    if (event.pointerType === "touch" || event.button !== 0) return
    beginPull(which, event.pointerId, event.clientY, event.currentTarget.scrollTop)
  }

  function movePull(event: ReactPointerEvent<HTMLUListElement>) {
    if (event.pointerType === "touch") return
    dragPull(event.pointerId, event.clientY, event.currentTarget.scrollTop, event.currentTarget, event.pointerId)
  }

  function endPull(event: ReactPointerEvent<HTMLUListElement>) {
    if (event.pointerType === "touch") return
    finishPull(event.pointerId, event.clientY)
  }

  const pullGesture = useRef({
    begin: beginPull,
    drag: dragPull,
    finish: finishPull,
  })
  pullGesture.current = { begin: beginPull, drag: dragPull, finish: finishPull }

  useEffect(() => {
    if (!loaded) return
    const cleanups: Array<() => void> = []
    const bind = (list: HTMLUListElement | null, which: Pane) => {
      if (!list) return
      const onStart = (event: TouchEvent) => {
        if (event.touches.length !== 1) return
        pullGesture.current.begin(which, event.touches[0].identifier, event.touches[0].clientY, list.scrollTop)
      }
      const onMove = (event: TouchEvent) => {
        const pullState = pullRef.current
        if (!pullState || pullState.pane !== which || event.touches.length !== 1) return
        const touch = event.touches[0]
        if (touch.identifier !== pullState.id) return
        if (pullGesture.current.drag(touch.identifier, touch.clientY, list.scrollTop, list)) event.preventDefault()
      }
      const onEnd = (event: TouchEvent) => {
        const pullState = pullRef.current
        if (!pullState || pullState.pane !== which) return
        const touch = event.changedTouches[0]
        if (!touch || touch.identifier !== pullState.id) return
        pullGesture.current.finish(touch.identifier, touch.clientY)
      }
      list.addEventListener("touchstart", onStart, { passive: true })
      list.addEventListener("touchmove", onMove, { passive: false })
      list.addEventListener("touchend", onEnd)
      list.addEventListener("touchcancel", onEnd)
      cleanups.push(() => {
        list.removeEventListener("touchstart", onStart)
        list.removeEventListener("touchmove", onMove)
        list.removeEventListener("touchend", onEnd)
        list.removeEventListener("touchcancel", onEnd)
      })
    }
    bind(dailiesRowsRef.current, "dailies")
    bind(todosRowsRef.current, "todos")
    return () => {
      for (const cleanup of cleanups) cleanup()
    }
  }, [loaded, pane])

  function ignorePullClick(event: ReactMouseEvent) {
    if (!suppressClickRef.current) return
    suppressClickRef.current = false
    event.preventDefault()
    event.stopPropagation()
  }

  function refreshBar(which: Pane) {
    const active = pullPane === which && (pull > 0 || refreshing)
    if (!active) return null
    const label = refreshing ? "Updating…" : pull >= 48 ? "Release to update" : "Pull to update"
    return (
      <div className={refreshing || pull >= 48 ? "refresh ready" : "refresh"} style={{ height: refreshing ? 36 : Math.max(pull, 1) }} aria-live="polite">
        <span>{label}</span>
      </div>
    )
  }

  const markerColors = theme === "custom" ? { waiting: colors.waiting, today: colors.today, late: colors.late } : undefined
  const shownDailies = visibleDailies(dailies, dailyFilter, today).filter((item) => matchesTags(item, selectedTags))
  const shownTodos = (
    todoDueBand ? todosInDueBand(todos, todoDueBand, today) : visibleTodos(todos, todoFilter, today)
  ).filter((item) => matchesTags(item, selectedTags))
  const dailiesBoard = dailyBoardStats(dailies, today, dailyLog)
  const todosRamp = todoDueRamp(todos, today)

  function selectTodoDueBand(band: TodoDueBand) {
    setTodoDueBand((current) => (current === band ? null : band))
  }
  const localDetail = needsPermission
    ? "This file needs permission to save."
    : fileName
      ? fileName
      : "Saved in this browser until you choose a file."

  return (
    <div className="app" data-pane={pane} aria-busy={refreshing || undefined}>
      <header className="toolbar">
        <Logo />
        <span className="name">My List</span>
        <span className="vdiv" />
        <span className="toolbar-date long">{toolbarDate}</span>
        <span className="toolbar-date short">{formatMonthDay(today)}</span>
        <div className="toolbar-actions">
          <div className="filter" data-menu-root="">
            <button
              type="button"
              className={[
                "menu-btn icon-btn",
                openMenu === "filters" ? "on" : "",
                dailyFilter !== "due" || todoFilter !== "due" || todoDueBand !== null || selectedTags.length > 0 ? "active" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              aria-label="Filters"
              aria-expanded={openMenu === "filters"}
              onClick={() => toggleMenu("filters")}
            >
              <FiltersIcon />
            </button>
            {openMenu === "filters" && (
              <div className="menu filters-menu" role="menu">
                <div className="menu-label">Dailies</div>
                {dailyFilters.map((filter) => (
                  <FilterOption
                    key={filter}
                    label={dailyFilterLabel[filter]}
                    selected={dailyFilter === filter}
                    onSelect={() => setDailyFilter(filter)}
                  />
                ))}
                <div className="menu-label">Todos</div>
                {todoFilters.map((filter) => (
                  <FilterOption
                    key={filter}
                    label={todoFilterLabel[filter]}
                    selected={todoDueBand === null && todoFilter === filter}
                    onSelect={() => {
                      setTodoDueBand(null)
                      setTodoFilter(filter)
                    }}
                  />
                ))}
                <div className="menu-note">Finished ones stay for a week. Ordered by due date.</div>
                <div className="menu-label">Tags</div>
                <div className="filter-tags">
                  <button type="button" className={selectedTags.length === 0 ? "tag-choice on" : "tag-choice"} onClick={() => setSelectedTags([])}>
                    All
                  </button>
                  {tags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      className={selectedTags.includes(tagLabel(tag)) ? "tag-choice on" : "tag-choice"}
                      aria-pressed={selectedTags.includes(tagLabel(tag))}
                      onClick={() =>
                        setSelectedTags((current) => {
                          const label = tagLabel(tag)
                          return current.includes(label) ? current.filter((item) => item !== label) : [...current, label]
                        })
                      }
                    >
                      {tagLabel(tag)}
                    </button>
                  ))}
                </div>
                {tags.length === 0 && <div className="menu-note">Add tags from a task or from Settings.</div>}
              </div>
            )}
          </div>
          <button
            type="button"
            className={["menu-btn icon-btn", refreshing ? "busy" : ""].filter(Boolean).join(" ")}
            aria-label="Refresh"
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={() => {
              setOpenMenu(null)
              refreshCalendarDay()
              void refreshFromSource(true)
            }}
          >
            <RefreshIcon />
          </button>
          <button
            type="button"
            className="menu-btn icon-btn"
            aria-label="Settings"
            onClick={() => {
              setOpenMenu(null)
              setSettingsOpen(true)
            }}
          >
            <SettingsIcon />
          </button>
          <input ref={fileInputRef} type="file" accept="application/json,.json" hidden onChange={(event) => void onFileInput(event)} />
        </div>
      </header>

      <div className="segment" role="tablist">
        <button
          type="button"
          className={pane === "dailies" ? "seg on" : "seg"}
          onClick={() => setPane("dailies")}
        >
          Dailies
          {dailiesBoard.open > 0 && <span className="seg-badge">{dailiesBoard.open}</span>}
        </button>
        <button
          type="button"
          className={pane === "todos" ? "seg on" : "seg"}
          onClick={() => setPane("todos")}
        >
          Todos
          {todosRamp.dueNow > 0 && <span className="seg-badge">{todosRamp.dueNow}</span>}
        </button>
      </div>

      <div className="columns" ref={columnsRef} style={{ "--dailies-width": `${dailiesWidth}px` } as CSSProperties}>
        <section className="pane pane-dailies">
          <div className="pane-head">
            <h1>Dailies</h1>
          </div>
          <DailyBoard stats={dailiesBoard} />
          {refreshBar("dailies")}
          <ul
            ref={dailiesRowsRef}
            className="rows"
            onPointerDown={(event) => startPull("dailies", event)}
            onPointerMove={movePull}
            onPointerUp={endPull}
            onPointerCancel={endPull}
            onClickCapture={ignorePullClick}
          >
            {shownDailies.map((item) => (
              <li key={item.id} data-id={item.id} className={leaving[item.id] ? "leaving" : undefined}>
                <button
                  type="button"
                  className={dailyDoneFor(item, today) || leaving[item.id] ? "check on" : "check"}
                  aria-pressed={dailyDoneFor(item, today) || leaving[item.id] === true}
                  aria-label={dailyDoneFor(item, today) ? `Mark ${item.title} not done` : `Mark ${item.title} done`}
                  onClick={() => toggleDaily(item.id)}
                >
                  {(dailyDoneFor(item, today) || leaving[item.id]) && <CheckMark />}
                </button>
                <div className="item-body">
                  <button type="button" className="item" onClick={() => openDaily(item)}>
                    <ItemTitle title={item.title} tags={item.tags} />
                    {item.description && <span className="desc">{item.description}</span>}
                    <span className="tag">{scheduleLabel(item.schedule)}</span>
                  </button>
                  <StepsBlock
                    steps={item.steps}
                    open={openSteps[item.id] === true}
                    onToggleOpen={() => toggleSteps(item.id)}
                    onToggleStep={(stepId) => toggleDailyStep(item.id, stepId)}
                  />
                </div>
              </li>
            ))}
          </ul>
          {actionNote?.pane === "dailies" && (
            <div key={actionNote.id} className={noteLeaving ? "action-note leaving" : "action-note"} role="status">
              <span className="action-note-copy">
                <strong>{actionNote.label}</strong>
                <span>{actionNote.detail}</span>
              </span>
              <button type="button" onClick={undoNote}>Undo</button>
              <span className="action-note-meter" style={{ animationDuration: `${NOTE_MS}ms` }} aria-hidden="true" />
            </div>
          )}
          <button type="button" className="fab" aria-label="Add a daily" onClick={openNewDaily}>
            <PlusIcon />
          </button>
        </section>

        <div
          className={dragging ? "splitter dragging" : "splitter"}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the lists"
          aria-valuenow={dailiesWidth}
          tabIndex={0}
          onPointerDown={startResize}
        />

        <section className="pane pane-todos">
          <div className="pane-head">
            <h1>Todos</h1>
          </div>
          <TodoBoard ramp={todosRamp} selected={todoDueBand} onSelect={selectTodoDueBand} />
          {refreshBar("todos")}
          <ul
            ref={todosRowsRef}
            className="rows"
            onPointerDown={(event) => startPull("todos", event)}
            onPointerMove={movePull}
            onPointerUp={endPull}
            onPointerCancel={endPull}
            onClickCapture={ignorePullClick}
          >
            {shownTodos.map((item) => {
              const marker = dueMarker(item.due, today, item.doneOn !== null, markerColors)
              return (
              <li key={item.id} data-id={item.id} className={leaving[item.id] ? "leaving" : undefined}>
                <span className="marker" style={{ background: marker.color }} title={marker.label} />
                <button
                  type="button"
                  className={item.doneOn || leaving[item.id] ? "check on" : "check"}
                  aria-pressed={item.doneOn !== null || leaving[item.id] === true}
                  aria-label={item.doneOn ? `Mark ${item.title} not done` : `Mark ${item.title} done`}
                  onClick={() => toggleTodo(item.id)}
                >
                  {(item.doneOn || leaving[item.id]) && <CheckMark />}
                </button>
                <div className="item-body">
                  <button type="button" className="item" onClick={() => openTodo(item)}>
                    <ItemTitle title={item.title} tags={item.tags} />
                    {item.description && <span className="desc">{item.description}</span>}
                    <span className="dates">
                      {item.start && <span className="from">From {formatMonthDay(item.start)}</span>}
                      <span className="due" style={item.doneOn === null && (theme === "custom" || item.due <= today) ? { color: marker.color } : undefined}>
                        Due {formatMonthDay(item.due)}
                      </span>
                    </span>
                  </button>
                  <StepsBlock
                    steps={item.steps}
                    open={openSteps[item.id] === true}
                    onToggleOpen={() => toggleSteps(item.id)}
                    onToggleStep={(stepId) => toggleTodoStep(item.id, stepId)}
                  />
                </div>
              </li>
              )
            })}
          </ul>
          {actionNote?.pane === "todos" && (
            <div key={actionNote.id} className={noteLeaving ? "action-note leaving" : "action-note"} role="status">
              <span className="action-note-copy">
                <strong>{actionNote.label}</strong>
                <span>{actionNote.detail}</span>
              </span>
              <button type="button" onClick={undoNote}>Undo</button>
              <span className="action-note-meter" style={{ animationDuration: `${NOTE_MS}ms` }} aria-hidden="true" />
            </div>
          )}
          <button type="button" className="fab" aria-label="Add a todo" onClick={openNewTodo}>
            <PlusIcon />
          </button>
        </section>
      </div>
      {driveBanner && source === "drive" && (
        <div className="message-bar" role="status">
          <AlertIcon />
          <span className="message-text">{driveBanner.message}</span>
          {driveBanner.kind === "conflict" && (
            <>
              <button type="button" onClick={() => void keepBrowserList()}>
                Keep this list
              </button>
              <button type="button" onClick={() => void useDriveFile()}>
                Use the Drive file
              </button>
            </>
          )}
          {driveBanner.kind === "signin" && (
            <button type="button" onClick={() => void connectDrive()}>
              Sign in
            </button>
          )}
          {driveBanner.kind === "error" && driveConfigured() && (
            <button type="button" onClick={() => void connectDrive()}>
              Try again
            </button>
          )}
          {driveBanner.kind !== "conflict" && (
            <button type="button" className="dismiss" aria-label="Dismiss" onClick={() => setDriveBanner(null)}>
              <CloseIcon />
            </button>
          )}
        </div>
      )}
      {settingsOpen && (
        <Settings
          source={source}
          localDetail={localDetail}
          driveDetail={driveDetail()}
          connecting={connecting}
          fileName={fileName}
          driveNote={storageNote ?? ""}
          needsPermission={needsPermission}
          installLabel={!installed && installEvent ? "Add to Home Screen" : null}
          installHint={!installed && !installEvent ? homeScreenHint() : null}
          theme={theme}
          colors={colors}
          tags={tags}
          onTheme={setTheme}
          onColors={setColors}
          onAddTag={addCatalogTag}
          onRenameTag={renameTag}
          onDeleteTag={deleteTag}
          onChooseLocal={() => void chooseLocal()}
          onChooseFile={() => void chooseFile()}
          onNewFile={() => void saveAsFile()}
          onDisconnectFile={() => void disconnectFile()}
          onAllowFile={() => void allowFile()}
          onConnectDrive={() => void connectDrive()}
          onSignOut={() => void signOutOfDrive()}
          onInstall={() => void installApp()}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {driveConnectChoice && (
        <DriveConnectChoice
          onCancel={() => {
            connectGen.current += 1
            setDriveConnectChoice(null)
            connectingRef.current = false
            setConnecting(false)
          }}
          onFresh={() => void finishDriveConnect(driveConnectChoice.token, emptyListDocument(), driveConnectChoice.gen, true)}
          onUseLocal={() => void finishDriveConnect(driveConnectChoice.token, listDocument(), driveConnectChoice.gen, true)}
        />
      )}
      {editor && (
        <Editor
          key={`${editor.mode}-${editor.id ?? "new"}`}
          initial={editor}
          catalog={tags}
          leaving={editorPopup.leaving}
          onSave={saveDraft}
          onDelete={deleteDraft}
          onClose={editorPopup.finish}
        />
      )}
      {pendingDelete && (
        <div className={deletePopup.leaving ? "picker leaving" : "picker"} onMouseDown={deletePopup.finish}>
          <div
            className={deletePopup.leaving ? "picker-card leaving" : "picker-card"}
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h2 id="delete-title">Delete this task?</h2>
            <p className="delete-detail">{pendingDelete.title}</p>
            <div className="picker-actions">
              <span />
              <div className="picker-actions-right">
                <button type="button" className="menu-btn" onClick={deletePopup.finish} autoFocus>
                  Cancel
                </button>
                <button type="button" className="text-danger" onClick={confirmDelete}>
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {refreshing && (
        <div
          className="refresh-lock"
          aria-hidden="true"
          onPointerDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
        />
      )}
    </div>
  )
}

function DriveConnectChoice({
  onCancel,
  onFresh,
  onUseLocal,
}: {
  onCancel: () => void
  onFresh: () => void
  onUseLocal: () => void
}) {
  const popup = usePopupExit(onCancel)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.stopImmediatePropagation()
      popup.finish()
    }
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
  }, [popup.finish])

  return (
    <div className={popup.leaving ? "picker leaving" : "picker"} onMouseDown={popup.finish}>
      <div
        className={popup.leaving ? "picker-card leaving" : "picker-card"}
        role="dialog"
        aria-modal="true"
        aria-labelledby="drive-connect-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id="drive-connect-title">Connect Google Drive</h2>
        <p className="delete-detail">
          This browser already has data. Start a clean Drive file, or upload what’s here.
        </p>
        <div className="drive-connect-actions">
          <button type="button" className="menu-btn" onClick={popup.finish}>
            Cancel
          </button>
          <button type="button" className="menu-btn" onClick={onFresh}>
            Start fresh
          </button>
          <button type="button" className="save-btn" onClick={onUseLocal} autoFocus>
            Use this browser
          </button>
        </div>
      </div>
    </div>
  )
}

function ItemTitle({ title, tags }: { title: string; tags?: string[] }) {
  const labels = itemTags({ tags })
  return (
    <span className="title">
      {labels.map((tag) => (
        <span className="title-tag" key={tag}>{tag}</span>
      ))}
      {title}
    </span>
  )
}

function homeScreenHint(): string {
  if (/iphone|ipad|ipod/i.test(window.navigator.userAgent)) {
    return "On iPhone, use Share, then Add to Home Screen. The last list still opens offline."
  }
  return "Use the browser menu, then Add to Home Screen. The last list still opens offline."
}

function driveErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback
  if (error.message === "invalid") return "That Drive file is not a My List file."
  if (error.message === "forbidden") return "Google Drive refused the request. Enable the Drive API for this client."
  if (error.message === "missing-client") return "Add a Google client ID to sign in."
  if (error.message === "auth") return "Sign in to Google Drive to save this list."
  return fallback
}

function flipStep(steps: Step[], stepId: string): Step[] {
  return steps.map((step) => (step.id === stepId ? { ...step, done: !step.done } : step))
}

function StepsBlock({
  steps,
  open,
  onToggleOpen,
  onToggleStep,
}: {
  steps: Step[]
  open: boolean
  onToggleOpen: () => void
  onToggleStep: (stepId: string) => void
}) {
  if (steps.length === 0) return null
  const done = steps.filter((step) => step.done).length
  const label = done === 0 ? `${steps.length} ${steps.length === 1 ? "step" : "steps"}` : `${done}/${steps.length} steps`
  return (
    <>
      <button type="button" className="steps-toggle" aria-expanded={open} onClick={onToggleOpen}>
        <i className={open ? "caret" : "caret shut"} />
        {label}
      </button>
      {open && (
        <ul className="steps">
          {steps.map((step) => (
            <li key={step.id}>
              <button type="button" className="step" aria-pressed={step.done} onClick={() => onToggleStep(step.id)}>
                <span className={step.done ? "check on" : "check"} aria-hidden="true">
                  {step.done && <CheckMark />}
                </span>
                <span className={step.done ? "step-title done" : "step-title"}>{step.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

function AlertIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.8 L14.4 13.2 H1.6 Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M8 6.1 V9.1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="8" cy="11.2" r="0.7" fill="currentColor" />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.4 4.4 L11.6 11.6 M11.6 4.4 L4.4 11.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

function FiltersIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M3.5 6h17M6.5 12h11M9.5 18h5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.75"
        strokeLinecap="round"
      />
    </svg>
  )
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M21 3v5h-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8 16H3v5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function SettingsIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.48.48 0 0 0-.48.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87a.48.48 0 0 0 .12.61l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.3.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.48-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.48.48 0 0 0-.12-.61l-2.03-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"
      />
    </svg>
  )
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 16 16" width="22" height="22" aria-hidden="true">
      <path d="M8 3.25v9.5M3.25 8h9.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  )
}

function CheckMark() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.2 8.2 L6.4 11.2 L12.8 4.6"
        fill="none"
        stroke="#fff"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function FilterOption({
  label,
  selected,
  onSelect,
}: {
  label: string
  selected: boolean
  onSelect: () => void
}) {
  return (
    <button type="button" className={selected ? "option check-row on" : "option check-row"} role="menuitemradio" aria-checked={selected} onClick={onSelect}>
      <span className="tick">{selected ? "✓" : ""}</span>
      <span className="opt-title">{label}</span>
    </button>
  )
}
