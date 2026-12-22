/**
 * Persistent workspace banner for agent CLI query activity. It sits above the
 * explorer panes (not in the transient bottom toast row) so an end user
 * watching the TUI unmistakably sees the agent working before the grid changes,
 * and still sees a short-lived completion/failure summary afterwards.
 */
import { useEffect, useState } from "react"
import { useTerminalDimensions } from "@opentui/react"
import { useTheme } from "@/theme-context"
import { previewAgentQuerySql } from "@/query/agent-query"
import type { AgentActivity } from "@/explorer/use-explorer"

const FRAMES = ["◐", "◓", "◑", "◒"] as const

/** Fit the detail after the colored icon/label prefix, cutting from the right
    so the status ("running query", row count) always stays readable. */
const fit = (text: string, room: number): string => {
  if (room <= 0) return ""
  if (text.length <= room) return text
  return room === 1 ? text.slice(0, 1) : `${text.slice(0, room - 1)}…`
}

export function AgentActivityBanner({ activity }: { activity: AgentActivity }) {
  const theme = useTheme()
  const c = theme.colors
  const { width } = useTerminalDimensions()
  const [frame, setFrame] = useState(0)
  const running = activity.phase === "running"

  useEffect(() => {
    if (!running) return undefined
    const timer = setInterval(() => setFrame(current => (current + 1) % FRAMES.length), 110)
    return () => clearInterval(timer)
  }, [running])

  const tone = activity.phase === "failed" ? c.error : activity.phase === "done" ? c.success : c.warning
  const icon = running ? FRAMES[frame]! : activity.phase === "done" ? "✓" : "✗"
  const label =
    activity.phase === "running"
      ? "AGENT WORKING"
      : activity.phase === "done"
        ? "AGENT QUERY DONE"
        : "AGENT QUERY FAILED"

  const sql = previewAgentQuerySql(activity.sql, 240)
  const rowText =
    activity.rowCount !== undefined
      ? `${activity.rowCount} ${activity.rowCount === 1 ? "row" : "rows"}`
      : activity.phase === "done"
        ? "statement complete"
        : ""
  const detail =
    activity.phase === "running"
      ? `running query · ${sql}`
      : activity.phase === "done"
        ? `${rowText} · ${sql}`
        : `failed · ${sql}: ${activity.error ?? "query failed"}`

  const prefix = `${icon} ${label}  `
  /* Page padding (2) plus this row's padding (2) are outside the text cells. */
  const room = Math.max(0, width - 4 - prefix.length)

  return (
    <box
      height={1}
      width="100%"
      flexDirection="row"
      alignItems="center"
      paddingX={1}
      backgroundColor={c.bgElevated}
      overflow="hidden"
    >
      <text fg={tone}>{prefix}</text>
      <text fg={c.text}>{fit(detail, room)}</text>
    </box>
  )
}
