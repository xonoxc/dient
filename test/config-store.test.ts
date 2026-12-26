import { describe, expect, test } from "bun:test"
import { Context, Effect, Layer, Result, Scope } from "effect"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ConfigStore, ConfigError, type ConfigStoreService } from "@/config"
import type { ProjectId, DatabaseId, ConnectionId } from "@/domain"

const freshDb = () => join(mkdtempSync(join(tmpdir(), "dient-")), "config.db")

const run = async <A>(file: string, fn: Effect.Effect<A, any, ConfigStore>): Promise<A> =>
  Effect.runPromise(Effect.provide(fn, ConfigStore.layer(file)))

describe("Projects CRUD", () => {
  test("createProject returns Project with generated ID", async () => {
    const project = await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        return yield* store.createProject({ name: "my-app" })
      })
    )
    expect(project.name).toBe("my-app")
    expect(typeof project.id).toBe("string")
    expect(project.id.length).toBeGreaterThan(0)
  })

  test("listProjects returns all stored projects", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        yield* store.createProject({ name: "alpha" })
        yield* store.createProject({ name: "beta" })
        const list = yield* store.listProjects()
        expect(list.length).toBe(2)
        expect(list.map(p => p.name).sort()).toEqual(["alpha", "beta"])
      })
    )
  })

  test("listProjects returns empty array when no projects", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const list = yield* store.listProjects()
        expect(list.length).toBe(0)
      })
    )
  })

  test("updateProject persists changes", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const { id } = yield* store.createProject({ name: "old-name" })
        const updated = yield* store.updateProject(id, "new-name")
        expect(updated.name).toBe("new-name")
        expect(updated.id).toBe(id)
        const list = yield* store.listProjects()
        expect(list.find(p => p.id === id)?.name).toBe("new-name")
      })
    )
  })

  test("deleteProject cascades to databases and connections", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const project = yield* store.createProject({ name: "p" })
        const db = yield* store.createDatabase({ projectId: project.id, name: "db1", engine: "postgres" })
        yield* store.createConnection({ databaseId: db.id, host: "localhost" })
        yield* store.deleteProject(project.id)
        expect((yield* store.listProjects()).length).toBe(0)
        expect((yield* store.listDatabases(project.id)).length).toBe(0)
        expect((yield* store.listConnections(db.id)).length).toBe(0)
      })
    )
  })
})

describe("Databases CRUD", () => {
  test("createDatabase returns Database with generated ID", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const project = yield* store.createProject({ name: "p" })
        const db = yield* store.createDatabase({ projectId: project.id, name: "prod", engine: "postgres" })
        expect(db.name).toBe("prod")
        expect(db.engine).toBe("postgres")
        expect(db.projectId).toBe(project.id)
      })
    )
  })

  test("listDatabases scoped to project", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const p1 = yield* store.createProject({ name: "p1" })
        const p2 = yield* store.createProject({ name: "p2" })
        yield* store.createDatabase({ projectId: p1.id, name: "a", engine: "postgres" })
        yield* store.createDatabase({ projectId: p1.id, name: "b", engine: "mysql" })
        yield* store.createDatabase({ projectId: p2.id, name: "c", engine: "sqlite" })
        expect((yield* store.listDatabases(p1.id)).length).toBe(2)
        const list2 = yield* store.listDatabases(p2.id)
        expect(list2.length).toBe(1)
        expect(list2[0]?.name).toBe("c")
      })
    )
  })

  test("deleteDatabase cascades to connections", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const project = yield* store.createProject({ name: "p" })
        const db = yield* store.createDatabase({ projectId: project.id, name: "db", engine: "sqlite" })
        yield* store.createConnection({ databaseId: db.id, filename: "/tmp/d.db" })
        yield* store.deleteDatabase(db.id)
        expect((yield* store.listConnections(db.id)).length).toBe(0)
      })
    )
  })
})

