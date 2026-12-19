/**
 * Parsing and coercion for row/setting flags. All functions are pure and
 * return a result instead of throwing, so commands can turn any problem into a
 * usage `CliFailure` before touching the database.
 */
import { parseJson } from "@/effect/json"
import { validateCellValue } from "@/editor/validate-cell"
import type { ColumnInfo } from "@/drivers/types"
import type { TableColumn } from "@/inspector/types"
import type { Engine } from "@/domain"
import { CliFailure, type CliErrorCode } from "./errors"

export type ArgResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: CliFailure }

export const ok = <T>(value: T): ArgResult<T> => ({ ok: true, value })
export const fail = (code: CliErrorCode, message: string, hint?: string): ArgResult<never> => ({
  ok: false,
  failure: new CliFailure({ code, message, hint }),
})

export type ColumnMeta = (ColumnInfo | TableColumn) & { readonly nullable?: boolean }

const NUMERIC = /^-?\d+(\.\d+)?$/
const isNumericType = (type: string | undefined): boolean =>
  /int|bigint|smallint|numeric|decimal|real|float|double|serial|money|double_precision/i.test(type ?? "")
const isBoolType = (type: string | undefined): boolean => /bool/i.test(type ?? "")
const isJsonType = (type: string | undefined): boolean => /jsonb?/i.test(type ?? "")

const usage = (message: string, hint?: string): ArgResult<never> => fail("usage", message, hint)

const columnLookup = (columns: ReadonlyArray<ColumnMeta>, name: string): ColumnMeta | undefined =>
  columns.find(column => column.name === name)

/** Split `column=value` on the first `=`. The value is not trimmed. */
export const parseKv = (input: string, option: string): ArgResult<{ key: string; value: string }> => {
  const index = input.indexOf("=")
  if (index <= 0) return usage(`${option} expects column=value, got "${input}"`)
  return ok({ key: input.slice(0, index), value: input.slice(index + 1) })
}

export const parseKvPairs = (
  inputs: ReadonlyArray<string>,
  option: string
): ArgResult<Array<{ key: string; value: string }>> => {
  const pairs: Array<{ key: string; value: string }> = []
  for (const input of inputs) {
    const parsed = parseKv(input, option)
    if (!parsed.ok) return parsed
    pairs.push(parsed.value)
  }
  return ok(pairs)
}

const describeJsonFailure = (option: string, error: unknown): ArgResult<never> =>
  usage(`invalid JSON for ${option}: ${error instanceof Error ? error.message : String(error)}`)

export const parseJsonObject = (text: string, option: string): ArgResult<Record<string, unknown>> => {
  const parsed = parseJson<unknown>(text)
  if (parsed._tag === "Failure") return describeJsonFailure(option, parsed.failure)
  const value = parsed.success
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return usage(`${option} must be a JSON object`)
  }
  return ok(value as Record<string, unknown>)
}

export const parseJsonArray = (text: string, option: string): ArgResult<ReadonlyArray<unknown>> => {
  const parsed = parseJson<unknown>(text)
  if (parsed._tag === "Failure") return describeJsonFailure(option, parsed.failure)
  if (!Array.isArray(parsed.success)) return usage(`${option} must be a JSON array`)
  return ok(parsed.success)
}

export const parseSort = (
  spec: string,
  columns: ReadonlyArray<string>
): ArgResult<{ column: string; dir: "asc" | "desc" }> => {
  const separator = spec.lastIndexOf(":")
  const column = separator >= 0 ? spec.slice(0, separator) : spec
  const direction = separator >= 0 ? spec.slice(separator + 1).toLowerCase() : "asc"
  if (direction !== "asc" && direction !== "desc") {
    return usage(`--sort must be column:asc or column:desc, got "${spec}"`)
  }
  if (!columns.includes(column)) return usage(`sort column "${column}" is not a result column`)
  return ok({ column, dir: direction })
}

