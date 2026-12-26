/**
 * Cross-process handoff for app-control commands: the TUI records an activity
 * entry while it executes a `dient app do` action so a live explorer can show
 * the agent island while the agent is operating the app (and briefly after it
 * finishes).
 */

export const AGENT_ACTION_KIND = "app_action"
export const AGENT_ACTION_STARTED = "app_action.started"
export const AGENT_ACTION_DONE = "app_action.done"
export const AGENT_ACTION_FAILED = "app_action.failed"

export interface AgentActionDetail {
  readonly action: string
  readonly error?: string
}

export const encodeAgentActionDetail = (detail: AgentActionDetail): string => JSON.stringify(detail)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Parse defensively: older or corrupt entries must not crash the indicator. */
export const decodeAgentActionDetail = (
  detail: string | null | undefined
): AgentActionDetail | null => {
  if (!detail) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(detail)
  } catch {
    return null
  }
  if (!isRecord(parsed) || typeof parsed.action !== "string") return null
  return typeof parsed.error === "string"
    ? { action: parsed.action, error: parsed.error }
    : { action: parsed.action }
}

/** One-line action name for the indicator, capped for narrow terminals. */
export const previewAgentAction = (action: string, max = 64): string => {
  const oneLine = action.replace(/\s+/g, " ").trim()
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`
}