/**
 * Test seam for the `rabbit` CLI group: a recording in-memory
 * `RabbitMqDriverService` plus config seeding helpers. The real
 * `ConfigStore`/`ConnectionManager` are still exercised by `runCli`, so these
 * tests cover resolution, guards, and lifecycle without any network.
 */
import { Effect, Layer } from "effect"
import { ConfigStore, type ConfigError, type ConfigStoreService } from "@/config"
import type { Connection, Database, Project } from "@/domain"
import type { ActiveConnection } from "@/drivers/types"
import { QueryError } from "@/drivers/types"
import {
  RabbitMqDriver,
  type RabbitBinding,
  type RabbitConsumer,
  type RabbitExchange,
  type RabbitMessage,
  type RabbitMqDriverService,
  type RabbitQueue,
} from "@/rabbitmq/driver"

export interface RabbitCall {
  readonly method: string
  readonly args: ReadonlyArray<unknown>
}

export interface FakeRabbitOptions {
  readonly queues?: ReadonlyArray<RabbitQueue>
  readonly exchanges?: ReadonlyArray<RabbitExchange>
  readonly bindings?: ReadonlyArray<RabbitBinding>
  readonly consumers?: ReadonlyArray<RabbitConsumer>
  readonly messages?: ReadonlyArray<RabbitMessage>
  readonly taken?: RabbitMessage | null
  readonly moved?: { readonly moved: boolean; readonly message?: RabbitMessage }
  readonly routed?: boolean
  readonly failWith?: QueryError
}

export interface FakeRabbit {
  readonly layer: Layer.Layer<RabbitMqDriver>
  readonly calls: Array<RabbitCall>
}

const handle = (): ActiveConnection =>
  ({ id: "rabbit-handle", engine: "rabbitmq", _client: null, _scope: null }) as unknown as ActiveConnection

/** Build a fake driver layer that records every method invocation. */
export const makeFakeRabbit = (options: FakeRabbitOptions = {}): FakeRabbit => {
  const calls: Array<RabbitCall> = []
  const record = (method: string, args: ReadonlyArray<unknown>) => {
    calls.push({ method, args })
  }
  const fail = <A>(): Effect.Effect<A, QueryError> =>
    options.failWith === undefined ? Effect.die("unreachable") : Effect.fail(options.failWith)

  const service: RabbitMqDriverService = {
    connect: config => {
      record("connect", [config])
      return Effect.succeed(handle())
    },
    listQueues: conn => {
      record("listQueues", [conn])
      return options.failWith === undefined ? Effect.succeed(options.queues ?? []) : fail()
    },
    listExchanges: conn => {
      record("listExchanges", [conn])
      return options.failWith === undefined ? Effect.succeed(options.exchanges ?? []) : fail()
    },
    listBindings: conn => {
      record("listBindings", [conn])
      return options.failWith === undefined ? Effect.succeed(options.bindings ?? []) : fail()
    },
    listConsumers: conn => {
      record("listConsumers", [conn])
      return options.failWith === undefined ? Effect.succeed(options.consumers ?? []) : fail()
    },
    peekMessages: (conn, queue, count) => {
      record("peekMessages", [conn, queue, count])
      return options.failWith === undefined ? Effect.succeed(options.messages ?? []) : fail()
    },
    takeMessage: (conn, queue) => {
      record("takeMessage", [conn, queue])
      return options.failWith === undefined ? Effect.succeed(options.taken ?? null) : fail()
    },
    moveMessage: (conn, from, to) => {
      record("moveMessage", [conn, from, to])
      return options.failWith === undefined
        ? Effect.succeed(options.moved ?? { moved: false })
        : fail()
    },
    declareQueue: (conn, name, declareOptions) => {
      record("declareQueue", [conn, name, declareOptions])
      return options.failWith === undefined ? Effect.void : fail()
    },
    deleteQueue: (conn, name) => {
      record("deleteQueue", [conn, name])
      return options.failWith === undefined ? Effect.void : fail()
    },
    purgeQueue: (conn, name) => {
      record("purgeQueue", [conn, name])
      return options.failWith === undefined ? Effect.void : fail()
    },
    declareExchange: (conn, name, type, declareOptions) => {
      record("declareExchange", [conn, name, type, declareOptions])
      return options.failWith === undefined ? Effect.void : fail()
    },
    deleteExchange: (conn, name) => {
      record("deleteExchange", [conn, name])
      return options.failWith === undefined ? Effect.void : fail()
    },
    publish: (conn, exchange, routingKey, payload, properties) => {
      record("publish", [conn, exchange, routingKey, payload, properties])
      return options.failWith === undefined ? Effect.succeed(options.routed ?? true) : fail()
    },
    bindQueue: (conn, exchange, queue, routingKey, args) => {
      record("bindQueue", [conn, exchange, queue, routingKey, args])
      return options.failWith === undefined ? Effect.void : fail()
    },
    unbindQueue: (conn, binding) => {
      record("unbindQueue", [conn, binding])
      return options.failWith === undefined ? Effect.void : fail()
    },
    disconnect: conn => {
      record("disconnect", [conn])
      return Effect.void
    },
    isConnected: conn => {
      record("isConnected", [conn])
      return Effect.succeed(true)
    },
  }

  return { layer: Layer.succeed(RabbitMqDriver, service), calls }
}

export interface SeededRabbit {
  readonly project: Project
  readonly database: Database
  readonly connection: Connection
}

const seedWithStore = <A>(
  configPath: string,
  use: (store: ConfigStoreService) => Effect.Effect<A, ConfigError>
): Promise<A> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* ConfigStore
      return yield* use(store)
    }).pipe(Effect.provide(ConfigStore.layer(configPath)))
  )

export const seedRabbitConnection = (
  configPath: string,
  options: {
    readonly project?: string
    readonly database?: string
    readonly host?: string
    readonly port?: number
    readonly user?: string
    readonly password?: string
    readonly vhost?: string
    readonly readOnly?: boolean
  } = {}
): Promise<SeededRabbit> =>
  seedWithStore(configPath, store =>
    Effect.gen(function* () {
      const project = yield* store.createProject({ name: options.project ?? "rabbit-demo" })
      const database = yield* store.createDatabase({
        projectId: project.id,
        name: options.database ?? "broker",
        engine: "rabbitmq",
      })
      const connection = yield* store.createConnection({
        databaseId: database.id,
        host: options.host ?? "rabbit.local",
        port: options.port ?? 15672,
        user: options.user ?? "guest",
        password: options.password ?? "guest",
        defaultDatabase: options.vhost ?? "/",
        readOnly: options.readOnly,
      })
      return { project, database, connection }
    })
  )

export const seedSqliteConnection = (configPath: string): Promise<SeededRabbit> =>
  seedWithStore(configPath, store =>
    Effect.gen(function* () {
      const project = yield* store.createProject({ name: "sql-demo" })
      const database = yield* store.createDatabase({
        projectId: project.id,
        name: "main",
        engine: "sqlite",
      })
      const connection = yield* store.createConnection({
        databaseId: database.id,
        filename: ":memory:",
      })
      return { project, database, connection }
    })
  )
