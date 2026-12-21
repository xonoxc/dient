import { layer as ReactivityLayer } from "effect/reactivity/Reactivity"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import type { SqliteConnectionConfig } from "@/domain"
import type { ActiveConnection, ColumnInfo, DriverService, QueryResult } from "@/drivers/types"
import { ConnectionError, QueryError } from "@/drivers/types"
import { describeError } from "@/errors/describe"

const ENGINE = "sqlite" as const

/**
 * Open a SQLite connection. The engine is a local file, so the only required
 * setting is `filename`; in-memory databases work when passing `":memory:"`.
 *
 * Unlike the network drivers, `SqliteClient.make` never fails on its own — an
 * unwritable path throws inside the client — so we map the catch-all directly
 * to `ConnectionError`.
 */
export const connectSqlite = (
  config: SqliteConnectionConfig
): Effect.Effect<ActiveConnection, ConnectionError, Scope.Scope> =>
  Effect.gen(function* () {
    const scope = yield* Scope.make()
    const client = yield* SqliteClient.make({ filename: config.filename }).pipe(
      Scope.provide(scope),
      Effect.provide(ReactivityLayer),
      /* `SqliteClient.make` opens the file lazily in v4, so run a probe to
         surface an unwritable path (or any other constructor throw) at
         connect time. `catchCause` folds every cause — fail or die — into the
         typed `ConnectionError`. The busy timeout lets the TUI and an agent
         CLI access the same SQLite data file at once instead of failing on
         short lock contention. */
      Effect.flatMap(client =>
        Effect.gen(function* () {
          yield* client.unsafe("PRAGMA busy_timeout = 5000")
          yield* client.unsafe("SELECT 1")
          return client
        })
      ),
      Effect.catchCause(cause =>
        Effect.fail(
          new ConnectionError({
            engine: ENGINE,
            message: describeError(cause),
            cause,
          })
        )
      )
    )
    return { id: crypto.randomUUID(), engine: ENGINE, _client: client, _scope: scope }
  })

export const querySqlite = (
  conn: ActiveConnection,
  sql: string,
  params?: ReadonlyArray<unknown>
): Effect.Effect<QueryResult, QueryError> =>
  Effect.gen(function* () {
    const rows = yield* (conn._client as SqliteClient.SqliteClient).unsafe<Record<string, unknown>>(sql, params).pipe(
      Effect.mapError(
        cause =>
          new QueryError({
            engine: ENGINE,
            message: describeError(cause),
            cause,
          })
      )
    )
    return toQueryResult(rows)
  })

export const disconnectSqlite = (conn: ActiveConnection): Effect.Effect<void> =>
  Scope.close(conn._scope as Scope.Closeable, Exit.void)

export const isConnectedSqlite = (conn: ActiveConnection): Effect.Effect<boolean> =>
  querySqlite(conn, "SELECT 1 AS one", []).pipe(
    Effect.as(true),
    Effect.catchCause(() => Effect.succeed(false))
  )

const toQueryResult = (rows: ReadonlyArray<Record<string, unknown>>): QueryResult => {
  const columns: ReadonlyArray<ColumnInfo> =
    rows.length > 0
      ? Object.keys(rows[0]!).map(name => ({
          name,
        }))
      : []
  return { columns, rows }
}

export class SqliteDriver extends Context.Service<SqliteDriver, DriverService<SqliteConnectionConfig>>()(
  "SqliteDriver"
) {}

export namespace SqliteDriver {
  export const layer: Layer.Layer<SqliteDriver> = Layer.succeed(SqliteDriver, {
    connect: connectSqlite,
    query: querySqlite,
    disconnect: disconnectSqlite,
    isConnected: isConnectedSqlite,
  })
}