describe("Connections CRUD", () => {
  test("createConnection returns Connection with generated ID", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const project = yield* store.createProject({ name: "p" })
        const db = yield* store.createDatabase({ projectId: project.id, name: "db", engine: "postgres" })
        const conn = yield* store.createConnection({ databaseId: db.id, host: "localhost", port: 5432, user: "admin" })
        expect(conn.databaseId).toBe(db.id)
        expect(conn.host).toBe("localhost")
        expect(conn.port).toBe(5432)
        expect(conn.user).toBe("admin")
      })
    )
  })

  test("createConnection with optional fields omitted", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const project = yield* store.createProject({ name: "p" })
        const db = yield* store.createDatabase({ projectId: project.id, name: "db", engine: "sqlite" })
        const conn = yield* store.createConnection({ databaseId: db.id, filename: "/tmp/d.db" })
        expect(conn.filename).toBe("/tmp/d.db")
        expect(conn.host).toBeUndefined()
        expect(conn.port).toBeUndefined()
      })
    )
  })

  test("createConnection persists Redis TLS and db index", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const project = yield* store.createProject({ name: "p" })
        const db = yield* store.createDatabase({ projectId: project.id, name: "cache", engine: "redis" })
        const conn = yield* store.createConnection({
          databaseId: db.id,
          host: "cache",
          port: 6380,
          defaultDatabase: "2",
          tls: true,
        })
        expect(conn.tls).toBe(true)
        expect(conn.defaultDatabase).toBe("2")
        const [listed] = yield* store.listConnections(db.id)
        expect(listed?.tls).toBe(true)
      })
    )
  })

  test("listConnections scoped to database", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const project = yield* store.createProject({ name: "p" })
        const db1 = yield* store.createDatabase({ projectId: project.id, name: "d1", engine: "postgres" })
        const db2 = yield* store.createDatabase({ projectId: project.id, name: "d2", engine: "mysql" })
        yield* store.createConnection({ databaseId: db1.id, host: "h1" })
        yield* store.createConnection({ databaseId: db1.id, host: "h2" })
        yield* store.createConnection({ databaseId: db2.id, host: "h3" })
        expect((yield* store.listConnections(db1.id)).length).toBe(2)
        expect((yield* store.listConnections(db2.id)).length).toBe(1)
      })
    )
  })

  test("updateConnection persists changes", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const project = yield* store.createProject({ name: "p" })
        const db = yield* store.createDatabase({ projectId: project.id, name: "db", engine: "postgres" })
        const conn = yield* store.createConnection({ databaseId: db.id, host: "old" })
        const updated = yield* store.updateConnection(conn.id, { host: "new", port: 9999 })
        expect(updated.host).toBe("new")
        expect(updated.port).toBe(9999)
      })
    )
  })

  test("deleteConnection", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const project = yield* store.createProject({ name: "p" })
        const db = yield* store.createDatabase({ projectId: project.id, name: "db", engine: "postgres" })
        const conn = yield* store.createConnection({ databaseId: db.id, host: "x" })
        yield* store.deleteConnection(conn.id)
        expect((yield* store.listConnections(db.id)).length).toBe(0)
      })
    )
  })
})

describe("Connection lookup", () => {
  test("findConnection returns the connection with its parent database", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const p1 = yield* store.createProject({ name: "p1" })
        const p2 = yield* store.createProject({ name: "p2" })
        const db1 = yield* store.createDatabase({ projectId: p1.id, name: "prod", engine: "postgres" })
        const db2 = yield* store.createDatabase({ projectId: p2.id, name: "cache", engine: "redis" })
        yield* store.createConnection({ databaseId: db1.id, host: "other" })
        const conn = yield* store.createConnection({ databaseId: db2.id, host: "cache-host", port: 6380, tls: true })
        const found = yield* store.findConnection(conn.id)
        expect(found.connection).toEqual(conn)
        expect(found.database).toEqual(db2)
      })
    )
  })

  test("findConnection fails with ConfigError when the id is unknown", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const outcome = yield* Effect.result(store.findConnection("no-such-id" as ConnectionId))
        expect(Result.isFailure(outcome)).toBe(true)
        if (Result.isFailure(outcome)) {
          expect(outcome.failure).toBeInstanceOf(ConfigError)
          expect(outcome.failure.message).toBe("no connection with id no-such-id")
        }
      })
    )
  })
})

describe("Settings", () => {
  test("listSettings returns an empty array when no settings exist", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        expect(yield* store.listSettings()).toEqual([])
      })
    )
  })

  test("listSettings returns settings sorted by key", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        yield* store.setSetting("theme.mode", "dark")
        yield* store.setSetting("pageSize", "100")
        yield* store.setSetting("session.last", "{}")
        expect(yield* store.listSettings()).toEqual([
          { key: "pageSize", value: "100" },
          { key: "session.last", value: "{}" },
          { key: "theme.mode", value: "dark" },
        ])
      })
    )
  })

  test("listSettings reflects set updates and deletes", async () => {
    await run(
      freshDb(),
      Effect.gen(function* () {
        const store = yield* ConfigStore
        yield* store.setSetting("a", "1")
        yield* store.setSetting("b", "2")
        yield* store.setSetting("a", "updated")
        expect(yield* store.listSettings()).toEqual([
          { key: "a", value: "updated" },
          { key: "b", value: "2" },
        ])
        yield* store.deleteSetting("a")
        expect(yield* store.listSettings()).toEqual([{ key: "b", value: "2" }])
      })
    )
  })
})

