/**
 * Export/import formats for the current result page.
 *
 * The formatters are pure so the `:export` / `:import` commands stay thin and
 * every quoting edge case is unit-testable without a terminal or a database.
 */
import type { Engine } from "@/domain"
import type { ColumnInfo } from "@/drivers/types"

export type ExportFormat = "csv" | "tsv" | "json" | "insert"

export const EXPORT_FORMATS: ReadonlyArray<ExportFormat> = ["csv", "tsv", "json", "insert"]

/** Default file extension per format. */
export const exportExtension = (format: ExportFormat): string => (format === "insert" ? "sql" : format)

const DELIMITER: Readonly<Record<"csv" | "tsv", string>> = { csv: ",", tsv: "\t" }

/** SQL literal for one value. `null` becomes the keyword, not a quoted string. */
export const sqlLiteral = (value: unknown): string => {
  if (value === null || value === undefined) return "NULL"
  if (typeof value === "number" || typeof value === "bigint") return String(value)
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE"
  if (value instanceof Date) return `'${value.toISOString().replace(/'/g, "''")}'`
  if (typeof value === "object") {
    const json = JSON.stringify(value)
    return `'${(json ?? "").replace(/'/g, "''")}'`
  }
  return `'${String(value).replace(/'/g, "''")}'`
}

/** Quote an identifier with the engine's own delimiter. */
export const quoteIdentifier = (engine: Engine, name: string): string =>
  engine === "mysql" ? "`" + name.replace(/`/g, "``") + "`" : '"' + name.replace(/"/g, '""') + '"'

const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return ""
  if (value instanceof Date) return value.toISOString()
  if (typeof value === "object") return JSON.stringify(value) ?? String(value)
  return String(value)
}

/** RFC 4180 field: quote when it contains the delimiter, a quote, or a newline. */
export const delimitedField = (value: unknown, delimiter: string): string => {
  const text = cellText(value)
  if (!text.includes(delimiter) && !text.includes('"') && !text.includes("\n") && !text.includes("\r")) return text
  return `"${text.replace(/"/g, '""')}"`
}

export const toDelimited = (
  columns: ReadonlyArray<ColumnInfo | { readonly name: string }>,
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  delimiter: string
): string => {
  const header = columns.map(column => delimitedField(column.name, delimiter)).join(delimiter)
  const body = rows.map(row => columns.map(column => delimitedField(row[column.name], delimiter)).join(delimiter))
  return [header, ...body].join("\n") + "\n"
}

export const toJson = (rows: ReadonlyArray<Readonly<Record<string, unknown>>>): string =>
  JSON.stringify(rows, null, 2) + "\n"

export const toInsertStatements = (
  engine: Engine,
  table: string,
  columns: ReadonlyArray<ColumnInfo | { readonly name: string }>,
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>
): string => {
  if (rows.length === 0 || columns.length === 0) return ""
  const name = quoteIdentifier(engine, table)
  const columnList = columns.map(column => quoteIdentifier(engine, column.name)).join(", ")
  const lines = rows.map(
    row => `INSERT INTO ${name} (${columnList}) VALUES (${columns.map(column => sqlLiteral(row[column.name])).join(", ")});`
  )
  return lines.join("\n") + "\n"
}

export interface ExportInput {
  readonly engine: Engine
  readonly table: string
  readonly columns: ReadonlyArray<ColumnInfo | { readonly name: string }>
  readonly rows: ReadonlyArray<Readonly<Record<string, unknown>>>
}

export const formatExport = (format: ExportFormat, input: ExportInput): string => {
  switch (format) {
    case "json":
      return toJson(input.rows)
    case "insert":
      return toInsertStatements(input.engine, input.table, input.columns, input.rows)
    default:
      return toDelimited(input.columns, input.rows, DELIMITER[format])
  }
}

export interface ParsedCsv {
  readonly columns: ReadonlyArray<string>
  readonly rows: ReadonlyArray<Record<string, string>>
}

/**
 * Parse RFC 4180 CSV (CRLF or LF, quoted fields, doubled quotes, embedded
 * newlines). Returns `null` for an empty file.
 */
export const parseCsv = (text: string): ParsedCsv | null => {
  const source = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  const records: Array<Array<string>> = []
  let record: Array<string> = []
  let field = ""
  let quoted = false
  let index = 0

  const pushField = (): void => {
    record.push(field)
    field = ""
  }
  const pushRecord = (): void => {
    pushField()
    records.push(record)
    record = []
  }

  while (index < source.length) {
    const char = source[index]!
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 2
          continue
        }
        quoted = false
        index += 1
        continue
      }
      field += char
      index += 1
      continue
    }
    if (char === '"' && field === "") {
      quoted = true
      index += 1
      continue
    }
    if (char === ",") {
      pushField()
      index += 1
      continue
    }
    if (char === "\n") {
      pushRecord()
      index += 1
      continue
    }
    field += char
    index += 1
  }
  if (field !== "" || record.length > 0) pushRecord()

  const nonEmpty = records.filter(cells => !(cells.length === 1 && cells[0] === ""))
  if (nonEmpty.length === 0) return null
  const [header, ...body] = nonEmpty
  const columns = header!.map((name, position) => name.trim() || `column_${position + 1}`)
  return {
    columns,
    rows: body.map(cells => Object.fromEntries(columns.map((column, position) => [column, cells[position] ?? ""]))),
  }
}

/**
 * Parameterized INSERT for `:import`: the header decides the column list and
 * every value travels as a bound parameter, so pasted data never becomes SQL.
 */
export const insertStatement = (engine: Engine, table: string, columns: ReadonlyArray<string>): string => {
  const placeholders = columns.map(() => "?").join(", ")
  return `INSERT INTO ${quoteIdentifier(engine, table)} (${columns.map(column => quoteIdentifier(engine, column)).join(", ")}) VALUES (${placeholders})`
}
