import { Context, Data, Effect, Layer } from "effect"
import { Schema as S } from "effect"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { layer as ReactivityLayer } from "effect/reactivity/Reactivity"
import { mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import {
  type ConnectionId,
  ConnectionSchema,
  type DatabaseId,
  DatabaseSchema,
  type ProjectId,
  ProjectSchema,
} from "@/domain"
import type { Connection, Database, Engine as EngineType, Project } from "@/domain"
import { runMigrations } from "@/config/migrations"
import { sealIfEnabled } from "@/config/secrets"
import { describeError } from "@/errors/describe"

/**
 * Persists projects, databases, and connections in a SQLite file
 * (`~/.dient/config.db` by default).
 */
export class ConfigError extends Data.TaggedError("ConfigError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

/** Create inputs mirror the domain; update inputs make every field optional for patching. */
export interface CreateProjectInput {
  readonly name: string
}

export interface CreateDatabaseInput {
  readonly projectId: ProjectId
  readonly name: string
  readonly engine: EngineType
}

export interface UpdateDatabaseInput {
  readonly name?: string
  readonly engine?: EngineType
  readonly projectId?: ProjectId
}

export interface CreateConnectionInput {
  readonly databaseId: DatabaseId
  readonly host?: string
  readonly port?: number
  readonly user?: string
  readonly password?: string
  readonly filename?: string
  readonly defaultDatabase?: string
  readonly tls?: boolean
  readonly tlsCa?: string
  readonly tlsCert?: string
  readonly tlsKey?: string
  readonly tlsRejectUnauthorized?: boolean
  readonly readOnly?: boolean
  readonly queryTimeoutMs?: number
}

export interface UpdateConnectionInput {
  readonly host?: string
  readonly port?: number
  readonly user?: string
  readonly password?: string
  readonly filename?: string
  readonly defaultDatabase?: string
  readonly tls?: boolean
  readonly tlsCa?: string
  readonly tlsCert?: string
  readonly tlsKey?: string
  readonly tlsRejectUnauthorized?: boolean
  readonly readOnly?: boolean
  readonly queryTimeoutMs?: number
}

export interface QueryHistoryEntry {
  readonly id: number
  readonly connectionId: ConnectionId
  readonly sql: string
  readonly executedAt: string
  readonly durationMs: number | null
}

export interface ActivityEntry {
  readonly id: number
  readonly kind: string
  readonly action: string
  readonly connectionId: ConnectionId | null
  readonly databaseId: DatabaseId | null
  readonly detail: string | null
  readonly createdAt: string
}

export interface RecordActivityInput {
  readonly kind: string
  readonly action: string
  readonly connectionId?: ConnectionId
  readonly databaseId?: DatabaseId
  readonly detail?: string
}

export interface ConfigChangeMarker {
  /** SQLite `PRAGMA data_version`, which only changes for commits made by
      other connections (this TUI's own writes leave it alone). */
  readonly dataVersion: number
  /** Highest activity-log id, used to find CLI data operations. */
  readonly activityId: number
  /** Business-table mutation counter minus this store instance's own local
      mutations. App-control session/command writes never touch this counter. */
  readonly configVersion: number
}

export interface AppSessionRecord {
  readonly sessionId: string
  readonly pid: number
  readonly startedAt: string
  readonly updatedAt: string
  readonly screen: string | null
  readonly snapshot: Record<string, unknown>
}

export interface PublishAppSessionInput {
  readonly sessionId: string
  readonly pid: number
  readonly screen: string | null
  readonly snapshot: Record<string, unknown>
}

export type AppCommandStatus = "pending" | "done" | "failed"

export interface AppCommandRecord {
  readonly id: number
  readonly sessionId: string
  readonly action: string
  readonly args: Record<string, unknown>
  readonly status: AppCommandStatus
  readonly result: unknown
  readonly error: string | null
  readonly createdAt: string
  readonly completedAt: string | null
}

export interface EnqueueAppCommandInput {
  readonly sessionId: string
  readonly action: string
  readonly args: Record<string, unknown>
}

export interface CompleteAppCommandInput {
  readonly status: "done" | "failed"
  readonly result?: unknown
  readonly error?: string
}

export interface ConfigStoreService {
  readonly createProject: (input: CreateProjectInput) => Effect.Effect<Project, ConfigError>
  readonly listProjects: () => Effect.Effect<ReadonlyArray<Project>, ConfigError>
  readonly updateProject: (id: ProjectId, name: string) => Effect.Effect<Project, ConfigError>
  readonly deleteProject: (id: ProjectId) => Effect.Effect<void, ConfigError>

  readonly createDatabase: (input: CreateDatabaseInput) => Effect.Effect<Database, ConfigError>
  readonly listDatabases: (projectId: ProjectId) => Effect.Effect<ReadonlyArray<Database>, ConfigError>
  readonly updateDatabase: (id: DatabaseId, input: UpdateDatabaseInput) => Effect.Effect<Database, ConfigError>
  readonly deleteDatabase: (id: DatabaseId) => Effect.Effect<void, ConfigError>

  readonly createConnection: (input: CreateConnectionInput) => Effect.Effect<Connection, ConfigError>
  readonly listConnections: (databaseId: DatabaseId) => Effect.Effect<ReadonlyArray<Connection>, ConfigError>
  readonly updateConnection: (id: ConnectionId, input: UpdateConnectionInput) => Effect.Effect<Connection, ConfigError>
  readonly deleteConnection: (id: ConnectionId) => Effect.Effect<void, ConfigError>
  readonly findConnection: (
    id: ConnectionId
  ) => Effect.Effect<{ readonly connection: Connection; readonly database: Database }, ConfigError>

  /** Most recent first; `limit` defaults to 50. */
  readonly listQueryHistory: (
    connectionId: ConnectionId,
    limit?: number
  ) => Effect.Effect<ReadonlyArray<QueryHistoryEntry>, ConfigError>
  readonly appendQueryHistory: (
    connectionId: ConnectionId,
    sql: string,
    durationMs?: number
  ) => Effect.Effect<void, ConfigError>
  readonly clearQueryHistory: (connectionId: ConnectionId) => Effect.Effect<void, ConfigError>

  /** Cheap polling snapshot for watching changes made by other processes. */
  readonly getChangeMarker: () => Effect.Effect<ConfigChangeMarker, ConfigError>
  readonly recordActivity: (input: RecordActivityInput) => Effect.Effect<void, ConfigError>
  readonly listActivityAfter: (
    afterId: number,
    limit?: number
  ) => Effect.Effect<ReadonlyArray<ActivityEntry>, ConfigError>

  readonly getSetting: (key: string) => Effect.Effect<string | undefined, ConfigError>
  readonly listSettings: () => Effect.Effect<
    ReadonlyArray<{ readonly key: string; readonly value: string }>,
    ConfigError
  >
  readonly setSetting: (key: string, value: string) => Effect.Effect<void, ConfigError>
  readonly deleteSetting: (key: string) => Effect.Effect<void, ConfigError>

  /** Publish/refresh a running TUI session snapshot. */
  readonly publishAppSession: (input: PublishAppSessionInput) => Effect.Effect<void, ConfigError>
  readonly getAppSession: (sessionId: string) => Effect.Effect<AppSessionRecord | null, ConfigError>
  /** Sessions ordered by most recent heartbeat; defaults to the last 15s. */
  readonly listAppSessions: (maxAgeMs?: number) => Effect.Effect<ReadonlyArray<AppSessionRecord>, ConfigError>
  readonly getLatestAppSession: (maxAgeMs?: number) => Effect.Effect<AppSessionRecord | null, ConfigError>
  readonly removeAppSession: (sessionId: string) => Effect.Effect<void, ConfigError>

  readonly enqueueAppCommand: (input: EnqueueAppCommandInput) => Effect.Effect<AppCommandRecord, ConfigError>
  readonly getAppCommand: (id: number) => Effect.Effect<AppCommandRecord | null, ConfigError>
  readonly listPendingAppCommands: (
    sessionId: string,
    limit?: number
  ) => Effect.Effect<ReadonlyArray<AppCommandRecord>, ConfigError>
  readonly completeAppCommand: (id: number, input: CompleteAppCommandInput) => Effect.Effect<void, ConfigError>
}

export class ConfigStore extends Context.Service<ConfigStore, ConfigStoreService>()("ConfigStore") {}

export namespace ConfigStore {
  /**
   * Builds the store at `filepath` (default `~/.dient/config.db`), creating the
   * directory and running pending migrations.
   */
  export const layer = (filepath?: string): Layer.Layer<ConfigStore, never, never> =>
    Layer.effectContext(
      Effect.gen(function* () {
        const path = filepath ?? join(homedir(), ".dient", "config.db")

        yield* Effect.sync(() => mkdirSync(dirname(path), { recursive: true }))

        const sql = yield* SqliteClient.make({
          filename: path,
          transformQueryNames: camelToSnake,
          transformResultNames: snakeToCamel,
        }).pipe(Effect.orDie)

        /* The TUI and CLI run as separate processes against the same config
           file. WAL lets readers and a writer work concurrently, and the busy
           timeout retries short write contention instead of failing. */
        yield* sql`PRAGMA busy_timeout = 5000`.pipe(Effect.orDie)
        yield* sql`PRAGMA journal_mode = WAL`.pipe(Effect.orDie)

        yield* runMigrations(sql).pipe(Effect.orDie)

        return Context.make(ConfigStore, makeConfigStore(sql))
      })
    ).pipe(Layer.provide(ReactivityLayer))
}

const camelToSnake = (s: string) => s.replace(/[A-Z]/g, match => "_" + match.toLowerCase())
const snakeToCamel = (s: string) => s.replace(/_([a-z])/g, (_match, c: string) => c.toUpperCase())

/* Drops undefined-valued keys so omitted optional fields are not persisted as NULL. */
const compact = (obj: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined))

const newId = <T extends string>(): Effect.Effect<T> => Effect.sync(() => crypto.randomUUID() as T)

/* SQLite returns NULL for unwritten columns; the domain schemas expect undefined. */
const decodeRow =
  <A, I>(schema: S.Codec<A, I>) =>
  (row: Record<string, unknown>) =>
    S.decodeSync(schema)(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v ?? undefined])) as I)

