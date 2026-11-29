import { layer as ReactivityLayer } from "effect/reactivity/Reactivity"
import { PgClient } from "@effect/sql-pg"
import { readFileSync } from "node:fs"
import { Context, Effect, Exit, Layer, Redacted, Scope } from "effect"
import type { PostgresConnectionConfig } from "@/domain"
import type { ActiveConnection, ColumnInfo, DriverService, QueryResult } from "@/drivers/types"
import { ConnectionError, QueryError } from "@/drivers/types"
import { describeError } from "@/errors/describe"
import { buildTlsOptions } from "@/drivers/tls"

const ENGINE = "postgres" as const

/**
 * Open a PostgreSQL connection from a `PostgresConnectionConfig`, returning an
 * opaque `ActiveConnection` handle.
 *
 * The `@effect/sql-pg` constructor requires `Scope` (for the connection pool)
 * and `Reactivity` (for client-side change propagation). We mint our own scope,
 * extend the constructor through it, and hand the scope back inside the handle
 * so `disconnect` can tear the pool down exactly once.
 *
 * Every failure mode — bad host, refused port, bad credentials, unreachable
 * network — surfaces as the same typed `ConnectionError`, so callers never have
 * to inspect driver-specific exceptions.
 */
export const connectPg = (
  config: PostgresConnectionConfig
): Effect.Effect<ActiveConnection, ConnectionError, Scope.Scope> =>
  Effect.gen(function* () {
    const scope = yield* Scope.make()

    /* Read the configured CA/client files before opening the pool, so a bad
       path fails as a connection error instead of a half-open client. */
    const ssl = yield* Effect.try({
      try: () => buildTlsOptions(config, path => readFileSync(path, "utf8")),
      catch: cause => new ConnectionError({ engine: ENGINE, message: describeError(cause), cause }),
    })

    const client = yield* PgClient.make({
      ...(ssl ? { ssl } : {}),
      host: config.host ?? "localhost",
      port: config.port ?? 5432,
      database: config.defaultDatabase ?? "postgres",
      username: config.user ?? "postgres",
      password: config.password === undefined ? undefined : Redacted.make(config.password),
      connectTimeout: "5 seconds",
    }).pipe(
      Scope.provide(scope),
      Effect.provide(ReactivityLayer),
      /* `PgClient.make` creates the pool lazily in v4, so probe the server to
         surface bad hosts, ports, and credentials at connect time. */
      Effect.flatMap(client => client.unsafe("SELECT 1").pipe(Effect.as(client))),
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
    return {
      id: crypto.randomUUID(),
      engine: ENGINE,
      _client: client,
      _scope: scope,
    }
  })

/**
 * Translate `?` positional placeholders into PostgreSQL's `$n` syntax. The
 * rest of the app builds engine-agnostic `?` statements (the MySQL and SQLite
 * drivers consume them natively); `@effect/sql-pg` only understands `$n`, so
 * the rewrite happens here, at the driver boundary. Quotes and comment spans
 * are skipped so a literal `?` inside a string is never rewritten.
 */
export const dollarizeParams = (sql: string): string => {
  let out = ""
  let n = 0
  let single = false
  let double = false
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!
    const next = sql[i + 1]
    if (ch === "-" && next === "-" && !single && !double) {
      single = true
      out += ch
      continue
    }
    if (ch === "\n" && single) {
      single = false
      out += ch
      continue
    }
    if (ch === "'" && !double) {
      single = !single
      out += ch
      continue
    }
    if (ch === '"' && !single) {
      double = !double
      out += ch
      continue
    }
    if (ch === "?" && !single && !double) {
      n += 1
      out += `$${n}`
      continue
    }
    out += ch
  }
  return out
}

/**
 * Run `sql` against a live connection. Parameters are bound positionally via
 * `unsafe` (`?` is rewritten to `$n`), and the engine returns raw rows keyed
 * by column name; column metadata is derived from the keys of the first row.
 */
export const queryPg = (
  conn: ActiveConnection,
  sql: string,
  params?: ReadonlyArray<unknown>
): Effect.Effect<QueryResult, QueryError> =>
  Effect.gen(function* () {
    const statement = params && params.length > 0 ? dollarizeParams(sql) : sql
    const rows = yield* (conn._client as PgClient.PgClient).unsafe<Record<string, unknown>>(statement, params).pipe(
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

export const disconnectPg = (conn: ActiveConnection): Effect.Effect<void> =>
  Scope.close(conn._scope as Scope.Closeable, Exit.void)

/**
 * Probe the connection with `SELECT 1`. Report `false` for any failure instead
 * of raising, so the UI can render a disconnected indicator without wrapping
 * every call in try/catch.
 */
export const isConnectedPg = (conn: ActiveConnection): Effect.Effect<boolean> =>
  queryPg(conn, "SELECT 1", []).pipe(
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

export class PgDriver extends Context.Service<PgDriver, DriverService<PostgresConnectionConfig>>()("PgDriver") {}

export namespace PgDriver {
  export const layer: Layer.Layer<PgDriver> = Layer.succeed(PgDriver, {
    connect: connectPg,
    query: queryPg,
    disconnect: disconnectPg,
    isConnected: isConnectedPg,
  })
}
