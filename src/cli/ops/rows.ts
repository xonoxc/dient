import { Effect, Option } from "effect"
import { readFileSync } from "node:fs"
import {
  ok,
  parseInsertValues,
  parseJsonArray,
  parseJsonObject,
  parseKeyEntries,
  parseKv,
  parseLimit,
  parseOffset,
  parseSetEntries,
  parseSort,
  parseValueUpdates,
  type ArgResult,
} from "../args"
import { buildDelete, buildSelectByKey, buildUpdate } from "./sql-writes"
import { insertStatement, quoteIdentifier } from "@/export/format"
import { insertDraft } from "@/editor/row-insert"
import { rowMatches } from "@/table/filter"
import { jsonSafe } from "../json"
import { sortRows } from "@/table/sort"
import type { ColumnMeta } from "../args"
import type { TableInfo } from "@/inspector/types"
import { CliFailure } from "../errors"
import type { CliContext } from "../context"
import { CliInput, type CliInputService } from "../input"
import { withSqlTarget, type SqlSession } from "./sql"

const failArg = (result: ArgResult<never>): Effect.Effect<never, CliFailure> =>
  result.ok ? Effect.die("unreachable") : Effect.fail(result.failure)

const parseSetPairs = (
  inputs: ReadonlyArray<string>
): ArgResult<Array<{ key: string; value: string }>> => {
  const pairs: Array<{ key: string; value: string }> = []
  for (const input of inputs) {
    const parsed = parseKv(input, "--set")
    if (!parsed.ok) return parsed
    pairs.push(parsed.value)
  }
  return ok(pairs)
}

const describeRequired = (session: SqlSession, table: string) =>
  session.describe(table).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(new CliFailure({ code: "not_found", message: `table '${table}' not found` })),
        onSome: info => Effect.succeed(info),
      })
    )
  )

const requireWritable = (ctx: CliContext, session: SqlSession, action: string) =>
  ctx.readOnly || session.target.connection.readOnly === true
    ? Effect.fail(new CliFailure({ code: "read_only", message: `read-only — ${action} is disabled` }))
    : Effect.void

const keyColumns = (info: TableInfo): ReadonlyArray<string> => info.primaryKey

const parseKeys = (
  info: TableInfo,
  inputs: ReadonlyArray<string>
): Effect.Effect<{ key: Record<string, unknown>; params: ReadonlyArray<unknown> }, CliFailure> =>
  Effect.gen(function* () {
    const pairs: Array<{ key: string; value: string }> = []
    for (const input of inputs) {
      const parsed = parseKv(input, "--key")
      if (!parsed.ok) return yield* Effect.fail(parsed.failure)
      pairs.push(parsed.value)
    }
    const parsed = parseKeyEntries(info.columns, keyColumns(info), pairs)
    if (!parsed.ok) return yield* Effect.fail(parsed.failure)
    return { key: parsed.value.key, params: parsed.value.params }
  })

const readValuesFile = (path: string): Effect.Effect<string, CliFailure, CliInputService> =>
  Effect.gen(function* () {
    if (path === "-") return yield* (yield* CliInput).readStdin
    return yield* Effect.try({
      try: () => readFileSync(path, "utf8"),
      catch: (error: unknown) =>
        new CliFailure({ code: "io", message: `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}` }),
    })
  })

type ValueSource =
  | { readonly kind: "set"; readonly pairs: ReadonlyArray<string> }
  | { readonly kind: "values"; readonly text: string }

const loadValueSource = (
  setPairs: ReadonlyArray<string>,
  valuesJson: string | undefined,
  valuesFilePath: string | undefined
): Effect.Effect<ValueSource, CliFailure, CliInputService> =>
  Effect.gen(function* () {
    if (valuesJson !== undefined && valuesFilePath !== undefined) {
      return yield* Effect.fail(
        new CliFailure({ code: "usage", message: "pass either --values or --values-file, not both" })
      )
    }
    if (setPairs.length > 0 && (valuesJson !== undefined || valuesFilePath !== undefined)) {
      return yield* Effect.fail(
        new CliFailure({ code: "usage", message: "pass either --set, --values, or --values-file, not both" })
      )
    }
    if (valuesFilePath !== undefined) {
      return { kind: "values", text: yield* readValuesFile(valuesFilePath) }
    }
    if (valuesJson !== undefined) return { kind: "values", text: valuesJson }
    return { kind: "set", pairs: setPairs }
  })

const parseUpdateList = (
  info: TableInfo,
  primaryKey: ReadonlyArray<string>,
  source: ValueSource
): ArgResult<ReadonlyArray<{ readonly column: string; readonly value: unknown }>> => {
  if (source.kind === "values") {
    const parsed = parseJsonObject(source.text, "--values")
    if (!parsed.ok) return parsed
    return parseValueUpdates(info.columns, primaryKey, parsed.value, { allowPrimaryKey: false })
  }
  const setParsed = parseSetPairs(source.pairs)
  if (!setParsed.ok) return setParsed
  return parseSetEntries(info.columns, primaryKey, setParsed.value)
}

