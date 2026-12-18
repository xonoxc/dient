/**
 * Reference resolution and connection lifecycle shared by every data command.
 *
 * Resolution order: exact connection id, then case-insensitive label or
 * database name. Zero matches is not_found; more than one is
 * ambiguous_reference so the agent can disambiguate with an id.
 */
import { Effect } from "effect"
import { ConfigStore, ConfigError } from "@/config"
import { connectionLabel } from "@/connection/config"
import type { ActiveConnection } from "@/drivers/types"
import { ConnectionError } from "@/drivers/types"
import type { Connection, ConnectionId, Database } from "@/domain"
import { ConnectionManager } from "@/connection/connection-manager"
import { CliFailure } from "./errors"
import type { CliContext } from "./context"

export interface ConnectionTarget {
  readonly connection: Connection
  readonly database: Database
}

export const resolveConnectionRef = (ref: string): Effect.Effect<ConnectionTarget, CliFailure, ConfigStore> =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const projects = yield* store.listProjects()

    const all: Array<{ connection: Connection; database: Database }> = []
    for (const project of projects) {
      const databases = yield* store.listDatabases(project.id)
      for (const database of databases) {
        const connections = yield* store.listConnections(database.id)
        for (const connection of connections) all.push({ connection, database })
      }
    }

    const exact = all.find(entry => entry.connection.id === ref)
    if (exact) return exact

    const wanted = ref.toLowerCase()
    const matches = all.filter(
      entry =>
        connectionLabel(entry.connection).toLowerCase() === wanted ||
        entry.database.name.toLowerCase() === wanted
    )

    if (matches.length === 0) {
      return yield* Effect.fail(
        new CliFailure({
          code: "not_found",
          message: `connection '${ref}' not found`,
          hint: "run `dient connections list`",
        })
      )
    }
    if (matches.length > 1) {
      const list = matches
        .map(entry => `${entry.connection.id}:${connectionLabel(entry.connection)}`)
        .join(", ")
      return yield* Effect.fail(
        new CliFailure({
          code: "ambiguous_reference",
          message: `multiple connections match '${ref}': ${list}`,
          hint: "use the connection id",
        })
      )
    }
    return matches[0]!
  }).pipe(Effect.mapError((error: ConfigError | CliFailure): CliFailure =>
      error instanceof CliFailure ? error : new CliFailure({ code: "config", message: error.message, cause: error })
    ))

/** Open a connection, run, and always disconnect (best effort). */
export const withActiveConnection = (connectionId: ConnectionId) => <A, E>(
  use: (handle: ActiveConnection) => Effect.Effect<A, E, ConnectionManager>
): Effect.Effect<A, E | CliFailure, ConnectionManager> =>
  Effect.gen(function* () {
    const manager = yield* ConnectionManager
    const handle = yield* manager.connect(connectionId).pipe(
      Effect.mapError((error: ConnectionError | ConfigError): CliFailure =>
        error instanceof ConnectionError
          ? new CliFailure({ code: "connection", message: error.message, cause: error })
          : new CliFailure({ code: "config", message: error.message, cause: error })
      )
    )
    return yield* use(handle).pipe(
      Effect.onExit(exit =>
        manager.disconnect(connectionId).pipe(Effect.orElseSucceed(() => undefined), Effect.asVoid)
      )
    )
  })

export const ensureSqlEngine = (database: Database, command: string): Effect.Effect<void, CliFailure> =>
  database.engine === "redis" || database.engine === "rabbitmq"
    ? Effect.fail(
        new CliFailure({
          code: "unsupported",
          message: `${command} is not supported on a ${database.engine} connection`,
        })
      )
    : Effect.void

/** Connection-level read-only guard, used by every data write. */
export const assertConnectionWritable = (
  ctx: CliContext,
  connection: Connection,
  action: string
): Effect.Effect<void, CliFailure> =>
  connection.readOnly === true
    ? Effect.fail(
        new CliFailure({ code: "read_only", message: `read-only connection — ${action} is disabled` })
      )
    : Effect.void
