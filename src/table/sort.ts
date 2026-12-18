/**
 * Row sorting shared by the TUI table and the headless CLI. Kept pure so both
 * surfaces use the exact same comparator: nulls sort last, numbers compare
 * numerically, and everything else compares as text with numeric collation.
 */
export interface SortState {
  readonly column: string
  readonly dir: "asc" | "desc"
}

export const sortRows = (
  rows: ReadonlyArray<Record<string, unknown>>,
  sort: SortState
): ReadonlyArray<Record<string, unknown>> => {
  const { column, dir } = sort
  const factor = dir === "asc" ? 1 : -1
  return [...rows].sort((a, b) => {
    const av = a[column]
    const bv = b[column]
    if (av === null || av === undefined) return 1
    if (bv === null || bv === undefined) return -1
    if (typeof av === "number" && typeof bv === "number") return (av - bv) * factor
    return String(av).localeCompare(String(bv), undefined, { numeric: true }) * factor
  })
}