const coerceError = (column: ColumnMeta, value: unknown, message: string): ArgResult<never> =>
  usage(`${message} (column "${column.name}", type ${column.type ?? "unknown"})`)

/**
 * Coerce a scalar (from JSON or a string) to the column's type. Structured
 * values are only accepted for JSON/JSONB columns; null only when nullable.
 */
export const coerceScalar = (column: ColumnMeta, value: unknown): ArgResult<unknown> => {
  if (value === null) {
    return column.nullable === false
      ? coerceError(column, null, `column "${column.name}" cannot be NULL`)
      : ok(null)
  }
  if (typeof value === "number") {
    if (isNumericType(column.type)) return ok(value)
    if (isBoolType(column.type)) return value === 1 || value === 0 ? ok(value === 1) : coerceError(column, value, `column "${column.name}" expects true/false`)
    return coerceError(column, value, `column "${column.name}" does not accept numbers`)
  }
  if (typeof value === "boolean") {
    if (isBoolType(column.type)) return ok(value)
    return coerceError(column, value, `column "${column.name}" does not accept booleans`)
  }
  if (typeof value === "string") {
    if (isNumericType(column.type)) {
      if (!NUMERIC.test(value)) return coerceError(column, value, `column "${column.name}" expects a number`)
      return ok(Number(value))
    }
    if (isBoolType(column.type)) {
      if (!/^(true|false|0|1)$/i.test(value)) return coerceError(column, value, `column "${column.name}" expects true/false`)
      return ok(/^(true|1)$/i.test(value))
    }
    return ok(value)
  }
  if (Array.isArray(value) || (typeof value === "object" && value !== null)) {
    if (!isJsonType(column.type)) return coerceError(column, value, `column "${column.name}" does not accept structured values`)
    return ok(value)
  }
  return coerceError(column, value, `column "${column.name}" has an unsupported value`)
}

/** `--set col=value` coercion: literal NULL is SQL NULL, empty is an empty string. */
export const coerceSetValue = (column: ColumnMeta, raw: string): ArgResult<unknown> => {
  if (raw === "NULL") {
    return column.nullable === false
      ? usage(`column "${column.name}" is not nullable and cannot be set to NULL`)
      : ok(null)
  }
  if (raw === "") return ok("")
  return coerceScalar(column, raw)
}

export interface KeyValue {
  readonly column: string
  readonly value: unknown
}

/** `--key` entries must cover exactly the primary-key columns. */
export const parseKeyEntries = (
  columns: ReadonlyArray<ColumnMeta>,
  primaryKey: ReadonlyArray<string>,
  pairs: ReadonlyArray<{ key: string; value: string }>
): ArgResult<{ key: Record<string, unknown>; params: unknown[] }> => {
  const byColumn = new Map(columns.map(column => [column.name, column]))
  const provided = new Map<string, unknown>()
  for (const pair of pairs) {
    if (provided.has(pair.key)) return usage(`duplicate --key column "${pair.key}"`)
    const column = byColumn.get(pair.key)
    if (!column) return usage(`--key column "${pair.key}" is not a column of the table`)
    if (pair.value === "NULL") return usage(`--key column "${pair.key}" cannot be NULL`)
    const coerced = coerceScalar(column, pair.value)
    if (!coerced.ok) return coerced
    provided.set(pair.key, coerced.value)
  }
  const missing = primaryKey.filter(name => !provided.has(name))
  if (missing.length > 0) return usage(`--key is missing primary-key column(s): ${missing.join(", ")}`)
  const extra = [...provided.keys()].filter(name => !primaryKey.includes(name))
  if (extra.length > 0) return usage(`--key contains non-primary-key column(s): ${extra.join(", ")}`)

  const key: Record<string, unknown> = {}
  const params: unknown[] = []
  for (const name of primaryKey) {
    const value = provided.get(name)
    key[name] = value
    params.push(value)
  }
  return ok({ key, params })
}

