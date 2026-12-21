/**
 * Inline transient notice. Auto-dismiss timeouts are owned by `ToastProvider`;
 * the newest notice shares one row with the app chrome instead of floating
 * over and obscuring the workspace.
 */
import { useTerminalDimensions } from "@opentui/react"
import { useTheme } from "@/theme-context"
import { useToasts, type ToastKind } from "@/app-context"

const TOAST_COLOR: Record<ToastKind, "error" | "warning" | "success" | "info"> = {
  error: "error",
  warning: "warning",
  success: "success",
  info: "info",
} as const

/** Fit the notice into the terminal row ourselves: the prefix carries the
    agent/action and result count, so clipping must start from the right. The
    app page padding (2), this row's padding (2) and the bullet (`● `, 2) take
    six cells. */
const fitToast = (text: string, room: number): string => {
  if (room <= 0) return ""
  if (text.length <= room) return text
  return room === 1 ? text.slice(0, 1) : `${text.slice(0, room - 1)}…`
}

export function ToastView() {
  const theme = useTheme()
  const { width } = useTerminalDimensions()
  const { toasts } = useToasts()
  const toast = toasts[toasts.length - 1]
  if (!toast) return null

  return (
    <box height={1} flexDirection="row" alignItems="center" paddingX={1} overflow="hidden">
      <text fg={theme.colors[TOAST_COLOR[toast.kind]]}>● </text>
      <text fg={theme.colors.text}>{fitToast(toast.text, width - 6)}</text>
    </box>
  )
}
