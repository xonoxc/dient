/**
 * Pure SQL builders for row operations. Identifiers must match the same safe
 * grammar as `cleanIdentifier`; unsafe names produce a build error that maps
 * to a usage error, never interpolated SQL.
 */
import { isSafeName } from "@/query/identifier"
import type { Engine } from "@/domain"

export interface SqlStatement {
  readonly sql: string
  readonly params: ReadonlyArray<unknown>
}

export type BuildResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string }

const quote = (engine: Engine, name: string): string | null => {
  if (!isSafeName(name)) return null
  return engine === "mysql" ? `\`${name}\`` : `"${name}"`
}

const whereClause = (
  engine: Engine,
  columns: ReadonlyArray<string>,
  params: ReadonlyArray<unknown>
): BuildResult<string> => {
  const parts: Array<string> = []
  for (const column of columns) {
    const quoted = quote(engine, column)
    if (quoted === null) return { ok: false, error: `unsafe column name: ${column}` }
    parts.push(`${quoted} = ?`)
  }
  return { ok: true, value: parts.join(" AND ") }
}

export const buildSelectByKey = (
  engine: Engine,
  table: string,
  primaryKey: ReadonlyArray<string>,
  keyParams: ReadonlyArray<unknown>
): BuildResult<SqlStatement> => {
  if (primaryKey.length === 0) return { ok: false, error: "table has no primary key" }
  if (primaryKey.length !== keyParams.length) {
    return { ok: false, error: "primary key and parameter count differ" }
  }
  const quotedTable = quote(engine, table)
  if (quotedTable === null) return { ok: false, error: `unsafe table name: ${table}` }
  const where = whereClause(engine, primaryKey, keyParams)
  if (!where.ok) return where
  return { ok: true, value: { sql: `SELECT * FROM ${quotedTable} WHERE ${where.value}`, params: [...keyParams] } }
}

export interface UpdateParts {
  readonly setColumns: ReadonlyArray<string>
  readonly setParams: ReadonlyArray<unknown>
  readonly primaryKey: ReadonlyArray<string>
  readonly keyParams: ReadonlyArray<unknown>
}

export const buildUpdate = (engine: Engine, table: string, parts: UpdateParts): BuildResult<SqlStatement> => {
  if (parts.setColumns.length === 0) return { ok: false, error: "no columns to update" }
  const quotedTable = quote(engine, table)
  if (quotedTable === null) return { ok: false, error: `unsafe table name: ${table}` }
  const assignments: Array<string> = []
  for (const column of parts.setColumns) {
    const quoted = quote(engine, column)
    if (quoted === null) return { ok: false, error: `unsafe column name: ${column}` }
    assignments.push(`${quoted} = ?`)
  }
  const where = whereClause(engine, parts.primaryKey, parts.keyParams)
  if (!where.ok) return where
  return {
    ok: true,
    value: {
      sql: `UPDATE ${quotedTable} SET ${assignments.join(", ")} WHERE ${where.value}`,
      params: [...parts.setParams, ...parts.keyParams],
    },
  }
}

export const buildDelete = (
  engine: Engine,
  table: string,
  primaryKey: ReadonlyArray<string>,
  keyParams: ReadonlyArray<unknown>
): BuildResult<SqlStatement> => {
  if (primaryKey.length === 0) return { ok: false, error: "table has no primary key" }
  if (primaryKey.length !== keyParams.length) {
    return { ok: false, error: "primary key and parameter count differ" }
  }
  const quotedTable = quote(engine, table)
  if (quotedTable === null) return { ok: false, error: `unsafe table name: ${table}` }
  const where = whereClause(engine, primaryKey, keyParams)
  if (!where.ok) return where
  return { ok: true, value: { sql: `DELETE FROM ${quotedTable} WHERE ${where.value}`, params: [...keyParams] } }
}