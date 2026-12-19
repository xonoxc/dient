import { describe, expect, test } from "bun:test"
import {
  parseKeyEntries,
  parseKv,
  parseSetEntries,
  type ColumnMeta,
} from "@/cli/args"

const columns: ReadonlyArray<ColumnMeta> = [
  { name: "a", type: "INTEGER", nullable: false },
  { name: "b", type: "TEXT", nullable: false },
  { name: "val", type: "TEXT", nullable: true },
  { name: "qty", type: "INTEGER", nullable: true },
  { name: "active", type: "BOOLEAN", nullable: false },
  { name: "required", type: "TEXT", nullable: false },
  { name: "note", type: "TEXT", nullable: true },
]

describe("parseKv", () => {
  test("splits on the first = and preserves the rest verbatim", () => {
    expect(parseKv("val=a=b c", "--set")).toEqual({
      ok: true,
      value: { key: "val", value: "a=b c" },
    })
    expect(parseKv("val= spaced ", "--set")).toEqual({
      ok: true,
      value: { key: "val", value: " spaced " },
    })
    expect(parseKv("val=", "--set")).toEqual({
      ok: true,
      value: { key: "val", value: "" },
    })
  })

  test("rejects inputs without a column or separator", () => {
    const missingEquals = parseKv("val", "--set")
    expect(missingEquals.ok).toBe(false)
    if (!missingEquals.ok) {
      expect(missingEquals.failure.code).toBe("usage")
      expect(missingEquals.failure.message).toContain("column=value")
    }
    const emptyColumn = parseKv("=value", "--set")
    expect(emptyColumn.ok).toBe(false)
  })
})

describe("parseKeyEntries", () => {
  test("coerces composite primary keys in primary-key order", () => {
    const result = parseKeyEntries(columns, ["a", "b"], [
      { key: "b", value: "x" },
      { key: "a", value: "1" },
    ])
    expect(result).toEqual({
      ok: true,
      value: { key: { a: 1, b: "x" }, params: [1, "x"] },
    })
  })

  test("coerces boolean primary-key values", () => {
    const result = parseKeyEntries(columns, ["active"], [{ key: "active", value: "1" }])
    expect(result).toEqual({
      ok: true,
      value: { key: { active: true }, params: [true] },
    })
  })

  test("rejects duplicate key columns", () => {
    const result = parseKeyEntries(columns, ["a", "b"], [
      { key: "a", value: "1" },
      { key: "a", value: "2" },
      { key: "b", value: "x" },
    ])
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.code).toBe("usage")
      expect(result.failure.message).toContain('duplicate --key column "a"')
    }
  })

  test("rejects missing PK components", () => {
    const result = parseKeyEntries(columns, ["a", "b"], [{ key: "a", value: "1" }])
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.code).toBe("usage")
      expect(result.failure.message).toContain("missing primary-key column(s): b")
    }
  })

  test("rejects extra non-PK columns", () => {
    const result = parseKeyEntries(columns, ["a", "b"], [
      { key: "a", value: "1" },
      { key: "b", value: "x" },
      { key: "val", value: "nope" },
    ])
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.code).toBe("usage")
      expect(result.failure.message).toContain("non-primary-key column(s): val")
    }
  })

  test("rejects unknown columns, NULL, and invalid numeric/boolean values", () => {
    const unknown = parseKeyEntries(columns, ["a", "b"], [
      { key: "a", value: "1" },
      { key: "b", value: "x" },
      { key: "nope", value: "1" },
    ])
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.failure.message).toContain('not a column of the table')

    const nullKey = parseKeyEntries(columns, ["a", "b"], [
      { key: "a", value: "NULL" },
      { key: "b", value: "x" },
    ])
    expect(nullKey.ok).toBe(false)
    if (!nullKey.ok) expect(nullKey.failure.message).toContain("cannot be NULL")

    const badNumber = parseKeyEntries(columns, ["a", "b"], [
      { key: "a", value: "abc" },
      { key: "b", value: "x" },
    ])
    expect(badNumber.ok).toBe(false)
    if (!badNumber.ok) expect(badNumber.failure.message).toContain("expects a number")

    const badBool = parseKeyEntries(columns, ["active"], [{ key: "active", value: "maybe" }])
    expect(badBool.ok).toBe(false)
    if (!badBool.ok) expect(badBool.failure.message).toContain("expects true/false")
  })
})

describe("parseSetEntries", () => {
  test("builds multiple updates in flag order with coercion", () => {
    const result = parseSetEntries(columns, ["a", "b"], [
      { key: "val", value: "hello" },
      { key: "qty", value: "5" },
      { key: "active", value: "0" },
      { key: "note", value: "" },
    ])
    expect(result).toEqual({
      ok: true,
      value: [
        { column: "val", value: "hello" },
        { column: "qty", value: 5 },
        { column: "active", value: false },
        { column: "note", value: "" },
      ],
    })
  })

  test("allows NULL only on nullable columns", () => {
    const nullable = parseSetEntries(columns, ["a", "b"], [{ key: "note", value: "NULL" }])
    expect(nullable).toEqual({ ok: true, value: [{ column: "note", value: null }] })

    const notNullable = parseSetEntries(columns, ["a", "b"], [{ key: "required", value: "NULL" }])
    expect(notNullable.ok).toBe(false)
    if (!notNullable.ok) {
      expect(notNullable.failure.code).toBe("usage")
      expect(notNullable.failure.message).toContain("not nullable")
    }
  })

  test("rejects duplicate --set columns", () => {
    const result = parseSetEntries(columns, ["a", "b"], [
      { key: "val", value: "one" },
      { key: "val", value: "two" },
    ])
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure.code).toBe("usage")
      expect(result.failure.message).toContain('duplicate --set column "val"')
    }
  })

  test("rejects unknown columns, primary keys, and invalid values", () => {
    const unknown = parseSetEntries(columns, ["a", "b"], [{ key: "nope", value: "x" }])
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.failure.message).toContain("not a column of the table")

    const primaryKey = parseSetEntries(columns, ["a", "b"], [{ key: "a", value: "2" }])
    expect(primaryKey.ok).toBe(false)
    if (!primaryKey.ok) expect(primaryKey.failure.message).toContain('cannot change primary-key column "a"')

    const badNumber = parseSetEntries(columns, ["a", "b"], [{ key: "qty", value: "abc" }])
    expect(badNumber.ok).toBe(false)
    if (!badNumber.ok) expect(badNumber.failure.message).toContain("expects a number")

    const badBool = parseSetEntries(columns, ["a", "b"], [{ key: "active", value: "maybe" }])
    expect(badBool.ok).toBe(false)
    if (!badBool.ok) expect(badBool.failure.message).toContain("expects true/false")
  })

  test("returns an empty update list for no pairs", () => {
    expect(parseSetEntries(columns, ["a", "b"], [])).toEqual({ ok: true, value: [] })
  })
})
