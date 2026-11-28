/**
 * Insert/duplicate rows through the same `$EDITOR` field format as row editing.
 *
 * The file lists every column; `DEFAULT` means "leave this column to the
 * database", which is how a primary key is left for the engine to fill. Pure
 * parsing/statement building lives here so the UI only has to hand values to
 * the executor.
 */
import type { Engine } from "@/domain"
import type { TableColumn } from "@/inspector/types"
import { formatCell } from "@/table/use-table"
import { parseFieldValue, type RowValueUpdate } from "@/editor/row-serialization"
import { validateCellValue } from "@/editor/validate-cell"
import { insertStatement } from "@/export/format"
import { runEditorSession, type EditorCallbacks, type EditorRenderer } from "@/editor/editor-session"

export const DEFAULT_LITERAL = "DEFAULT"
const NULL_LITERAL = "NULL"
const EMPTY_LITERAL = '""'

const FORMAT_HEADER: ReadonlyArray<string> = [
  "# Insert a row using: column: value",
  "# DEFAULT leaves the column to the database (primary keys, auto values).",
  "# Use NULL explicitly for SQL NULL; quit without saving to cancel.",
]

export type InsertParseResult =
  | { readonly ok: true; readonly values: ReadonlyArray<RowValueUpdate> }
  | { readonly ok: false; readonly error: string }

/**
 * Values to stage in the editor. A blank insert has no values at all; a
 * duplicate copies everything except the primary key, which stays `DEFAULT`
 * so the engine assigns a new one.
 */
export const insertDraft = (
  columns: ReadonlyArray<TableColumn>,
  primaryKey: ReadonlyArray<string>,
  source?: Readonly<Record<string, unknown>>
): Record<string, unknown> => {
  const draft: Record<string, unknown> = {}
  for (const column of columns) {
    if (primaryKey.includes(column.name)) continue
    if (source && source[column.name] !== undefined) draft[column.name] = source[column.name]
  }
  return draft
}

/** Serialize an insert draft: missing columns become the `DEFAULT` marker. */
export const serializeInsertRow = (
  columns: ReadonlyArray<TableColumn>,
  draft: Readonly<Record<string, unknown>>
): string => {
  const lines = columns.map(column => {
    const value = draft[column.name]
    if (value === undefined) return `${column.name}: ${DEFAULT_LITERAL}`
    if (value === null) return `${column.name}: ${NULL_LITERAL}`
    const text = formatCell(value)
    return `${column.name}: ${text === "" ? EMPTY_LITERAL : text}`
  })
  return [...FORMAT_HEADER, "", lines.join("\n\n"), ""].join("\n")
}

/** Parse the insert file into bound INSERT values, in table column order. */
export const parseRowInsert = (
  content: string,
  columns: ReadonlyArray<TableColumn>
): InsertParseResult => {
  const byName = new Map(columns.map(column => [column.name, column]))
  const lines = content.replace(/\r\n/g, "\n").split("\n")
  const pending = new Map<string, unknown>()

  for (let index = 0; index < lines.length; index++) {
    const lineNo = index + 1
    const line = lines[index]!.trim()
    if (line === "" || line.startsWith("#")) continue

    const colon = line.indexOf(":")
    if (colon < 0) {
      return { ok: false, error: `line ${lineNo}: expected "column: value"` }
    }
    const key = line.slice(0, colon).trim()
    const rawValue = line.slice(colon + 1).trim()
    if (key === "") {
      return { ok: false, error: `line ${lineNo}: missing column name` }
    }
    if (rawValue === "") {
      return { ok: false, error: `line ${lineNo}: empty value for column "${key}"` }
    }

    const column = byName.get(key)
    if (!column) {
      return { ok: false, error: `line ${lineNo}: unknown column "${key}"` }
    }
    if (pending.has(key)) {
      return { ok: false, error: `line ${lineNo}: duplicate column "${key}"` }
    }

    if (rawValue === DEFAULT_LITERAL) continue

    if (rawValue === NULL_LITERAL) {
      if (column.nullable === false) {
        return { ok: false, error: `line ${lineNo}: column "${key}" cannot be NULL` }
      }
      pending.set(key, null)
      continue
    }

    if (rawValue === EMPTY_LITERAL) {
      pending.set(key, "")
      continue
    }

    const validation = validateCellValue(column, rawValue)
    if (validation) return { ok: false, error: `line ${lineNo}: ${validation}` }
    pending.set(key, parseFieldValue(column, rawValue))
  }

  return {
    ok: true,
    values: columns.filter(column => pending.has(column.name)).map(column => ({
      column: column.name,
      param: pending.get(column.name),
    })),
  }
}

export interface InsertStatement {
  readonly sql: string
  readonly params: ReadonlyArray<unknown>
}

/** Parameterized INSERT; `values` decides the column list. */
export const buildInsert = (
  engine: Engine,
  table: string,
  values: ReadonlyArray<RowValueUpdate>
): InsertStatement => ({
  sql: insertStatement(
    engine,
    table,
    values.map(value => value.column)
  ),
  params: values.map(value => value.param),
})

export interface InsertRowCallbacks extends EditorCallbacks {
  readonly onInsert: (statement: InsertStatement) => void
}

export interface InsertRowOptions {
  readonly renderer: EditorRenderer
  readonly engine: Engine
  readonly tableName: string
  readonly columns: ReadonlyArray<TableColumn>
  readonly primaryKey: ReadonlyArray<string>
  /** Row to copy; omit for a blank insert. */
  readonly source?: Readonly<Record<string, unknown>>
  readonly callbacks: InsertRowCallbacks
}

export const insertRowInEditor = (options: InsertRowOptions): void => {
  const { renderer, engine, tableName, columns, primaryKey, source, callbacks } = options
  const draft = insertDraft(columns, primaryKey, source)

  runEditorSession({
    renderer,
    label: source ? `duplicate of ${tableName}` : `new row in ${tableName}`,
    filename: `${tableName}-insert`,
    content: serializeInsertRow(columns, draft),
    callbacks,
    onSave: edited => {
      const result = parseRowInsert(edited, columns)
      if (!result.ok) {
        callbacks.error(result.error)
        return
      }
      if (result.values.length === 0) {
        callbacks.notice("no values to insert")
        return
      }
      callbacks.onInsert(buildInsert(engine, tableName, result.values))
    },
  })
}