const normalizeRows = (value: unknown): ArgResult<Array<Record<string, unknown>>> => {
  const rows = Array.isArray(value) ? value : [value]
  for (const row of rows) {
    if (row === null || typeof row !== "object" || Array.isArray(row)) {
      return { ok: false, failure: new CliFailure({ code: "usage", message: "--values must be an object or an array of objects" }) }
    }
  }
  return ok(rows as Array<Record<string, unknown>>)
}

const insertRows = (
  session: SqlSession,
  info: TableInfo,
  rows: ReadonlyArray<Record<string, unknown>>
): Effect.Effect<number, CliFailure> =>
  Effect.gen(function* () {
    let inserted = 0
    for (const row of rows) {
      const parsed = parseInsertValues(info.columns, row)
      if (!parsed.ok) return yield* Effect.fail(parsed.failure)
      const columns = parsed.value.map(update => update.column)
      const params = parsed.value.map(update => update.value)
      const sql = insertStatement(session.target.database.engine, info.name, columns)
      yield* session.execute(sql, params)
      inserted += 1
    }
    return inserted
  })

export const list = (
  ctx: CliContext,
  ref: string,
  table: string,
  limitRaw: string | undefined,
  offsetRaw: string | undefined,
  sortRaw: string | undefined,
  filter: string | undefined
) =>
  withSqlTarget(ref, "rows list", session =>
    Effect.gen(function* () {
      const info = yield* describeRequired(session, table)
      const limit = yield* Effect.gen(function* () {
        const parsed = parseLimit(limitRaw, 200, 1000, "--limit")
        return parsed.ok ? parsed.value : (yield* Effect.fail(parsed.failure))
      })
      const offset = yield* Effect.gen(function* () {
        const parsed = parseOffset(offsetRaw, "--offset")
        return parsed.ok ? parsed.value : (yield* Effect.fail(parsed.failure))
      })
      const quoted = quoteIdentifier(session.target.database.engine, table)
      const page = yield* session.execute(`SELECT * FROM ${quoted} LIMIT ? OFFSET ?`, [limit, offset])
      const countResult = yield* session.execute(`SELECT COUNT(*) AS total FROM ${quoted}`)
      const total = Number(countResult.rows[0]?.["total"] ?? 0)
      let rows: ReadonlyArray<Record<string, unknown>> = page.rows
      let sort: { column: string; dir: "asc" | "desc" } | null = null
      if (sortRaw !== undefined) {
        const parsed = parseSort(sortRaw, info.columns.map(column => column.name))
        if (!parsed.ok) return yield* Effect.fail(parsed.failure)
        sort = parsed.value
        rows = sortRows(rows, sort)
      }
      if (filter !== undefined && filter !== "") rows = rows.filter(row => rowMatches(row, filter))
      return {
        table,
        columns: page.columns,
        rows: rows.map(row => jsonSafe(row) as Record<string, unknown>),
        total,
        limit,
        offset,
        sort,
        filter: filter ?? "",
      }
    })
  )

export const get = (ctx: CliContext, ref: string, table: string, keys: ReadonlyArray<string>) =>
  withSqlTarget(ref, "rows get", session =>
    Effect.gen(function* () {
      const info = yield* describeRequired(session, table)
      if (keyColumns(info).length === 0) {
        return yield* Effect.fail(new CliFailure({ code: "no_primary_key", message: `table '${table}' has no primary key` }))
      }
      const parsed = yield* parseKeys(info, keys)
      const built = buildSelectByKey(session.target.database.engine, table, keyColumns(info), parsed.params)
      if (!built.ok) return yield* Effect.fail(new CliFailure({ code: "usage", message: built.error }))
      const result = yield* session.execute(built.value.sql, built.value.params)
      if (result.rows.length === 0) {
        return yield* Effect.fail(new CliFailure({ code: "not_found", message: `row not found in '${table}'` }))
      }
      return { table, row: result.rows[0] }
    })
  )

export const update = (
  ctx: CliContext,
  ref: string,
  table: string,
  keys: ReadonlyArray<string>,
  setPairs: ReadonlyArray<string>,
  valuesJson: string | undefined,
  valuesFilePath?: string
) =>
  withSqlTarget(ref, "rows update", session =>
    Effect.gen(function* () {
      yield* requireWritable(ctx, session, "rows update")
      const info = yield* describeRequired(session, table)
      if (keyColumns(info).length === 0) {
        return yield* Effect.fail(new CliFailure({ code: "no_primary_key", message: `table '${table}' has no primary key` }))
      }
      const parsedKeys = yield* parseKeys(info, keys)
      const source = yield* loadValueSource(setPairs, valuesJson, valuesFilePath)
      const parsedUpdates = parseUpdateList(info, keyColumns(info), source)
      if (!parsedUpdates.ok) return yield* Effect.fail(parsedUpdates.failure)
      const updates = parsedUpdates.value
      if (updates.length === 0) {
        return yield* Effect.fail(new CliFailure({ code: "no_changes", message: "no columns to update" }))
      }
      const built = buildUpdate(session.target.database.engine, table, {
        setColumns: updates.map(update => update.column),
        setParams: updates.map(update => update.value),
        primaryKey: keyColumns(info),
        keyParams: parsedKeys.params,
      })
      if (!built.ok) return yield* Effect.fail(new CliFailure({ code: "usage", message: built.error }))
      yield* session.execute(built.value.sql, built.value.params)
      return { table, key: parsedKeys.key, updates }
    })
  )