describe("Filesystem", () => {
  test("handles missing parent directory (creates it)", async () => {
    const dir = freshDb()
    const deep = join(dir, "..", "nested", "deeper", "config.db")
    await run(
      deep,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        const project = yield* store.createProject({ name: "deep" })
        expect(project.name).toBe("deep")
        expect((yield* store.listProjects()).length).toBe(1)
      })
    )
  })
})

describe("App control store", () => {
  test("publishes, lists, and removes app sessions", async () => {
    const file = freshDb()
    await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        yield* store.publishAppSession({
          sessionId: "session-a",
          pid: 1234,
          screen: "explorer",
          snapshot: { screen: "explorer", explorer: { focus: "grid" } },
        })
        const session = yield* store.getAppSession("session-a")
        expect(session?.sessionId).toBe("session-a")
        expect(session?.screen).toBe("explorer")
        expect(session?.snapshot).toEqual({ screen: "explorer", explorer: { focus: "grid" } })

        yield* store.publishAppSession({
          sessionId: "session-a",
          pid: 1234,
          screen: "settings",
          snapshot: { screen: "settings" },
        })
        const latest = yield* store.getLatestAppSession()
        expect(latest?.screen).toBe("settings")
        expect((yield* store.listAppSessions()).map(entry => entry.sessionId)).toEqual(["session-a"])

        yield* store.removeAppSession("session-a")
        expect(yield* store.getAppSession("session-a")).toBeNull()
        expect(yield* store.listAppSessions()).toEqual([])
      })
    )
  })

  test("enqueues, polls, completes, and scopes app commands per session", async () => {
    const file = freshDb()
    await run(
      file,
      Effect.gen(function* () {
        const store = yield* ConfigStore
        yield* store.publishAppSession({
          sessionId: "session-a",
          pid: 1,
          screen: "explorer",
          snapshot: {},
        })
        yield* store.publishAppSession({
          sessionId: "session-b",
          pid: 2,
          screen: "settings",
          snapshot: {},
        })
        const command = yield* store.enqueueAppCommand({
          sessionId: "session-a",
          action: "explorer.focus",
          args: { panel: "grid" },
        })
        expect(command.status).toBe("pending")
        expect(command.args).toEqual({ panel: "grid" })
        expect((yield* store.listPendingAppCommands("session-b"))).toEqual([])
        expect((yield* store.listPendingAppCommands("session-a")).map(item => item.id)).toEqual([command.id])

        yield* store.completeAppCommand(command.id, { status: "done", result: { panel: "grid" } })
        const completed = yield* store.getAppCommand(command.id)
        expect(completed?.status).toBe("done")
        expect(completed?.result).toEqual({ panel: "grid" })
        expect(completed?.completedAt).not.toBeNull()
        expect(yield* store.listPendingAppCommands("session-a")).toEqual([])

        const failed = yield* store.enqueueAppCommand({
          sessionId: "session-a",
          action: "explorer.nope",
          args: {},
        })
        yield* store.completeAppCommand(failed.id, { status: "failed", error: "unknown action" })
        const failedRecord = yield* store.getAppCommand(failed.id)
        expect(failedRecord?.status).toBe("failed")
        expect(failedRecord?.error).toBe("unknown action")

        /* Removing the session cascades its commands. */
        yield* store.removeAppSession("session-a")
        expect(yield* store.getAppCommand(failed.id)).toBeNull()
      })
    )
  })

  test("app-control writes and local edits do not look like external config changes", async () => {
    const file = freshDb()
    await Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make()
        const context = yield* Scope.provide(Layer.build(ConfigStore.layer(file)), scope)
        const store = Context.get(context, ConfigStore)

        let second: ConfigStoreService | null = null
        const scope2 = yield* Scope.make()
        const context2 = yield* Scope.provide(Layer.build(ConfigStore.layer(file)), scope2)
        second = Context.get(context2, ConfigStore)

        yield* store.createProject({ name: "one" })
        const start = yield* store.getChangeMarker()

        /* Local business writes and app-control heartbeat/commands stay invisible. */
        yield* store.createProject({ name: "local" })
        yield* store.publishAppSession({
          sessionId: "session-a",
          pid: 1,
          screen: "explorer",
          snapshot: { screen: "explorer" },
        })
        const afterLocal = yield* store.getChangeMarker()
        expect(afterLocal.configVersion).toBe(start.configVersion)

        /* Another process's business write is visible. */
        yield* second.createProject({ name: "external" })
        const afterExternal = yield* store.getChangeMarker()
        expect(afterExternal.configVersion).toBeGreaterThan(afterLocal.configVersion)
      })
    )
  })
})
