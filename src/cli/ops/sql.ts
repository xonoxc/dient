/**
 * Shared SQL session: resolve a connection ref, enforce the SQL-engine
 * precondition, open the connection, and expose describe/execute helpers that
 * always disconnect on exit (best effort).
 */
import { Effect, Option } from "effect"
import { ConfigStore, type ConfigStoreService, ConfigError } from "@/config"
import { SchemaInspector } from "@/inspector"
import type { TableInfo } from "@/inspector/types"
import { ConnectionManager } from "@/connection/connection-manager"
import type { ActiveConnection, QueryResult } from "@/drivers/types"
import { ConnectionError, QueryError } from "@/drivers/types"
import { resolveConnectionRef, ensureSqlEngine, type ConnectionTarget } from "../resolve"
import type { CliInputService } from "../input"
import { CliFailure } from "../errors"
import { recordActivity } from "./activity"

export interface SqlSession {
  readonly target: ConnectionTarget
  readonly handle: ActiveConnection
  readonly store: ConfigStoreService
  readonly execute: (
    sql: string,
    params?: ReadonlyArray<unknown>
  ) => Effect.Effect<QueryResult, CliFailure>
  readonly describe: (table: string) => Effect.Effect<Option.Option<TableInfo>, CliFailure>
  readonly primaryKey: (table: string) => Effect.Effect<ReadonlyArray<string>, CliFailure>
  readonly listTables: () => Effect.Effect<ReadonlyArray<string>, CliFailure>
}

const mapError = (error: unknown): CliFailure => {
  if (error instanceof CliFailure) return error
  if (error instanceof ConnectionError) {
    return new CliFailure({ code: "connection", message: error.message, cause: error })
  }
  if (error instanceof QueryError) {
    return new CliFailure({ code: "query", message: error.message, cause: error })
  }
  if (error instanceof ConfigError) {
    return new CliFailure({ code: "config", message: error.message, cause: error })
  }
  return new CliFailure({ code: "internal", message: String(error) })
}

/* SQL commands that can change data wake a live TUI view. `query` records its
   own richer activity entry (including the SQL and result) in ops/query.ts. */
const SQL_ACTIVITY_COMMANDS: ReadonlySet<string> = new Set([
  "rows insert",
  "rows update",
  "rows duplicate",
  "rows delete",
  "import",
])

export const withSqlTarget = <A, E>(
  ref: string,
  command: string,
  use: (session: SqlSession) => Effect.Effect<A, E | CliFailure, ConnectionManager | SchemaInspector | ConfigStore | CliInputService>
): Effect.Effect<A, E | CliFailure, ConnectionManager | SchemaInspector | ConfigStore | CliInputService> =>
  Effect.gen(function* () {
    const target = yield* resolveConnectionRef(ref)
    yield* ensureSqlEngine(target.database, command)
    const manager = yield* ConnectionManager
    const inspector = yield* SchemaInspector
    const store = yield* ConfigStore
    const handle = yield* manager.connect(target.connection.id).pipe(Effect.mapError(mapError))
    return yield* use({
      target,
      handle,
      store,
      execute: (sql, params) => manager.query(target.connection.id, sql, params).pipe(Effect.mapError(mapError)),
      describe: table => inspector.describeTable(handle, table).pipe(Effect.mapError(mapError)),
      primaryKey: table => inspector.getPrimaryKey(handle, table).pipe(Effect.mapError(mapError)),
      listTables: () => inspector.listTables(handle).pipe(Effect.mapError(mapError)),
    }).pipe(
      Effect.tap(() =>
        SQL_ACTIVITY_COMMANDS.has(command)
          ? recordActivity(store, {
              kind: "sql",
              action: command,
              connectionId: target.connection.id,
              databaseId: target.database.id,
            })
          : Effect.void
      ),
      Effect.onExit(exit =>
        manager.disconnect(target.connection.id).pipe(
          Effect.catchCause(() => Effect.void),
          Effect.asVoid
        )
      )
    )
  })