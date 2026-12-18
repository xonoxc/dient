/**
 * `--connect <uri>` support.
 *
 * The CLI accepts a one-line connection string, but the explorer restores its
 * last session from the config store rather than taking a URI directly. This
 * module bridges the two: it parses the URI, makes sure a project ("cli"),
 * database, and connection exist, and points `session.last` at them so the
 * normal restore path opens the connection on launch.
 *
 * Idempotent on purpose — launching with the same URI twice must not pile up
 * duplicate databases. A URI that cannot be parsed fails before the renderer
 * starts, so the user sees a one-line error instead of a half-open TUI.
 */
import { Effect } from "effect"
import type { ConfigStoreService, CreateConnectionInput } from "@/config"
import { parseConnectionString, type ConnectionString } from "@/connection/parse"
import type { ProjectId } from "@/domain"

/** The project every CLI-seeded connection lives in. */
export const CLI_PROJECT_NAME = "cli"

export interface SeededConnection {
  readonly projectId: ProjectId
  readonly connectionId: string
  readonly databaseName: string
}

type ConnectionFields = Partial<Omit<CreateConnectionInput, "databaseId">>

export interface SeedConnectionOptions {
  /** Project to seed into; defaults to `"cli"`. */
  readonly projectName?: string
  /** Point `session.last` at the seeded connection; defaults to true. */
  readonly setSession?: boolean
}

/** The display name a URI seeds: its tail, or a host-based fallback. */
export const seedName = (parsed: ConnectionString): string => {
  if (parsed.engine === "sqlite") return parsed.name || "sqlite"
  if (parsed.engine === "redis" || parsed.engine === "rabbitmq") return parsed.name
  return parsed.name ?? parsed.defaultDatabase ?? parsed.host
}

/** Map a parsed URI onto the connection fields stored in the config DB. */
export const connectionFieldsFromParsed = (parsed: ConnectionString): ConnectionFields => {
  if (parsed.engine === "sqlite") return { filename: parsed.filename }
  if (parsed.engine === "redis") {
    return {
      host: parsed.host,
      port: parsed.port,
      user: parsed.user,
      password: parsed.password,
      defaultDatabase: parsed.defaultDatabase ?? "0",
      ...(parsed.tls ? { tls: true } : {}),
    }
  }
  if (parsed.engine === "rabbitmq") {
    return {
      host: parsed.host,
      port: parsed.port,
      user: parsed.user,
      password: parsed.password,
      defaultDatabase: parsed.defaultDatabase ?? "/",
      ...(parsed.tls ? { tls: true } : {}),
    }
  }
  return {
    host: parsed.host,
    port: parsed.port,
    user: parsed.user,
    password: parsed.password,
    defaultDatabase: parsed.defaultDatabase,
  }
}

export const seedConnectionFromUri = (
  store: ConfigStoreService,
  uri: string,
  options: SeedConnectionOptions = {}
): Effect.Effect<SeededConnection, Error> =>
  Effect.gen(function* () {
    const parsed = parseConnectionString(uri)
    if (!parsed) {
      return yield* Effect.fail(new Error(`could not parse connection string: ${uri}`))
    }

    const projectName = options.projectName ?? CLI_PROJECT_NAME
    const setSession = options.setSession ?? true
    const name = seedName(parsed)

    const projects = yield* store.listProjects()
    const project =
      projects.find(candidate => candidate.name === projectName) ??
      (yield* store.createProject({ name: projectName }))

    const databases = yield* store.listDatabases(project.id)
    const existing = databases.find(database => database.name === name && database.engine === parsed.engine)
    const database =
      existing ?? (yield* store.createDatabase({ projectId: project.id, name, engine: parsed.engine }))

    const connections = yield* store.listConnections(database.id)
    const connection =
      connections[0] ??
      (yield* store.createConnection({ databaseId: database.id, ...connectionFieldsFromParsed(parsed) }))

    if (setSession) {
      yield* store.setSetting(
        "session.last",
        JSON.stringify({ projectId: project.id, connectionId: connection.id })
      )
    }

    return { projectId: project.id, connectionId: connection.id, databaseName: database.name }
  })
