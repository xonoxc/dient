import { describe, expect, test } from "bun:test"
import { sortRows } from "@/table/sort"
import { rowMatches } from "@/table/filter"

const rows = [
  { id: 2, name: "item10", maybe: null },
  { id: 10, name: "item2", maybe: "x" },
  { id: 1, name: "item1", maybe: undefined },
]

const ids = (result: ReadonlyArray<Record<string, unknown>>) => result.map(row => row.id)

describe("sortRows", () => {
  test("sorts numbers numerically ascending", () => {
    expect(ids(sortRows(rows, { column: "id", dir: "asc" }))).toEqual([1, 2, 10])
  })

  test("sorts numbers numerically descending", () => {
    expect(ids(sortRows(rows, { column: "id", dir: "desc" }))).toEqual([10, 2, 1])
  })

  test("sorts strings with localeCompare numeric ascending", () => {
    expect(ids(sortRows(rows, { column: "name", dir: "asc" }))).toEqual([1, 10, 2])
  })

  test("sorts strings with localeCompare numeric descending", () => {
    expect(ids(sortRows(rows, { column: "name", dir: "desc" }))).toEqual([2, 10, 1])
  })

  test("keeps null and undefined values last in both directions", () => {
    for (const dir of ["asc", "desc"] as const) {
      const sorted = sortRows(rows, { column: "maybe", dir })
      expect(sorted[0]!.id).toBe(10)
      expect(sorted.slice(1).map(row => row.id).sort((a, b) => Number(a) - Number(b))).toEqual([1, 2])
    }
  })

  test("mixed value types compare as strings", () => {
    const mixed = [{ v: 2 }, { v: "10" }, { v: 1 }]
    const sorted = sortRows(mixed, { column: "v", dir: "asc" })
    expect(sorted.map(row => row.v)).toEqual([1, 2, "10"])
  })

  test("does not mutate the input array", () => {
    const input = [{ id: 2 }, { id: 1 }]
    const sorted = sortRows(input, { column: "id", dir: "asc" })
    expect(input.map(row => row.id)).toEqual([2, 1])
    expect(sorted.map(row => row.id)).toEqual([1, 2])
  })
})

describe("rowMatches", () => {
  test("matches everything for empty or whitespace queries", () => {
    expect(rowMatches({ name: "alice" }, "")).toBe(true)
    expect(rowMatches({ name: "alice" }, "   ")).toBe(true)
  })

  test("matches case-insensitive substrings across values", () => {
    expect(rowMatches({ name: "Alice Smith" }, "alice")).toBe(true)
    expect(rowMatches({ email: "alice@example.com" }, "EXAMPLE")).toBe(true)
    expect(rowMatches({ name: "bob" }, "alice")).toBe(false)
  })

  test("trims the query before matching", () => {
    expect(rowMatches({ name: "alice" }, "  alice  ")).toBe(true)
  })

  test("matches formatted non-string values", () => {
    expect(rowMatches({ id: 42 }, "42")).toBe(true)
    expect(rowMatches({ active: true }, "true")).toBe(true)
    expect(rowMatches({ missing: null }, "∅")).toBe(true)
  })
})
