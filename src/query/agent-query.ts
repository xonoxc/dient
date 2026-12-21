/**
 * Cross-process handoff for `dient query`: the CLI serializes the statement and
 * its result into the config activity log, and an already-running TUI replays
 * the result into its grid without the caller needing to drive the terminal.
 */

export interface AgentQueryResultColumn {
  readonly name: string
  readonly type?: string
}

export interface AgentQueryResult {
  readonly columns: ReadonlyArray<AgentQueryResultColumn>
  readonly rows: ReadonlyArray<Record<string, unknown>>
  readonly rowCount: number
  readonly durationMs: number
  readonly historyRecorded: boolean
}

export interface AgentQueryDetail {
  readonly sql: string
  readonly readOnly: boolean
  readonly result: AgentQueryResult | null
}

export const AGENT_QUERY_KIND = "sql"
export const AGENT_QUERY_ACTION = "query"

export const encodeAgentQueryDetail = (detail: AgentQueryDetail): string => JSON.stringify(detail)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Parse the activity detail defensively: older CLI versions emitted null. */
export const decodeAgentQueryDetail = (detail: string | null | undefined): AgentQueryDetail | null => {
  if (!detail) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(detail)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  if (typeof parsed.sql !== "string" || typeof parsed.readOnly !== "boolean") return null

  let result: AgentQueryResult | null = null
  const raw = parsed.result
  if (isRecord(raw) && Array.isArray(raw.columns) && Array.isArray(raw.rows)) {
    const columns = raw.columns.filter(
      (column): column is AgentQueryResultColumn =>
        isRecord(column) &&
        typeof column.name === "string" &&
        (column.type === undefined || typeof column.type === "string")
    )
    const rows = raw.rows.filter(isRecord)
    result = {
      columns,
      rows,
      rowCount: typeof raw.rowCount === "number" ? raw.rowCount : rows.length,
      durationMs: typeof raw.durationMs === "number" ? raw.durationMs : 0,
      historyRecorded: raw.historyRecorded === true,
    }
  }
  return { sql: parsed.sql, readOnly: parsed.readOnly, result }
}
