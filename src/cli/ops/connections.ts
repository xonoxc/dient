import { Effect, Option } from "effect"
import { ConfigStore, type ConfigStoreService, type ConfigError } from "@/config"
import { connectionFieldsFromParsed, seedConnectionFromUri, seedName } from "@/connection/seed"
import { parseConnectionString } from "@/connection/parse"
import type { Connection, ConnectionId, Database, Engine, Project } from "@/domain"
import { readFileSync } from "node:fs"
import { describeError } from "@/errors/describe"
import { CliFailure } from "../errors"
import type { CliContext } from "../context"
import { redactConnection, redactUri } from "../redact"
import type { ArgResult } from "../args"
import { ok, fail } from "../args"
import { ConnectionManager } from "@/connection/connection-manager"
import { resolveConnectionRef } from "../resolve"
import { requireWritable, requireYes } from "./util"

export interface ConnectionFieldOptions {
  readonly host?: Option.Option<string>
  readonly port?: Option.Option<number>
  readonly user?: Option.Option<string>
  readonly password?: Option.Option<string>
  readonly filename?: Option.Option<string>
  readonly defaultDatabase?: Option.Option<string>
  readonly tls?: Option.Option<boolean>
  readonly tlsCa?: Option.Option<string>
  readonly tlsCert?: Option.Option<string>
  readonly tlsKey?: Option.Option<string>
  readonly tlsRejectUnauthorized?: Option.Option<boolean>
  readonly readOnly?: Option.Option<boolean>
  readonly queryTimeoutMs?: Option.Option<number>
  readonly passwordFile?: Option.Option<string>
}

export interface ConnectionEntry extends Omit<Connection, "databaseId"> {
  readonly projectId: string
  readonly projectName: string
  readonly databaseId: string
  readonly databaseName: string
  readonly engine: Engine
}

export const fieldsFromConfig = (config: any): ConnectionFieldOptions => ({
  host: config.host,
  port: config.port,
  user: config.user,
  password: config.password,
  filename: config.filename,
  defaultDatabase: config["database-name"],
  tls: config.tls,
  tlsCa: config["tls-ca"],
  tlsCert: config["tls-cert"],
  tlsKey: config["tls-key"],
  tlsRejectUnauthorized: config["tls-reject-unauthorized"],
  readOnly: config["read-only"],
  queryTimeoutMs: config["query-timeout-ms"],
  passwordFile: config["password-file"],
})

const opt = <T>(value: Option.Option<T> | undefined): Option.Option<T> => value ?? Option.none()

const validatePort = (value: number): ArgResult<number> =>
  Number.isInteger(value) && value >= 1 && value <= 65535
    ? ok(0)
    : fail("usage", "--port must be an integer between 1 and 65535")

const validateTimeout = (value: number): ArgResult<number> =>
  Number.isInteger(value) && value > 0
    ? ok(0)
    : fail("usage", "--query-timeout-ms must be a positive integer")

const resolvePasswordFile = (fields: ConnectionFieldOptions): Effect.Effect<ConnectionFieldOptions, CliFailure> =>
  Effect.gen(function* () {
    if (Option.isSome(opt(fields.password)) && Option.isSome(opt(fields.passwordFile))) {
      return yield* Effect.fail(
        new CliFailure({ code: "usage", message: "use either --password or --password-file, not both" })
      )
    }
    const passwordFile = opt(fields.passwordFile)
    if (!Option.isSome(passwordFile)) return fields
    const path = passwordFile.value
    const content = yield* Effect.try({
      try: () => readFileSync(path, "utf8"),
      catch: (error: unknown) =>
        new CliFailure({ code: "io", message: `cannot read password file ${path}: ${describeError(error)}` }),
    })
    return { ...fields, password: Option.some(content.replace(/\n$/, "")), passwordFile: Option.none() }
  })

