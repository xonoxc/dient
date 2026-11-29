/**
 * Config-store additions: per-connection guards, query history, key/value
 * settings, and opt-in password encryption at the storage boundary.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Result } from "effect"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ConfigStore, type ConfigStoreService } from "@/config"
import { isSealedSecret, openSecret } from "@/config/secrets"
import { resolveConnectionConfig } from "@/connection/config"

const freshDb = () => join(mkdtempSync(join(tmpdir(), "dient-")), "config.db")

const run = async <A>(file: string, fn: Effect.Effect<A, any, ConfigStore>): Promise<A> =>
  Effect.runPromise(Effect.provide(fn, ConfigStore.layer(file)))

const seedConnection = (store: ConfigStoreService) =>
  Effect.gen(function* () {
    const project = yield* store.createProject({ name: "demo" })
    const database = yield* store.createDatabase({ projectId: project.id, name: "main", engine: "postgres" })
    return yield* store.createConnection({
      databaseId: database.id,
      host: "localhost",
      user: "app",
      password: "hunter2",
    })
  })

let previousPassphrase: string | undefined
afterEach(() => {
  if (previousPassphrase === undefined) delete process.env.DIENT_MASTER_PASSPHRASE
  else process.env.DIENT_MASTER_PASSPHRASE = previousPassphrase
})

describe("connection guards", () => {
  test("readOnly and queryTimeoutMs round trip", async () => {
    const file = freshDb()
    const connection = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const created = yield* seedConnection(store)
        return yield* store.updateConnection(created.id, { readOnly: true, queryTimeoutMs: 1500 })
      })
    )
    expect(connection.readOnly).toBe(true)
    expect(connection.queryTimeoutMs).toBe(1500)

    const listed = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        return (yield* store.listConnections((yield* store.findConnection(connection.id)).database.id))[0]!
      })
    )
    expect(listed.readOnly).toBe(true)
    expect(listed.queryTimeoutMs).toBe(1500)
  })

  test("TLS file paths and the verification flag round trip", async () => {
    const file = freshDb()
    const connection = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const created = yield* seedConnection(store)
        return yield* store.updateConnection(created.id, {
          tls: true,
          tlsCa: "/etc/ssl/ca.pem",
          tlsCert: "/etc/ssl/client.pem",
          tlsKey: "/etc/ssl/client.key",
          tlsRejectUnauthorized: false,
        })
      })
    )
    expect(connection).toMatchObject({
      tls: true,
      tlsCa: "/etc/ssl/ca.pem",
      tlsCert: "/etc/ssl/client.pem",
      tlsKey: "/etc/ssl/client.key",
      tlsRejectUnauthorized: false,
    })

    const resolved = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const found = yield* store.findConnection(connection.id)
        return yield* resolveConnectionConfig(found.database, found.connection)
      })
    )
    expect(resolved).toMatchObject({
      engine: "postgres",
      tls: true,
      tlsCa: "/etc/ssl/ca.pem",
      tlsCert: "/etc/ssl/client.pem",
      tlsKey: "/etc/ssl/client.key",
      tlsRejectUnauthorized: false,
    })
  })

  test("omitting the guard leaves it undefined", async () => {
    const connection = await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        return yield* seedConnection(store)
      })
    )
    expect(connection.readOnly).toBeUndefined()
    expect(connection.queryTimeoutMs).toBeUndefined()
  })
})

describe("query history", () => {
  test("appends newest first and can be cleared", async () => {
    const file = freshDb()
    const connectionId = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const connection = yield* seedConnection(store)
        yield* store.appendQueryHistory(connection.id, "select 1", 3)
        yield* store.appendQueryHistory(connection.id, "select 2")
        return connection.id
      })
    )

    const history = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        return yield* store.listQueryHistory(connectionId)
      })
    )
    expect(history.map(entry => entry.sql)).toEqual(["select 2", "select 1"])
    expect(history[1]!.durationMs).toBe(3)
    expect(history[0]!.durationMs).toBeNull()

    const remaining = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        yield* store.clearQueryHistory(connectionId)
        return yield* store.listQueryHistory(connectionId)
      })
    )
    expect(remaining).toEqual([])
  })

  test("history is per connection and capped", async () => {
    const file = freshDb()
    await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const project = yield* store.createProject({ name: "demo" })
        const database = yield* store.createDatabase({ projectId: project.id, name: "main", engine: "sqlite" })
        const one = yield* store.createConnection({ databaseId: database.id, filename: "/tmp/a.db" })
        const two = yield* store.createConnection({ databaseId: database.id, filename: "/tmp/b.db" })
        for (let index = 0; index < 205; index++) {
          yield* store.appendQueryHistory(one.id, `select ${index}`)
        }
        yield* store.appendQueryHistory(two.id, "select other")
      })
    )

    const { one, two } = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const project = (yield* store.listProjects())[0]!
        const database = (yield* store.listDatabases(project.id))[0]!
        const [one, two] = yield* store.listConnections(database.id)
        return { one: one!, two: two! }
      })
    )
    const oneHistory = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        return yield* store.listQueryHistory(one.id, 250)
      })
    )
    expect(oneHistory).toHaveLength(200)
    expect(oneHistory[0]!.sql).toBe("select 204")

    const twoHistory = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        return yield* store.listQueryHistory(two.id)
      })
    )
    expect(twoHistory.map(entry => entry.sql)).toEqual(["select other"])
  })

  test("deleting a connection cascades its history", async () => {
    const file = freshDb()
    const connectionId = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const connection = yield* seedConnection(store)
        yield* store.appendQueryHistory(connection.id, "select 1")
        yield* store.deleteConnection(connection.id)
        return connection.id
      })
    )
    const history = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        return yield* store.listQueryHistory(connectionId)
      })
    )
    expect(history).toEqual([])
  })
})

describe("settings", () => {
  test("get/set/delete round trip and upsert", async () => {
    const file = freshDb()
    await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        expect(yield* store.getSetting("pageSize")).toBeUndefined()
        yield* store.setSetting("pageSize", "100")
        expect(yield* store.getSetting("pageSize")).toBe("100")
        yield* store.setSetting("pageSize", "250")
        expect(yield* store.getSetting("pageSize")).toBe("250")
        yield* store.deleteSetting("pageSize")
        expect(yield* store.getSetting("pageSize")).toBeUndefined()
      })
    )
  })
})

describe("password encryption", () => {
  test("without a passphrase passwords stay plaintext", async () => {
    delete process.env.DIENT_MASTER_PASSPHRASE
    const connection = await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        return yield* seedConnection(store)
      })
    )
    expect(connection.password).toBe("hunter2")
  })

  test("with a passphrase the stored value is sealed and opens with the same passphrase", async () => {
    previousPassphrase = process.env.DIENT_MASTER_PASSPHRASE
    process.env.DIENT_MASTER_PASSPHRASE = "master-key"
    const connection = await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        return yield* seedConnection(store)
      })
    )
    expect(connection.password).toBeDefined()
    expect(isSealedSecret(connection.password!)).toBe(true)
    expect(openSecret(connection.password!, "master-key")).toBe("hunter2")
  })

  test("re-saving a sealed password does not double-encrypt it", async () => {
    previousPassphrase = process.env.DIENT_MASTER_PASSPHRASE
    process.env.DIENT_MASTER_PASSPHRASE = "master-key"
    const file = freshDb()
    const once = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        return yield* seedConnection(store)
      })
    )
    const twice = await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        return yield* store.updateConnection(once.id, { password: once.password })
      })
    )
    expect(twice.password).toBe(once.password)
  })
})
