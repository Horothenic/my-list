import type { CSSProperties } from "react"
import type { DailyBoardStats, TodoDueBand, TodoRamp, WeekDayBar } from "./boards"

export function DailyBoard({ stats }: { stats: DailyBoardStats }) {
  const ratio = stats.due === 0 ? 0 : stats.done / stats.due
  const label =
    stats.streak === 1 ? "1 day streak" : stats.streak > 1 ? `${stats.streak} day streak` : "No streak yet"
  return (
    <div className="board daily-board" aria-label="Dailies progress">
      <div className="board-ring" style={{ "--p": `${Math.round(ratio * 100)}%` } as CSSProperties} aria-hidden="true">
        <span>
          {stats.done}/{stats.due}
        </span>
      </div>
      <div className="board-copy">
        <strong>{label}</strong>
        <span>
          {stats.done} of {stats.due} due done
        </span>
      </div>
      <div className="board-days" aria-label="This week">
        {stats.week.map((day) => (
          <DayBar key={day.iso} day={day} />
        ))}
      </div>
    </div>
  )
}

export function TodoBoard({
  ramp,
  selected,
  onSelect,
}: {
  ramp: TodoRamp
  selected: TodoDueBand | null
  onSelect: (band: TodoDueBand) => void
}) {
  return (
    <div className="board todo-board" aria-label="Todos due overview">
      <div className="board-ramp" role="toolbar" aria-label="Filter by due">
        <RampCell count={ramp.overdue} label="Overdue" tone="late" band="overdue" selected={selected === "overdue"} onSelect={onSelect} />
        <RampCell count={ramp.today} label="Today" tone="today" band="today" selected={selected === "today"} onSelect={onSelect} />
        <RampCell count={ramp.soon} label="Soon" tone="soon" band="soon" selected={selected === "soon"} onSelect={onSelect} />
        <RampCell count={ramp.later} label="Later" tone="later" band="later" selected={selected === "later"} onSelect={onSelect} />
      </div>
    </div>
  )
}

function DayBar({ day }: { day: WeekDayBar }) {
  return (
    <div className={day.isToday ? "board-day today" : "board-day"}>
      <i className={day.fill === "none" ? undefined : day.fill} />
      <span>{day.label}</span>
    </div>
  )
}

function RampCell({
  count,
  label,
  tone,
  band,
  selected,
  onSelect,
}: {
  count: number
  label: string
  tone: "late" | "today" | "soon" | "later"
  band: TodoDueBand
  selected: boolean
  onSelect: (band: TodoDueBand) => void
}) {
  return (
    <button
      type="button"
      className={["board-ramp-cell", tone, selected ? "on" : ""].filter(Boolean).join(" ")}
      aria-pressed={selected}
      aria-label={selected ? `Clear ${label} filter` : `Show ${label}`}
      onClick={() => onSelect(band)}
    >
      <b>{count}</b>
      <span>{label}</span>
    </button>
  )
}
