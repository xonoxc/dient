import { Effect, Option } from "effect"
import { writeFileSync } from "node:fs"
import { formatExport, type ExportFormat } from "@/export/format"
import { parseLimit, parseOffset, parseSort } from "../args"
import { jsonSafe } from "../json"
import { CliFailure } from "../errors"
import { withSqlTarget } from "./sql"
import { rowMatches } from "@/table/filter"
import { sortRows } from "@/table/sort"

export interface ExportResult {
  readonly raw?: string
  readonly path?: string
  readonly format: ExportFormat
  readonly rows: number
  readonly bytes: number
}

const pageRows = (
  session: import("./sql").SqlSession,
  table: string,
  limit: number,
  offset: number,
  sortRaw: string | undefined,
  filter: string | undefined
) =>
  Effect.gen(function* () {
    const info = yield* session.describe(table).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new CliFailure({ code: "not_found", message: `table '${table}' not found` })),
          onSome: value => Effect.succeed(value),
        })
      )
    )
    const quoted = `"${table.replace(/"/g, '""')}"`
    const page = yield* session.execute(`SELECT * FROM ${quoted} LIMIT ? OFFSET ?`, [limit, offset])
    let rows: ReadonlyArray<Record<string, unknown>> = page.rows
    let sort: { column: string; dir: "asc" | "desc" } | null = null
    if (sortRaw !== undefined) {
      const parsed = parseSort(sortRaw, info.columns.map(column => column.name))
      if (!parsed.ok) return yield* Effect.fail(parsed.failure)
      sort = parsed.value
      rows = sortRows(rows, sort)
    }
    if (filter !== undefined && filter !== "") rows = rows.filter(row => rowMatches(row, filter))
    return { info, rows: rows.map(row => jsonSafe(row) as Record<string, unknown>), sort }
  })


export const run = (
  ctx: import("../context").CliContext,
  ref: string,
  table: string,
  format: ExportFormat,
  limitRaw: string | undefined,
  offsetRaw: string | undefined,
  sortRaw: string | undefined,
  filter: string | undefined,
  out: string | undefined
) =>
  withSqlTarget(ref, "export", session =>
    Effect.gen(function* () {
      const limit = yield* Effect.gen(function* () {
        const parsed = parseLimit(limitRaw, 200, 1000, "--limit")
        return parsed.ok ? parsed.value : (yield* Effect.fail(parsed.failure))
      })
      const offset = yield* Effect.gen(function* () {
        const parsed = parseOffset(offsetRaw, "--offset")
        return parsed.ok ? parsed.value : (yield* Effect.fail(parsed.failure))
      })
      const { info, rows } = yield* pageRows(session, table, limit, offset, sortRaw, filter)
      if (rows.length === 0) {
        return yield* Effect.fail(new CliFailure({ code: "empty", message: "no rows to export" }))
      }
      const text = formatExport(format, { engine: session.target.database.engine, table, columns: info.columns, rows })
      if (out === undefined || out === "-") return { raw: text, format, rows: rows.length, bytes: Buffer.byteLength(text) }
      writeFileSync(out, text, "utf8")
      return { path: out, format, rows: rows.length, bytes: Buffer.byteLength(text) }
    })
  )