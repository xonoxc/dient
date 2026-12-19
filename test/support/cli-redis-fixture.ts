/**
 * Shared helpers for the CLI Redis tests: a fake RedisDriver layer keyed by
 * the real service tag, plus config-store seeding for redis/SQL connections.
 */
import { Effect, Layer } from "effect"
import { ConfigStore } from "@/config"
import { RedisDriver, type RedisDriverService } from "@/drivers/redis"
import { QueryError, type ActiveConnection } from "@/drivers/types"
import { freshSqliteDataFile } from "./services-fixture"

export type RedisHandler = (command: string, args: ReadonlyArray<string | number>) => unknown

export interface RecordedRedisCommand {
  readonly command: string
  readonly args: ReadonlyArray<string | number>
}

export interface FakeRedisDriver {
  readonly layer: Layer.Layer<RedisDriver>
  readonly service: RedisDriverService
  readonly commands: Array<RecordedRedisCommand>
  readonly connects: Array<string>
  readonly disconnects: Array<string>
  /** Driver commands excluding the metadata reads `describeKey` issues. */
  readonly mutations: () => Array<RecordedRedisCommand>
  readonly isActive: () => boolean
}

const METADATA_COMMANDS = new Set(["TYPE", "TTL", "MEMORY", "OBJECT", "STRLEN", "HLEN", "LLEN", "SCARD", "ZCARD", "XLEN"])

export const makeFakeRedisDriver = (handler: RedisHandler): FakeRedisDriver => {
  const commands: Array<RecordedRedisCommand> = []
  const connects: Array<string> = []
  const disconnects: Array<string> = []
  let active = false

  const service: RedisDriverService = {
    connect: () =>
      Effect.sync(() => {
        connects.push("connect")
        active = true
        const conn = {
          id: `redis-fake-${connects.length}`,
          engine: "redis",
          _client: null,
          _scope: null,
        } as unknown as ActiveConnection
        return conn
      }),
    command: (_conn, command, args = []) =>
      Effect.try({
        try: () => {
          commands.push({ command, args: [...args] })
          return handler(command, args)
        },
        catch: cause =>
          cause instanceof QueryError
            ? cause
            : new QueryError({
                engine: "redis",
                message: cause instanceof Error ? cause.message : String(cause),
                cause,
              }),
      }),
    disconnect: conn =>
      Effect.sync(() => {
        disconnects.push(conn.id)
        active = false
      }),
    isConnected: () => Effect.succeed(active),
  }

  return {
    layer: Layer.succeed(RedisDriver, service),
    service,
    commands,
    connects,
    disconnects,
    mutations: () => commands.filter(entry => !METADATA_COMMANDS.has(entry.command)),
    isActive: () => active,
  }
}

export interface DescribeOptions {
  readonly ttl?: number
  readonly size?: number | null
  readonly encoding?: string | null
  readonly length?: number | null
  readonly rest?: RedisHandler
  readonly fallback?: RedisHandler
}

const lengthCommandFor = (type: string): string | null => {
  switch (type) {
    case "string":
      return "STRLEN"
    case "hash":
      return "HLEN"
    case "list":
      return "LLEN"
    case "set":
      return "SCARD"
    case "zset":
      return "ZCARD"
    case "stream":
      return "XLEN"
    default:
      return null
  }
}

/**
 * Handler for one key of a given type: answers the metadata calls `describeKey`
 * makes and delegates anything else to `rest` (or `fallback`).
 */
export const describeHandler = (type: string, options: DescribeOptions = {}): RedisHandler => {
  const lengthCommand = lengthCommandFor(type)
  return (command, args) => {
    if (command === "TYPE") return type
    if (command === "TTL") return options.ttl ?? -1
    if (command === "MEMORY") return options.size ?? 64
    if (command === "OBJECT") return options.encoding ?? "listpack"
    if (lengthCommand !== null && command === lengthCommand) return options.length ?? 1
    if (options.rest) return options.rest(command, args)
    if (options.fallback) return options.fallback(command, args)
    throw new Error(`unexpected Redis command ${command} ${args.join(" ")}`)
  }
}

export interface SeededCliConnection {
  readonly projectId: string
  readonly databaseId: string
  readonly connectionId: string
}

/** Seed a project → database → connection chain in a temp config DB. */
export const seedCliConnection = async (
  configPath: string,
  options: {
    readonly engine?: "redis" | "sqlite"
    readonly readOnly?: boolean
    readonly database?: string
    readonly host?: string
    readonly port?: number
    readonly defaultDatabase?: string
    readonly filename?: string
  } = {}
): Promise<SeededCliConnection> => {
  const engine = options.engine ?? "redis"
  const program = Effect.gen(function* () {
    const store = yield* ConfigStore
    const project = yield* store.createProject({ name: "demo" })
    const database = yield* store.createDatabase({
      projectId: project.id,
      name: options.database ?? "main",
      engine,
    })
    const connection = yield* store.createConnection(
      engine === "redis"
        ? {
            databaseId: database.id,
            host: options.host ?? "localhost",
            port: options.port ?? 6379,
            defaultDatabase: options.defaultDatabase ?? "0",
            ...(options.readOnly === undefined ? {} : { readOnly: options.readOnly }),
          }
        : {
            databaseId: database.id,
            filename: options.filename ?? freshSqliteDataFile(),
            ...(options.readOnly === undefined ? {} : { readOnly: options.readOnly }),
          }
    )
    return { projectId: project.id, databaseId: database.id, connectionId: connection.id }
  })
  return Effect.runPromise(program.pipe(Effect.provide(ConfigStore.layer(configPath))))
}
