import { formatCell } from "@/table/use-table"

/** Case-insensitive substring match across every cell (formatted like the
    table renders them), so `/alice` finds "alice" even in `alice@example.com`. */
export const rowMatches = (row: Record<string, unknown>, query: string): boolean => {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return Object.values(row).some(value => formatCell(value).toLowerCase().includes(needle))
}