/* Map every driver/parse failure into a single ConfigError, carrying the cause. */
const onError = <A>(effect: Effect.Effect<A, unknown>): Effect.Effect<A, ConfigError> =>
  Effect.mapError(effect, cause =>
    cause instanceof ConfigError
      ? cause
      : new ConfigError({
          message: describeError(cause),
          cause,
        })
  )

const decodeProject = decodeRow(ProjectSchema)
const decodeDatabase = decodeRow(DatabaseSchema)
/* SQLite has no boolean type and returns flags as 0/1; fold them before decode. */
const decodeConnection = (row: Record<string, unknown>): Connection => {
  const bool = (value: unknown): unknown =>
    value === 1 || value === true ? true : value === 0 || value === false ? false : value
  return decodeRow(ConnectionSchema)({
    ...row,
    tls: bool(row.tls),
    tlsRejectUnauthorized: bool(row.tlsRejectUnauthorized),
    readOnly: bool(row.readOnly),
  })
}

/* Passwords are sealed at write time when DIENT_MASTER_PASSPHRASE is set; an
   already-sealed value is passed through, so editing a connection twice does
   not double-encrypt it. */
const connectionFields = (input: Record<string, unknown>): Record<string, unknown> => {
  const fields = compact(input)
  if (typeof fields.password === "string") fields.password = sealIfEnabled(fields.password)
  return fields
}