/** `--set` entries: no primary keys, all columns must exist, nullability checked. */
export const parseSetEntries = (
  columns: ReadonlyArray<ColumnMeta>,
  primaryKey: ReadonlyArray<string>,
  pairs: ReadonlyArray<{ key: string; value: string }>
): ArgResult<Array<KeyValue>> => {
  const byColumn = new Map(columns.map(column => [column.name, column]))
  const seen = new Set<string>()
  const updates: Array<KeyValue> = []
  for (const pair of pairs) {
    if (seen.has(pair.key)) return usage(`duplicate --set column "${pair.key}"`)
    seen.add(pair.key)
    const column = byColumn.get(pair.key)
    if (!column) return usage(`--set column "${pair.key}" is not a column of the table`)
    if (primaryKey.includes(pair.key)) return usage(`--set cannot change primary-key column "${pair.key}"`)
    const coerced = coerceSetValue(column, pair.value)
    if (!coerced.ok) return coerced
    updates.push({ column: pair.key, value: coerced.value })
  }
  return ok(updates)
}

export interface ValueUpdate {
  readonly column: string
  readonly value: unknown
}

/** `--values` JSON object for update/duplicate: no primary keys, full validation. */
export const parseValueUpdates = (
  columns: ReadonlyArray<ColumnMeta>,
  primaryKey: ReadonlyArray<string>,
  values: Record<string, unknown>,
  options: { readonly allowPrimaryKey: boolean }
): ArgResult<Array<ValueUpdate>> => {
  const byColumn = new Map(columns.map(column => [column.name, column]))
  const updates: Array<ValueUpdate> = []
  for (const [name, value] of Object.entries(values)) {
    const column = byColumn.get(name)
    if (!column) return usage(`--values column "${name}" is not a column of the table`)
    if (!options.allowPrimaryKey && primaryKey.includes(name)) {
      return usage(`cannot change primary-key column "${name}"`)
    }
    const coerced = coerceScalar(column, value)
    if (!coerced.ok) return coerced
    updates.push({ column: name, value: coerced.value })
  }
  return ok(updates)
}

/** Validate an insert row object (primary keys allowed, columns must exist). */
export const parseInsertValues = (
  columns: ReadonlyArray<ColumnMeta>,
  values: Record<string, unknown>
): ArgResult<Array<ValueUpdate>> => {
  const byColumn = new Map(columns.map(column => [column.name, column]))
  const updates: Array<ValueUpdate> = []
  for (const [name, value] of Object.entries(values)) {
    const column = byColumn.get(name)
    if (!column) return usage(`column "${name}" is not a column of the table`)
    const coerced = coerceScalar(column, value)
    if (!coerced.ok) return coerced
    updates.push({ column: name, value: coerced.value })
  }
  return ok(updates)
}

const ENGINES: ReadonlyArray<Engine> = ["postgres", "mysql", "sqlite", "redis", "rabbitmq"]

export const parseEngine = (value: string): ArgResult<Engine> =>
  ENGINES.includes(value as Engine) ? ok(value as Engine) : usage(`engine must be one of: ${ENGINES.join(", ")}`)

export const parseLimit = (raw: string | undefined, fallback: number, max: number, option: string): ArgResult<number> => {
  if (raw === undefined) return ok(fallback)
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    return usage(`${option} must be an integer between 1 and ${max}`)
  }
  return ok(parsed)
}

export const parseOffset = (raw: string | undefined, option: string): ArgResult<number> => {
  if (raw === undefined) return ok(0)
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 0) return usage(`${option} must be a non-negative integer`)
  return ok(parsed)
}

export const parseIntegerFlag = (raw: number | undefined, option: string, min: number, max: number): ArgResult<number> => {
  if (raw === undefined) return ok(0)
  if (!Number.isInteger(raw) || raw < min || raw > max) {
    return usage(`${option} must be an integer between ${min} and ${max}`)
  }
  return ok(raw)
}

export const validateCellText = (column: ColumnMeta, value: string): string | null => validateCellValue(column as ColumnInfo, value)