export const insert = (
  ctx: CliContext,
  ref: string,
  table: string,
  valuesJson: string | undefined,
  file: string | undefined
) =>
  withSqlTarget(ref, "rows insert", session =>
    Effect.gen(function* () {
      yield* requireWritable(ctx, session, "rows insert")
      const info = yield* describeRequired(session, table)
      const source = yield* Effect.gen(function* () {
        if (valuesJson !== undefined && file !== undefined) {
          return yield* Effect.fail(new CliFailure({ code: "usage", message: "pass either --values or --file, not both" }))
        }
        if (valuesJson === undefined && file === undefined) {
          return yield* Effect.fail(new CliFailure({ code: "usage", message: "pass --values or --file" }))
        }
        const text = file !== undefined ? yield* readValuesFile(file) : valuesJson!
        const array = parseJsonArray(text, "--values")
        if (array.ok) {
          const rows = normalizeRows(array.value)
          return rows.ok ? rows.value : (yield* Effect.fail(rows.failure))
        }
        const object = parseJsonObject(text, "--values")
        if (!object.ok) return yield* Effect.fail(object.failure)
        const rows = normalizeRows(object.value)
        return rows.ok ? rows.value : (yield* Effect.fail(rows.failure))
      })
      if (source.length === 0) {
        return yield* Effect.fail(new CliFailure({ code: "usage", message: "no values to insert" }))
      }
      const inserted = yield* insertRows(session, info, source)
      return { table, inserted }
    })
  )

export const duplicate = (
  ctx: CliContext,
  ref: string,
  table: string,
  keys: ReadonlyArray<string>,
  setPairs: ReadonlyArray<string>,
  valuesJson: string | undefined,
  valuesFilePath?: string
) =>
  withSqlTarget(ref, "rows duplicate", session =>
    Effect.gen(function* () {
      yield* requireWritable(ctx, session, "rows duplicate")
      const info = yield* describeRequired(session, table)
      if (keyColumns(info).length === 0) {
        return yield* Effect.fail(new CliFailure({ code: "no_primary_key", message: `table '${table}' has no primary key` }))
      }
      const parsedKeys = yield* parseKeys(info, keys)
      const built = buildSelectByKey(session.target.database.engine, table, keyColumns(info), parsedKeys.params)
      if (!built.ok) return yield* Effect.fail(new CliFailure({ code: "usage", message: built.error }))
      const existing = yield* session.execute(built.value.sql, built.value.params)
      if (existing.rows.length === 0) {
        return yield* Effect.fail(new CliFailure({ code: "not_found", message: `row not found in '${table}'` }))
      }
      const original = existing.rows[0] as Record<string, unknown>
      const draft: Record<string, unknown> = insertDraft(info.columns, keyColumns(info), original)
      const updateSource = yield* loadValueSource(setPairs, valuesJson, valuesFilePath)
      const parsedUpdates = parseUpdateList(info, keyColumns(info), updateSource)
      if (!parsedUpdates.ok) return yield* Effect.fail(parsedUpdates.failure)
      for (const update of parsedUpdates.value) draft[update.column] = update.value
      const entries = Object.entries(draft).filter(([, value]) => value !== undefined)
      if (entries.length === 0) {
        return yield* Effect.fail(new CliFailure({ code: "usage", message: "nothing to insert" }))
      }
      const columns = entries.map(([column]) => column)
      const params = entries.map(([, value]) => value)
      const sql = insertStatement(session.target.database.engine, info.name, columns)
      yield* session.execute(sql, params)
      return { table, inserted: 1, sourceKey: parsedKeys.key }
    })
  )

export const remove = (
  ctx: CliContext,
  ref: string,
  table: string,
  keys: ReadonlyArray<string>,
  yes: boolean
) =>
  withSqlTarget(ref, "rows delete", session =>
    Effect.gen(function* () {
      yield* requireWritable(ctx, session, "rows delete")
      const info = yield* describeRequired(session, table)
      if (keyColumns(info).length === 0) {
        return yield* Effect.fail(new CliFailure({ code: "no_primary_key", message: `table '${table}' has no primary key` }))
      }
      if (!yes) {
        return yield* Effect.fail(new CliFailure({ code: "confirmation_required", message: "refusing to delete rows without --yes" }))
      }
      const parsedKeys = yield* parseKeys(info, keys)
      const built = buildDelete(session.target.database.engine, table, keyColumns(info), parsedKeys.params)
      if (!built.ok) return yield* Effect.fail(new CliFailure({ code: "usage", message: built.error }))
      yield* session.execute(built.value.sql, built.value.params)
      return { table, deleted: 1, key: parsedKeys.key }
    })
  )