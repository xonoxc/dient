import { Effect } from "effect"
import { CliInput, type CliInputService } from "../input"
import { readFileSync } from "node:fs"
import { parseCsv, insertStatement } from "@/export/format"
import { CliFailure } from "../errors"
import type { CliContext } from "../context"
import { withSqlTarget } from "./sql"

const readText = (path: string): Effect.Effect<string, CliFailure> =>
  Effect.try({
    try: () => readFileSync(path, "utf8"),
    catch: (error: unknown) =>
      new CliFailure({ code: "io", message: `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}` }),
  })

const readStdin = (): Effect.Effect<string, CliFailure, CliInputService> =>
  Effect.gen(function* () {
    return yield* (yield* CliInput).readStdin
  })

export const run = (
  ctx: CliContext,
  ref: string,
  table: string,
  file: string
) =>
  withSqlTarget(ref, "import", session =>
    Effect.gen(function* () {
      if (ctx.readOnly || session.target.connection.readOnly === true) {
        return yield* Effect.fail(new CliFailure({ code: "read_only", message: "read-only — import is disabled" }))
      }
      const info = yield* session.describe(table).pipe(
        Effect.flatMap(option =>
          option._tag === "None"
            ? Effect.fail(new CliFailure({ code: "not_found", message: `table '${table}' not found` }))
            : Effect.succeed(option.value)
        )
      )
      const text = yield* Effect.gen(function* () {
        if (file === "-") return yield* readStdin()
        return yield* readText(file)
      })
      const parsed = parseCsv(text)
      if (parsed === null || parsed.rows.length === 0) {
        return yield* Effect.fail(new CliFailure({ code: "empty", message: "no data rows" }))
      }
      const unknown = parsed.columns.filter(column => !info.columns.some(columnInfo => columnInfo.name === column))
      if (unknown.length > 0) {
        return yield* Effect.fail(
          new CliFailure({ code: "usage", message: `unknown column(s): ${unknown.join(", ")}` })
        )
      }
      const sql = insertStatement(session.target.database.engine, table, parsed.columns)
      for (const row of parsed.rows) {
        const params = parsed.columns.map(column => (row[column] === "" ? null : row[column]))
        yield* session.execute(sql, params)
      }
      return { table, inserted: parsed.rows.length, columns: parsed.columns }
    })
  )