const makeConfigStore = (sql: SqliteClient.SqliteClient): ConfigStoreService => {
  /* Every logical business mutation increments config_state, and this store
     remembers its own increments. getChangeMarker subtracts them, which makes
     local edits invisible to external-sync polling while another process's
     writes still move the effective counter. */
  let localConfigVersion = 0
  const bumpConfigVersion = (): Effect.Effect<void, unknown> =>
    sql`UPDATE config_state SET value = value + 1 WHERE key = 'business_mutations'`.pipe(
      Effect.tap(() => Effect.sync(() => { localConfigVersion += 1 }))
    )

  return {
  createProject: ({ name }) =>
    onError(
      Effect.gen(function* () {
        const id = yield* newId<ProjectId>()
        const project: Project = { id, name }
        yield* sql`INSERT INTO projects ${sql.insert(project)}`
        yield* bumpConfigVersion()
        return project
      })
    ),

  listProjects: () =>
    onError(
      Effect.gen(function* () {
        const rows = yield* sql`SELECT id, name FROM projects ORDER BY name`
        return rows.map(decodeProject)
      })
    ),

  updateProject: (id, name) =>
    onError(
      Effect.gen(function* () {
        yield* sql`UPDATE projects SET ${sql.update({ name })} WHERE id = ${id}`
        yield* bumpConfigVersion()
        return { id, name } as Project
      })
    ),

  deleteProject: id =>
    onError(
      Effect.gen(function* () {
        /* Foreign-key cascade removes this project's databases and connections. */
        yield* sql`DELETE FROM projects WHERE id = ${id}`
        yield* bumpConfigVersion()
      })
    ),

  createDatabase: input =>
    onError(
      Effect.gen(function* () {
        const id = yield* newId<DatabaseId>()
        const database: Database = { id, ...input }
        yield* sql`INSERT INTO databases ${sql.insert(database)}`
        yield* bumpConfigVersion()
        return database
      })
    ),

  listDatabases: projectId =>
    onError(
      Effect.gen(function* () {
        const rows =
          yield* sql`SELECT id, project_id, name, engine FROM databases WHERE project_id = ${projectId} ORDER BY name`
        return rows.map(decodeDatabase)
      })
    ),

  updateDatabase: (id, input) =>
    onError(
      Effect.gen(function* () {
        /* Skip the UPDATE when nothing changed; always return the stored row. */
        if (Object.keys(input).length > 0) {
          yield* sql`UPDATE databases SET ${sql.update(compact(input as Record<string, unknown>))} WHERE id = ${id}`
          yield* bumpConfigVersion()
        }
        const rows = yield* sql`SELECT id, project_id, name, engine FROM databases WHERE id = ${id}`
        return decodeDatabase(rows[0]!)
      })
    ),

  deleteDatabase: id =>
    onError(
      Effect.gen(function* () {
        /* Cascade removes this database's connections as well. */
        yield* sql`DELETE FROM databases WHERE id = ${id}`
        yield* bumpConfigVersion()
      })
    ),

  createConnection: input =>
    onError(
      Effect.gen(function* () {
        const id = yield* newId<ConnectionId>()
        const fields: Record<string, unknown> = {
          id,
          ...connectionFields(input as unknown as Record<string, unknown>),
        }
        yield* sql`INSERT INTO connections ${sql.insert(fields)}`
        yield* bumpConfigVersion()
        return decodeConnection(fields)
      })
    ),

  listConnections: databaseId =>
    onError(
      Effect.gen(function* () {
        const rows =
          yield* sql`SELECT id, database_id, host, port, user, password, filename, default_database, tls, tls_ca, tls_cert, tls_key, tls_reject_unauthorized, read_only, query_timeout_ms FROM connections WHERE database_id = ${databaseId}`
        return rows.map(decodeConnection)
      })
    ),

  updateConnection: (id, input) =>
    onError(
      Effect.gen(function* () {
        const fields = connectionFields(input as Record<string, unknown>)
        if (Object.keys(fields).length > 0) {
          yield* sql`UPDATE connections SET ${sql.update(fields)} WHERE id = ${id}`
          yield* bumpConfigVersion()
        }
        const rows =
          yield* sql`SELECT id, database_id, host, port, user, password, filename, default_database, tls, tls_ca, tls_cert, tls_key, tls_reject_unauthorized, read_only, query_timeout_ms FROM connections WHERE id = ${id}`
        return decodeConnection(rows[0]!)
      })
    ),

  deleteConnection: id =>
    onError(
      Effect.gen(function* () {
        yield* sql`DELETE FROM connections WHERE id = ${id}`
        yield* bumpConfigVersion()
      })
    ),

  findConnection: id =>
    onError(
      Effect.gen(function* () {
        /* One indexed join instead of walking every project/database/connection:
           the db_ aliases keep the database columns apart from the connection's
           own id/database_id, and transformResultNames camelCases them. */
        const rows = yield* sql`
          SELECT c.id, c.database_id, c.host, c.port, c.user, c.password, c.filename, c.default_database, c.tls,
                 c.tls_ca, c.tls_cert, c.tls_key, c.tls_reject_unauthorized,
                 c.read_only, c.query_timeout_ms,
                 d.id AS db_id, d.project_id AS db_project_id, d.name AS db_name, d.engine AS db_engine
          FROM connections c JOIN databases d ON d.id = c.database_id
          WHERE c.id = ${id}
        `
        const row = rows[0]
        if (!row) return yield* Effect.fail(new ConfigError({ message: `no connection with id ${id}` }))
        const { dbId, dbProjectId, dbName, dbEngine, ...connectionFields } = row
        return {
          connection: decodeConnection(connectionFields),
          database: decodeDatabase({ id: dbId, projectId: dbProjectId, name: dbName, engine: dbEngine }),
        }
      })
    ),

  listQueryHistory: (connectionId, limit = 50) =>
    onError(
      Effect.gen(function* () {
        const rows = yield* sql`
          SELECT id, connection_id, sql, executed_at, duration_ms
          FROM query_history
          WHERE connection_id = ${connectionId}
          ORDER BY id DESC
          LIMIT ${limit}
        `
        return rows.map(row => ({
          id: row.id as number,
          connectionId: row.connectionId as ConnectionId,
          sql: row.sql as string,
          executedAt: row.executedAt as string,
          durationMs: (row.durationMs as number | null | undefined) ?? null,
        }))
      })
    ),

  appendQueryHistory: (connectionId, text, durationMs) =>
    onError(
      Effect.gen(function* () {
        /* Keep the history bounded per connection: a long session should not
           grow the config database without limit. */
        yield* sql`INSERT INTO query_history ${sql.insert({
          connectionId,
          sql: text,
          executedAt: new Date().toISOString(),
          durationMs: durationMs ?? null,
        })}`
        yield* sql`
          DELETE FROM query_history
          WHERE connection_id = ${connectionId}
            AND id NOT IN (
              SELECT id FROM query_history WHERE connection_id = ${connectionId} ORDER BY id DESC LIMIT 200
            )
        `
        yield* bumpConfigVersion()
      })
    ),

  clearQueryHistory: connectionId =>
    onError(
      Effect.gen(function* () {
        yield* sql`DELETE FROM query_history WHERE connection_id = ${connectionId}`
        yield* bumpConfigVersion()
      })
    ),

  getChangeMarker: () =>
    onError(
      Effect.gen(function* () {
        const versionRows = yield* sql`PRAGMA data_version`
        const activityRows = yield* sql`SELECT COALESCE(MAX(id), 0) AS activity_id FROM activity_log`
        const configRows = yield* sql`SELECT value FROM config_state WHERE key = 'business_mutations'`
        const rawConfigVersion = Number(
          (configRows[0] as { value?: number } | undefined)?.value ?? 0
        )
        return {
          dataVersion: Number((versionRows[0] as { dataVersion?: number } | undefined)?.dataVersion ?? 0),
          activityId: Number((activityRows[0] as { activityId?: number } | undefined)?.activityId ?? 0),
          configVersion: Math.max(0, rawConfigVersion - localConfigVersion),
        }
      })
    ),

  recordActivity: input =>
    onError(
      Effect.gen(function* () {
        yield* sql`INSERT INTO activity_log ${sql.insert({
          kind: input.kind,
          action: input.action,
          connectionId: input.connectionId ?? null,
          databaseId: input.databaseId ?? null,
          detail: input.detail ?? null,
          createdAt: new Date().toISOString(),
        })}`
        /* Keep the feed bounded without letting cleanup race a reader: older
           rows simply fall off once there are more than 1000 newer ones. */
        yield* sql`
          DELETE FROM activity_log
          WHERE id <= (SELECT COALESCE(MAX(id), 0) - 1000 FROM activity_log)
        `
      })
    ),

  listActivityAfter: (afterId, limit = 1000) =>
    onError(
      Effect.gen(function* () {
        const rows = yield* sql`
          SELECT id, kind, action, connection_id, database_id, detail, created_at
          FROM activity_log
          WHERE id > ${afterId}
          ORDER BY id ASC
          LIMIT ${limit}
        `
        return rows.map(row => ({
          id: Number(row.id),
          kind: row.kind as string,
          action: row.action as string,
          connectionId: (row.connectionId as ConnectionId | null | undefined) ?? null,
          databaseId: (row.databaseId as DatabaseId | null | undefined) ?? null,
          detail: (row.detail as string | null | undefined) ?? null,
          createdAt: row.createdAt as string,
        }))
      })
    ),

  getSetting: key =>
    onError(
      Effect.gen(function* () {
        const rows = yield* sql`SELECT value FROM settings WHERE key = ${key}`
        return rows[0]?.value as string | undefined
      })
    ),

  listSettings: () =>
    onError(
      Effect.gen(function* () {
        const rows = yield* sql`SELECT key, value FROM settings ORDER BY key`
        return rows.map(row => ({ key: row.key as string, value: row.value as string }))
      })
    ),

  setSetting: (key, value) =>
    onError(
      Effect.gen(function* () {
        yield* sql`INSERT INTO settings ${sql.insert({ key, value })} ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        yield* bumpConfigVersion()
      })
    ),

  deleteSetting: key =>
    onError(
      Effect.gen(function* () {
        yield* sql`DELETE FROM settings WHERE key = ${key}`
        yield* bumpConfigVersion()
      })
    ),

  publishAppSession: input =>
    onError(
      Effect.gen(function* () {
        const now = new Date().toISOString()
        const snapshot = JSON.stringify(input.snapshot)
        yield* sql`
          INSERT INTO app_sessions (session_id, pid, started_at, updated_at, screen, snapshot)
          VALUES (${input.sessionId}, ${input.pid}, ${now}, ${now}, ${input.screen}, ${snapshot})
          ON CONFLICT(session_id) DO UPDATE SET
            pid = excluded.pid,
            updated_at = excluded.updated_at,
            screen = excluded.screen,
            snapshot = excluded.snapshot
        `
      })
    ),

  getAppSession: sessionId =>
    onError(
      Effect.gen(function* () {
        const rows = yield* sql`
          SELECT session_id, pid, started_at, updated_at, screen, snapshot
          FROM app_sessions WHERE session_id = ${sessionId}
        `
        return rows[0] ? decodeAppSessionRow(rows[0]) : null
      })
    ),

  listAppSessions: (maxAgeMs = 15_000) =>
    onError(
      Effect.gen(function* () {
        const rows = yield* sql`
          SELECT session_id, pid, started_at, updated_at, screen, snapshot
          FROM app_sessions ORDER BY updated_at DESC
        `
        const cutoff = maxAgeMs < 0 ? Number.POSITIVE_INFINITY : Date.now() - maxAgeMs
        return rows
          .filter(row => {
            if (maxAgeMs < 0) return true
            const updated = Date.parse(String(row.updatedAt ?? ""))
            return Number.isFinite(updated) && updated >= cutoff
          })
          .map(decodeAppSessionRow)
      })
    ),

  getLatestAppSession: maxAgeMs =>
    onError(
      Effect.gen(function* () {
        const rows = yield* sql`
          SELECT session_id, pid, started_at, updated_at, screen, snapshot
          FROM app_sessions ORDER BY updated_at DESC
        `
        const cutoff = maxAgeMs === undefined ? Date.now() - 15_000 : maxAgeMs < 0 ? Number.POSITIVE_INFINITY : Date.now() - maxAgeMs
        const row = rows.find(candidate => {
          if (maxAgeMs === undefined) {
            const updated = Date.parse(String(candidate.updatedAt ?? ""))
            return Number.isFinite(updated) && updated >= cutoff
          }
          if (maxAgeMs < 0) return true
          const updated = Date.parse(String(candidate.updatedAt ?? ""))
          return Number.isFinite(updated) && updated >= cutoff
        })
        return row ? decodeAppSessionRow(row) : null
      })
    ),

  removeAppSession: sessionId =>
    onError(sql`DELETE FROM app_sessions WHERE session_id = ${sessionId}`),

  enqueueAppCommand: input =>
    onError(
      Effect.gen(function* () {
        const now = new Date().toISOString()
        const rows = yield* sql`
          INSERT INTO app_commands (session_id, action, args, status, created_at)
          VALUES (${input.sessionId}, ${input.action}, ${JSON.stringify(input.args)}, 'pending', ${now})
          RETURNING id
        `
        const id = Number((rows[0] as { id?: number } | undefined)?.id ?? 0)
        const command = yield* sql`
          SELECT id, session_id, action, args, status, result, error, created_at, completed_at
          FROM app_commands WHERE id = ${id}
        `
        return decodeAppCommandRow(command[0]!)
      })
    ),

  getAppCommand: id =>
    onError(
      Effect.gen(function* () {
        const rows = yield* sql`
          SELECT id, session_id, action, args, status, result, error, created_at, completed_at
          FROM app_commands WHERE id = ${id}
        `
        return rows[0] ? decodeAppCommandRow(rows[0]) : null
      })
    ),

  listPendingAppCommands: (sessionId, limit = 20) =>
    onError(
      Effect.gen(function* () {
        const rows = yield* sql`
          SELECT id, session_id, action, args, status, result, error, created_at, completed_at
          FROM app_commands
          WHERE session_id = ${sessionId} AND status = 'pending'
          ORDER BY id ASC LIMIT ${limit}
        `
        return rows.map(decodeAppCommandRow)
      })
    ),

  completeAppCommand: (id, input) =>
    onError(
      Effect.gen(function* () {
        const result = input.result === undefined ? null : JSON.stringify(input.result)
        /* Drop the request arguments once acknowledged: they may contain a
           connection password typed through the CLI. */
        yield* sql`
          UPDATE app_commands
          SET status = ${input.status}, args = '{}', result = ${result}, error = ${input.error ?? null}, completed_at = ${new Date().toISOString()}
          WHERE id = ${id} AND status = 'pending'
        `
      })
    ),
  }
}

const parseJsonObject = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "string" || value.trim() === "") return {}
  try {
    const parsed = JSON.parse(value)
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

const decodeAppSessionRow = (row: Record<string, unknown>): AppSessionRecord => ({
  sessionId: String(row.sessionId ?? ""),
  pid: Number(row.pid ?? 0),
  startedAt: String(row.startedAt ?? ""),
  updatedAt: String(row.updatedAt ?? ""),
  screen: row.screen === null || row.screen === undefined ? null : String(row.screen),
  snapshot: parseJsonObject(row.snapshot),
})

const decodeAppCommandRow = (row: Record<string, unknown>): AppCommandRecord => {
  let parsedResult: unknown = null
  if (typeof row.result === "string" && row.result !== "") {
    try {
      parsedResult = JSON.parse(row.result)
    } catch {
      parsedResult = row.result
    }
  }
  const rawStatus = String(row.status ?? "pending")
  return {
    id: Number(row.id ?? 0),
    sessionId: String(row.sessionId ?? ""),
    action: String(row.action ?? ""),
    args: parseJsonObject(row.args),
    status: rawStatus === "done" || rawStatus === "failed" ? rawStatus : "pending",
    result: parsedResult,
    error: row.error === null || row.error === undefined ? null : String(row.error),
    createdAt: String(row.createdAt ?? ""),
    completedAt: row.completedAt === null || row.completedAt === undefined ? null : String(row.completedAt),
  }
}
