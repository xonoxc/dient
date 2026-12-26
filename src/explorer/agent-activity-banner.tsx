/**
 * Quiet one-row status chip for agent CLI/app-control activity, pinned to the
 * top of the explorer. No border and a subtle surface keep it reading as UI
 * chrome rather than a notification; the full statement stays in the toast
 * and the query grid.
 */
import { useEffect, useState } from "react"
import { useTerminalDimensions } from "@opentui/react"
import { useTheme } from "@/theme-context"
import type { AgentActivity } from "@/explorer/use-explorer"

/** A smooth braille spinner that stays one cell wide in every terminal font. */
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const
/** Horizontal padding inside the one-row chip. */
const CHIP_PADDING_X = 1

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
  /* Drop the "explorer." prefix from app-control action names so the chip
     stays narrow and reads as a status rather than a path. */
  const action = activity.action?.replace(/^explorer\./, "")
  const label = activity.action ? `${baseLabel} · ${action}` : baseLabel

  const detail =
    activity.phase === "done"
      ? activity.rowCount !== undefined
        ? `${activity.rowCount} ${activity.rowCount === 1 ? "row" : "rows"}`
        : "complete"
      : ""
  const separator = detail ? " · " : ""
  const room = Math.max(0, width - 2 - CHIP_PADDING_X * 2 - (separator.length + detail.length))
  const shownLabel = fit(label, Math.max(0, room - 2))
  const shownDetail = detail
    ? fit(detail, Math.max(0, width - 2 - CHIP_PADDING_X * 2 - 2 - shownLabel.length - separator.length))
    : ""
  const contentWidth = 2 + shownLabel.length + (shownDetail ? separator.length + shownDetail.length : 0)
  const chipWidth = contentWidth + CHIP_PADDING_X * 2

  return (
    <box
      position="absolute"
      top={-1}
      left={0}
      right={0}
      height={1}
      flexDirection="column"
      alignItems="center"
    >
      <box
        height={1}
        width={chipWidth}
        paddingX={CHIP_PADDING_X}
        backgroundColor={c.bgSurface}
        flexDirection="row"
        alignItems="center"
        overflow="hidden"
      >
        <text fg={tone}>{icon}</text>
        <text fg={c.textMuted}>{` ${shownLabel}`}</text>
        {shownDetail ? <text fg={c.textMuted}>{`${separator}${shownDetail}`}</text> : null}
      </box>
    </box>
  )
}