const toInput = (
  fields: ConnectionFieldOptions,
  databaseId: string,
  includeDatabaseId = true
): Effect.Effect<any, CliFailure> =>
  Effect.gen(function* () {
    const port = fields.port ?? Option.none()
    if (Option.isSome(port)) {
      const checked = validatePort(port.value)
      if (!checked.ok) return yield* Effect.fail(checked.failure)
    }
    const timeout = fields.queryTimeoutMs ?? Option.none()
    if (Option.isSome(timeout)) {
      const checked = validateTimeout(timeout.value)
      if (!checked.ok) return yield* Effect.fail(checked.failure)
    }
    const input: Record<string, unknown> = includeDatabaseId ? { databaseId } : {}
    const put = (value: Option.Option<unknown> | undefined, key: string): void => {
      const normalized = value ?? Option.none()
      if (Option.isSome(normalized)) input[key] = normalized.value
    }
    put(fields.host, "host")
    put(fields.port, "port")
    put(fields.user, "user")
    put(fields.password, "password")
    put(fields.filename, "filename")
    put(fields.defaultDatabase, "defaultDatabase")
    put(fields.tls, "tls")
    put(fields.tlsCa, "tlsCa")
    put(fields.tlsCert, "tlsCert")
    put(fields.tlsKey, "tlsKey")
    put(fields.tlsRejectUnauthorized, "tlsRejectUnauthorized")
    put(fields.readOnly, "readOnly")
    put(fields.queryTimeoutMs, "queryTimeoutMs")
    return input
  })

const hasFields = (fields: ConnectionFieldOptions): boolean =>
  Object.values(fields).some(value => Option.isSome(value ?? Option.none()))

const collectEntries = (store: ConfigStoreService): Effect.Effect<Array<ConnectionEntry>, ConfigError> =>
  Effect.gen(function* () {
    const entries: Array<ConnectionEntry> = []
    const projects = yield* store.listProjects()
    for (const project of projects) {
      const databases = yield* store.listDatabases(project.id)
      for (const database of databases) {
        const connections = yield* store.listConnections(database.id)
        for (const connection of connections) {
          entries.push({ ...connection, projectId: project.id, projectName: project.name, databaseId: database.id, databaseName: database.name, engine: database.engine })
        }
      }
    }
    return entries
  })

const findDatabase = (store: ConfigStoreService, id: string): Effect.Effect<Database | null, ConfigError> =>
  Effect.gen(function* () {
    const projects = yield* store.listProjects()
    for (const project of projects) {
      const databases = yield* store.listDatabases(project.id)
      const found = databases.find(database => database.id === id)
      if (found) return found
    }
    return null
  })

const findProject = (store: ConfigStoreService, ref: string): Effect.Effect<Project | null, ConfigError> =>
  store.listProjects().pipe(
    Effect.map(projects => projects.find(project => project.id === ref || project.name === ref) ?? null)
  )

export const list = (
  ctx: CliContext,
  databaseId: string | undefined,
  projectId: string | undefined
): Effect.Effect<{ connections: ReadonlyArray<ConnectionEntry> }, ConfigError, ConfigStore> =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const entries = yield* collectEntries(store)
    const filtered = entries.filter(
      entry => (databaseId === undefined || entry.databaseId === databaseId) && (projectId === undefined || entry.projectId === projectId)
    )
    return { connections: filtered.map(entry => redactConnection(entry)) }
  })

export const show = (
  ctx: CliContext,
  ref: string
): Effect.Effect<{ connection: Connection; database: Database }, CliFailure | ConfigError, ConfigStore> =>
  Effect.gen(function* () {
    const target = yield* resolveConnectionRef(ref)
    return { connection: redactConnection(target.connection), database: target.database }
  })

export const create = (
  ctx: CliContext,
  databaseId: string,
  fields: ConnectionFieldOptions
): Effect.Effect<{ connection: Connection }, CliFailure | ConfigError, ConfigStore> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "connection create")
    const store = yield* ConfigStore
    if ((yield* findDatabase(store, databaseId)) === null) {
      return yield* Effect.fail(new CliFailure({ code: "not_found", message: `database '${databaseId}' not found` }))
    }
    const resolved = yield* resolvePasswordFile(fields)
    const input = yield* toInput(resolved, databaseId)
    const connection = yield* store.createConnection(input)
    return { connection: redactConnection(connection) }
  })

