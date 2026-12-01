import type { CSSProperties } from "react"
import type { DailyBoardStats, TodoRamp, WeekDayBar } from "./boards"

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

export function TodoBoard({ ramp }: { ramp: TodoRamp }) {
  return (
    <div className="board todo-board" aria-label="Todos due overview">
      <div className="board-ramp">
        <RampCell count={ramp.overdue} label="Overdue" tone="late" />
        <RampCell count={ramp.today} label="Today" tone="today" />
        <RampCell count={ramp.soon} label="Soon" tone="soon" />
        <RampCell count={ramp.later} label="Later" tone="later" />
      </div>
    </div>
  )
}

function DayBar({ day }: { day: WeekDayBar }) {
  return (
    <div className="board-day">
      <i className={day.fill === "none" ? undefined : day.fill} />
      <span>{day.label}</span>
    </div>
  )
}

function RampCell({ count, label, tone }: { count: number; label: string; tone: "late" | "today" | "soon" | "later" }) {
  return (
    <div className={`board-ramp-cell ${tone}`}>
      <b>{count}</b>
      <span>{label}</span>
    </div>
  )
}
