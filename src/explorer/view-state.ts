/**
 * Per-table view state: the sort, the filter, and the active column.
 *
 * The session setting `session.last` remembers *which* table was open; this
 * module remembers how it was being read. Keeping the shape and its decoder
 * pure makes malformed or older settings harmless — an unreadable value falls
 * back to the default view instead of breaking table open.
 */
import type { SortState } from "@/table/use-table"

export interface TableViewState {
  readonly sort: SortState | null
  readonly search: string
  readonly activeColumn: number
}

export const tableViewKey = (connectionId: string, table: string): string =>
  `view.${connectionId}.${table}`

const isSort = (value: unknown): value is SortState => {
  if (typeof value !== "object" || value === null) return false
  const candidate = value as { column?: unknown; dir?: unknown }
  return (
    typeof candidate.column === "string" &&
    candidate.column.length > 0 &&
    (candidate.dir === "asc" || candidate.dir === "desc")
  )
}

/** Decode a stored view, or `null` when it cannot be trusted. Missing fields
 *  fall back to the default view so an older partial payload still restores
 *  whatever it does contain. */
export const parseTableViewState = (raw: string | undefined): TableViewState | null => {
  if (raw === undefined) return null
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof decoded !== "object" || decoded === null) return null
  const value = decoded as { sort?: unknown; search?: unknown; activeColumn?: unknown }

  if (value.sort !== undefined && value.sort !== null && !isSort(value.sort)) return null
  if (value.search !== undefined && typeof value.search !== "string") return null
  if (
    value.activeColumn !== undefined &&
    (!Number.isInteger(value.activeColumn) || (value.activeColumn as number) < 0)
  ) {
    return null
  }

  return {
    sort: isSort(value.sort) ? value.sort : null,
    search: typeof value.search === "string" ? value.search : "",
    activeColumn: typeof value.activeColumn === "number" ? value.activeColumn : 0,
  }
}

export const serializeTableViewState = (state: TableViewState): string =>
  JSON.stringify({ sort: state.sort, search: state.search, activeColumn: state.activeColumn })
