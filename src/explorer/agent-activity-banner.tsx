/**
 * Floating "dynamic island" for agent CLI query activity. It is absolutely
 * positioned at the top center of the explorer and is only one row tall, so it
 * appears as a compact pill over the pane border while the agent works without
 * shifting the grid or obscuring its rows.
 */
import { useEffect, useState } from "react"
import { useTerminalDimensions } from "@opentui/react"
import { useTheme } from "@/theme-context"
import { previewAgentQuerySql } from "@/query/agent-query"
import type { AgentActivity } from "@/explorer/use-explorer"

/** A smooth braille spinner that stays one cell wide in every terminal font. */
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const
/** Border (2 cells) plus horizontal padding (2 cells each side) inside the pill. */
const PILL_PADDING = 6
/** Keep the island compact instead of stretching into a full-width bar. */
const MAX_PILL_WIDTH = 68
/** Leave breathing room on both sides of the centered pill. */
const SCREEN_MARGIN = 8

/** Fit the detail after the colored status prefix, cutting from the right. */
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
    const timer = setInterval(() => setFrame(current => (current + 1) % FRAMES.length), 100)
    return () => clearInterval(timer)
  }, [running])

  const tone = activity.phase === "failed" ? c.error : activity.phase === "done" ? c.success : c.accent
  const icon = running ? FRAMES[frame]! : "●"
  const label =
    activity.phase === "running"
      ? "Agent querying"
      : activity.phase === "done"
        ? "Agent query"
        : "Agent query failed"

  const sql = previewAgentQuerySql(activity.sql, 56)
  const detail =
    activity.phase === "running"
      ? sql
      : activity.phase === "done"
        ? `${activity.rowCount !== undefined ? `${activity.rowCount} ${activity.rowCount === 1 ? "row" : "rows"}` : "statement complete"} · ${sql}`
        : `${sql} · ${activity.error ?? "query failed"}`

  const prefix = `${icon} ${label}`
  const separator = detail ? " · " : ""
  const maxPillWidth = Math.max(prefix.length + PILL_PADDING, Math.min(MAX_PILL_WIDTH, width - SCREEN_MARGIN))
  const maxContent = maxPillWidth - PILL_PADDING
  const shownDetail = fit(detail, maxContent - prefix.length - separator.length)
  const contentWidth = prefix.length + (shownDetail ? separator.length + shownDetail.length : 0)
  const panelWidth = contentWidth + PILL_PADDING

  return (
    <box
      position="absolute"
      top={-1}
      left={0}
      right={0}
      height={3}
      flexDirection="column"
      alignItems="center"
    >
      <box
        height={3}
        width={panelWidth}
        border
        borderStyle="rounded"
        borderColor={tone}
        backgroundColor={c.bgElevated}
        paddingX={2}
        flexDirection="row"
        alignItems="center"
        overflow="hidden"
      >
        <text fg={tone}>{prefix}</text>
        {shownDetail ? <text fg={c.textMuted}>{`${separator}${shownDetail}`}</text> : null}
      </box>
    </box>
  )
}
