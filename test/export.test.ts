/**
 * Export/import formatter tests. The formatters are pure, so the quoting
 * rules (RFC 4180 CSV, SQL literals, identifier delimiters) are pinned here
 * rather than being discovered through the screen.
 */
import { describe, expect, test } from "bun:test"
import {
  EXPORT_FORMATS,
  exportExtension,
  formatExport,
  insertStatement,
  parseCsv,
  quoteIdentifier,
  sqlLiteral,
  toDelimited,
  toJson,
  toInsertStatements,
} from "@/export/format"

const columns = [{ name: "id" }, { name: "name" }]
const rows = [
  { id: 1, name: "alice" },
  { id: 2, name: "bob" },
]

describe("export metadata", () => {
  test("every format has an extension", () => {
    expect([...EXPORT_FORMATS]).toEqual(["csv", "tsv", "json", "insert"])
    expect(exportExtension("insert")).toBe("sql")
    expect(exportExtension("csv")).toBe("csv")
    expect(exportExtension("json")).toBe("json")
  })
})

describe("delimited export", () => {
  test("csv writes a header and one line per row", () => {
    expect(toDelimited(columns, rows, ",")).toBe("id,name\n1,alice\n2,bob\n")
  })

  test("tsv uses tabs", () => {
    expect(toDelimited(columns, rows, "\t")).toBe("id\tname\n1\talice\n2\tbob\n")
  })

  test("fields with delimiter, quote, CR or LF are quoted and quotes doubled", () => {
    const tricky = [{ id: 1, name: 'a,b"c\nd\re' }]
    expect(toDelimited(columns, tricky, ",")).toBe('id,name\n1,"a,b""c\nd\re"\n')
  })

  test("null and undefined become empty fields", () => {
    expect(toDelimited(columns, [{ id: null, name: undefined }], ",")).toBe("id,name\n,\n")
  })

  test("objects are JSON encoded", () => {
    expect(toDelimited(columns, [{ id: 1, name: { a: 1 } }], ",")).toBe('id,name\n1,"{""a"":1}"\n')
  })

  test("escaped quotes survive a parse round trip", () => {
    const value = 'he said "hi", then left\nnew line'
    const csv = toDelimited(columns, [{ id: 7, name: value }], ",")
    const parsed = parseCsv(csv)
    expect(parsed?.rows[0]).toEqual({ id: "7", name: value })
  })
})

describe("json export", () => {
  test("pretty prints rows with a trailing newline", () => {
    expect(toJson(rows)).toBe(`${JSON.stringify(rows, null, 2)}\n`)
  })
})

describe("sql literals", () => {
  test("strings are single quoted with doubled quotes", () => {
    expect(sqlLiteral("it's")).toBe("'it''s'")
  })

  test("numbers and booleans stay unquoted", () => {
    expect(sqlLiteral(42)).toBe("42")
    expect(sqlLiteral(0)).toBe("0")
    expect(sqlLiteral(true)).toBe("TRUE")
    expect(sqlLiteral(false)).toBe("FALSE")
  })

  test("null and undefined are NULL", () => {
    expect(sqlLiteral(null)).toBe("NULL")
    expect(sqlLiteral(undefined)).toBe("NULL")
  })

  test("dates become ISO strings", () => {
    expect(sqlLiteral(new Date("2020-01-02T03:04:05.000Z"))).toBe("'2020-01-02T03:04:05.000Z'")
  })

  test("objects become quoted JSON", () => {
    expect(sqlLiteral({ a: "b" })).toBe("'{\"a\":\"b\"}'")
  })
})

describe("identifier quoting", () => {
  test("postgres and sqlite use double quotes", () => {
    expect(quoteIdentifier("postgres", "order items")).toBe('"order items"')
    expect(quoteIdentifier("sqlite", 'a"b')).toBe('"a""b"')
  })

  test("mysql uses backticks", () => {
    expect(quoteIdentifier("mysql", "order items")).toBe("`order items`")
    expect(quoteIdentifier("mysql", "a`b")).toBe("`a``b`")
  })
})

describe("insert export", () => {
  test("one statement per row with quoted identifiers", () => {
    expect(toInsertStatements("postgres", "people", columns, rows)).toBe(
      'INSERT INTO "people" ("id", "name") VALUES (1, \'alice\');\n' +
        'INSERT INTO "people" ("id", "name") VALUES (2, \'bob\');\n'
    )
  })

  test("mysql identifiers use backticks", () => {
    expect(toInsertStatements("mysql", "people", [{ name: "id" }], [{ id: 1 }])).toBe(
      "INSERT INTO `people` (`id`) VALUES (1);\n"
    )
  })

  test("no rows or columns means no output", () => {
    expect(toInsertStatements("postgres", "people", columns, [])).toBe("")
    expect(toInsertStatements("postgres", "people", [], rows)).toBe("")
  })
})

describe("formatExport", () => {
  const input = { engine: "postgres" as const, table: "people", columns, rows }

  test("routes each format", () => {
    expect(formatExport("csv", input)).toBe("id,name\n1,alice\n2,bob\n")
    expect(formatExport("tsv", input)).toBe("id\tname\n1\talice\n2\tbob\n")
    expect(formatExport("json", input)).toBe(`${JSON.stringify(rows, null, 2)}\n`)
    expect(formatExport("insert", input)).toContain('INSERT INTO "people"')
  })
})

describe("parseCsv", () => {
  test("empty input returns null", () => {
    expect(parseCsv("")).toBeNull()
    expect(parseCsv("\n\n")).toBeNull()
  })

  test("header only gives columns and no rows", () => {
    expect(parseCsv("id,name\n")).toEqual({ columns: ["id", "name"], rows: [] })
  })

  test("accepts CRLF and a missing trailing newline", () => {
    expect(parseCsv("id,name\r\n1,alice")).toEqual({
      columns: ["id", "name"],
      rows: [{ id: "1", name: "alice" }],
    })
  })

  test("handles quoted fields, doubled quotes, and embedded newlines", () => {
    const parsed = parseCsv('id,note\r\n1,"a,b"\r\n2,"he said ""hi""\r\nthere"')
    expect(parsed?.rows).toEqual([
      { id: "1", note: "a,b" },
      { id: "2", note: 'he said "hi"\nthere' },
    ])
  })

  test("short rows pad with empty strings and blank headers get a name", () => {
    expect(parseCsv("id,\n1\n")).toEqual({
      columns: ["id", "column_2"],
      rows: [{ id: "1", column_2: "" }],
    })
  })

  test("quoted empty string is preserved", () => {
    expect(parseCsv('id,name\n1,""\n')?.rows[0]).toEqual({ id: "1", name: "" })
  })
})

describe("import statement", () => {
  test("columns are quoted and values parameterized", () => {
    expect(insertStatement("postgres", "people", ["id", "name"])).toBe(
      'INSERT INTO "people" ("id", "name") VALUES (?, ?)'
    )
    expect(insertStatement("mysql", "people", ["id"])).toBe("INSERT INTO `people` (`id`) VALUES (?)")
  })
})
