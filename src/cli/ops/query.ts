import { Effect, Option } from "effect"
import { readFileSync } from "node:fs"
import { CliInput } from "../input"
import { isReadOnlySql } from "@/query/console"
import { AGENT_QUERY_ACTION, AGENT_QUERY_KIND, encodeAgentQueryDetail } from "@/query/agent-query"
import { jsonSafe } from "../json"
import { CliFailure } from "../errors"
import type { CliContext } from "../context"
import { withSqlTarget } from "./sql"
import { recordActivity } from "./activity"

export interface QueryResult {
  readonly columns: ReadonlyArray<{ name: string; type?: string }>
  readonly rows: ReadonlyArray<Record<string, unknown>>
  readonly rowCount: number
  readonly durationMs: number
  readonly historyRecorded: boolean
}

const readSource = (
  ctx: CliContext,
  sql: string | undefined,
  file: string | undefined
) =>
  Effect.gen(function* () {
    if (sql !== undefined && file !== undefined) {
      return yield* Effect.fail(
        new CliFailure({ code: "usage", message: "pass either --sql or --file, not both" })
      )
    }
    if (sql === undefined && file === undefined) {
      return yield* Effect.fail(new CliFailure({ code: "usage", message: "pass --sql or --file" }))
    }
    if (file === "-") return yield* (yield* CliInput).readStdin
    if (sql !== undefined) return sql
    const path = file!
    const contents = yield* Effect.try({
      try: () => readFileSync(path, "utf8"),
      catch: (error: unknown) =>
        new CliFailure({ code: "io", message: `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}` }),
    })
    return contents
  })

export const run = (
  ctx: CliContext,
  ref: string,
  sql: string | undefined,
  file: string | undefined,
  noHistory: boolean
) =>
  Effect.gen(function* () {
    const source = yield* readSource(ctx, sql, file)
    const trimmed = source.trim()
    if (trimmed === "") {
      return yield* Effect.fail(new CliFailure({ code: "usage", message: "nothing to run" }))
    }
    return yield* withSqlTarget(ref, "query", session =>
      Effect.gen(function* () {
        if ((ctx.readOnly || session.target.connection.readOnly === true) && !isReadOnlySql(trimmed)) {
          return yield* Effect.fail(
            new CliFailure({ code: "read_only", message: "read-only session — query is disabled for this statement" })
          )
        }
        const timeoutMs = session.target.connection.queryTimeoutMs ?? 0
        const started = performance.now()
        const append = (durationMs: number): Effect.Effect<void> =>
          noHistory
            ? Effect.void
            : session.store
                .appendQueryHistory(session.target.connection.id, trimmed, Math.round(durationMs))
                .pipe(Effect.catchCause(() => Effect.void))

        const attempt = session.execute(trimmed).pipe(
          Effect.catchCause(cause =>
            Effect.gen(function* () {
              yield* append(performance.now() - started)
              return yield* Effect.failCause(cause)
            })
          )
        )
        const limited =
          timeoutMs > 0
            ? attempt.pipe(
                Effect.timeout(timeoutMs),
                Effect.catchTag("TimeoutError", () =>
                  Effect.gen(function* () {
                    yield* append(performance.now() - started)
                    return yield* Effect.fail(
                      new CliFailure({ code: "timeout", message: `query timed out after ${timeoutMs}ms` })
                    )
                  })
                )
              )
            : attempt
        const result = yield* limited
        const duration = performance.now() - started
        yield* append(duration)
        const readOnly = isReadOnlySql(trimmed)
        const columns = result.columns.map(column =>
          column.type === undefined ? { name: column.name } : { name: column.name, type: column.type }
        )
        const rows = jsonSafe(result.rows) as Record<string, unknown>[]
        const historyRecorded = !noHistory
        /* Publish the result alongside the statement so a running TUI can
           show exactly what this invocation returned; a write only needs to
           refresh the open table, while read-only results replace its grid. */
        yield* recordActivity(session.store, {
          kind: AGENT_QUERY_KIND,
          action: AGENT_QUERY_ACTION,
          connectionId: session.target.connection.id,
          databaseId: session.target.database.id,
          detail: encodeAgentQueryDetail({
            sql: trimmed,
            readOnly,
            result: readOnly
              ? {
                  columns,
                  rows,
                  rowCount: rows.length,
                  durationMs: Math.round(duration),
                  historyRecorded,
                }
              : null,
          }),
        })
        return {
          columns,
          rows,
          rowCount: rows.length,
          durationMs: Math.round(duration),
          historyRecorded,
        }
      })
    )
  })