/**
 * Floating "dynamic island" for agent CLI query activity. It is a compact,
 * outlined capsule centered at the top of the explorer. Only the status (and
 * result count) live here; the full statement stays in the bottom toast and
 * the query grid, so the island never stretches into a wide bar.
 */
import { useEffect, useState } from "react"
import { useTerminalDimensions } from "@opentui/react"
import { useTheme } from "@/theme-context"
import type { AgentActivity } from "@/explorer/use-explorer"

/** A smooth braille spinner that stays one cell wide in every terminal font. */
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const
/** Border (2 cells) plus horizontal padding (2 cells each side) inside the pill. */
const PILL_CHROME = 6

/** Fit the label into the terminal when it is impossibly narrow. */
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
  const baseLabel =
    activity.phase === "running"
      ? "Agent working"
      : activity.phase === "done"
        ? "Agent done"
        : "Agent failed"
  const label = activity.action ? `${baseLabel} · ${activity.action}` : baseLabel

  const detail =
    activity.phase === "done"
      ? activity.rowCount !== undefined
        ? `${activity.rowCount} ${activity.rowCount === 1 ? "row" : "rows"}`
        : "complete"
      : ""
  const prefix = `${icon} ${label}`
  const separator = detail ? " · " : ""
  const room = Math.max(0, width - 2 - PILL_CHROME - (separator.length + detail.length))
  const shownPrefix = fit(prefix, room)
  const shownDetail = detail
    ? fit(detail, Math.max(0, width - 2 - PILL_CHROME - shownPrefix.length - separator.length))
    : ""
  const contentWidth = shownPrefix.length + (shownDetail ? separator.length + shownDetail.length : 0)
  const panelWidth = contentWidth + PILL_CHROME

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
        backgroundColor={c.bg}
        paddingX={2}
        flexDirection="row"
        alignItems="center"
        overflow="hidden"
      >
        <text fg={tone}>{shownPrefix}</text>
        {shownDetail ? <text fg={c.textMuted}>{`${separator}${shownDetail}`}</text> : null}
      </box>
    </box>
  )
}