export const add = (
  ctx: CliContext,
  uri: string,
  name: string | undefined,
  projectRef: string | undefined
): Effect.Effect<
  { projectId: string; databaseId: string; connectionId: string; name: string; engine: Engine; connection: Connection },
  CliFailure | ConfigError,
  ConfigStore
> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "connection add")
    const store = yield* ConfigStore
    const parsed = parseConnectionString(uri)
    if (parsed === null) {
      return yield* Effect.fail(
        new CliFailure({ code: "usage", message: `invalid connection string: ${redactUri(uri)}` })
      )
    }
    if (projectRef === undefined) {
      const seeded = yield* seedConnectionFromUri(store, uri, { setSession: false }).pipe(
        Effect.mapError((error: Error) => new CliFailure({ code: "usage", message: `could not add connection: ${error.message}` }))
      )
      const found = yield* store.findConnection(seeded.connectionId as ConnectionId)
      return {
        projectId: seeded.projectId,
        databaseId: found.database.id,
        connectionId: seeded.connectionId,
        name: found.database.name,
        engine: found.database.engine,
        connection: redactConnection(found.connection),
      }
    }
    const project = yield* findProject(store, projectRef)
    if (project === null) {
      return yield* Effect.fail(new CliFailure({ code: "not_found", message: `project '${projectRef}' not found` }))
    }
    const databaseName = name ?? seedName(parsed)
    const databases = yield* store.listDatabases(project.id)
    let database = databases.find(
      candidate => candidate.name === databaseName && candidate.engine === parsed.engine
    )
    if (database === undefined) {
      database = yield* store.createDatabase({ projectId: project.id, name: databaseName, engine: parsed.engine })
    }
    const connections = yield* store.listConnections(database.id)
    let connection = connections[0]
    if (connection === undefined) {
      connection = yield* store.createConnection({ databaseId: database.id, ...connectionFieldsFromParsed(parsed) })
    }
    return {
      projectId: project.id,
      databaseId: database.id,
      connectionId: connection.id,
      name: database.name,
      engine: database.engine,
      connection: redactConnection(connection),
    }
  })

export const update = (
  ctx: CliContext,
  ref: string,
  fields: ConnectionFieldOptions
): Effect.Effect<{ connection: Connection }, CliFailure | ConfigError, ConfigStore> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "connection update")
    const resolved = yield* resolvePasswordFile(fields)
    if (!hasFields(resolved)) {
      return yield* Effect.fail(new CliFailure({ code: "usage", message: "nothing to update; pass a connection field" }))
    }
    const target = yield* resolveConnectionRef(ref)
    const input = yield* toInput(resolved, target.connection.databaseId, false)
    const store = yield* ConfigStore
    const connection = yield* store.updateConnection(target.connection.id, input)
    return { connection: redactConnection(connection) }
  })

export const remove = (
  ctx: CliContext,
  ref: string,
  yes: boolean
): Effect.Effect<{ deleted: boolean; connectionId: string }, CliFailure | ConfigError, ConfigStore> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "connection delete")
    yield* requireYes(yes, "delete connection")
    const target = yield* resolveConnectionRef(ref)
    const store = yield* ConfigStore
    yield* store.deleteConnection(target.connection.id)
    return { deleted: true, connectionId: target.connection.id }
  })

export const test = (
  ctx: CliContext,
  ref: string
): Effect.Effect<{ reachable: boolean }, CliFailure | ConfigError, ConfigStore | ConnectionManager> =>
  Effect.gen(function* () {
    const target = yield* resolveConnectionRef(ref)
    const manager = yield* ConnectionManager
    const reachable = yield* manager.pingConnection(target.database, target.connection)
    if (!reachable) {
      return yield* Effect.fail(new CliFailure({ code: "connection", message: "connection test failed" }))
    }
    return { reachable: true }
  })

export { resolveConnectionRef }