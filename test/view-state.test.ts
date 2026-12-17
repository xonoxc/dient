/**
 * Per-table view state. Sort, filter, and the active column are remembered for
 * each connection/table pair, so reopening a table lands where the reader left
 * it instead of resetting to an unsorted first column.
 */
import { describe, expect, test } from "bun:test"
import { parseTableViewState, serializeTableViewState, tableViewKey, type TableViewState } from "@/explorer/view-state"

describe("tableViewKey", () => {
  test("scopes the key to the connection and table", () => {
    expect(tableViewKey("conn-1", "users")).toBe("view.conn-1.users")
    expect(tableViewKey("conn-1", "users")).not.toBe(tableViewKey("conn-2", "users"))
  })
})

describe("parseTableViewState", () => {
  test("round-trips a complete view state", () => {
    const state: TableViewState = {
      sort: { column: "id", dir: "desc" },
      search: "bob",
      activeColumn: 2,
    }
    expect(parseTableViewState(serializeTableViewState(state))).toEqual(state)
  })

  test("accepts an empty search and a cleared sort", () => {
    expect(parseTableViewState(serializeTableViewState({ sort: null, search: "", activeColumn: 0 }))).toEqual({
      sort: null,
      search: "",
      activeColumn: 0,
    })
  })

  test("returns null for missing, malformed, or out-of-range data", () => {
    expect(parseTableViewState(undefined)).toBeNull()
    expect(parseTableViewState("not json")).toBeNull()
    expect(
      parseTableViewState(
        JSON.stringify({
          sort: { column: "", dir: "asc" },
          search: "",
          activeColumn: 0,
        })
      )
    ).toBeNull()
    expect(
      parseTableViewState(
        JSON.stringify({
          sort: { column: "id", dir: "sideways" },
          search: "",
          activeColumn: 0,
        })
      )
    ).toBeNull()
    expect(parseTableViewState(JSON.stringify({ sort: null, search: 7, activeColumn: 0 }))).toBeNull()
    expect(parseTableViewState(JSON.stringify({ sort: null, search: "", activeColumn: -1 }))).toBeNull()
    expect(parseTableViewState(JSON.stringify({ sort: null, search: "", activeColumn: 1.5 }))).toBeNull()
  })

  test("keeps a valid sort while defaulting missing fields", () => {
    expect(parseTableViewState(JSON.stringify({ sort: { column: "name", dir: "asc" } }))).toEqual({
      sort: { column: "name", dir: "asc" },
      search: "",
      activeColumn: 0,
    })
  })
})
