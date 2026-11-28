/**
 * `--connect <uri>` seeding. The CLI opens a connection by making sure it
 * exists in the config store first; the explorer's normal session restore then
 * lands on it. These tests cover creation, idempotence, and field mapping so a
 * bad URI fails before the TUI starts.
 */
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { seedConnectionFromUri } from "@/connection/seed"
import { freshConfigFile, freshSqliteDataFile, resolveTestServices } from "@test/support/services-fixture"

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect)

describe("seedConnectionFromUri", () => {
  test("creates a cli project, database, and connection for a SQLite path", async () => {
    const services = await resolveTestServices(freshConfigFile())
    const filename = freshSqliteDataFile("users")

    const seeded = await run(seedConnectionFromUri(services.store, filename))

    const projects = await run(services.store.listProjects())
    expect(projects.map(project => project.name)).toEqual(["cli"])

    const databases = await run(services.store.listDatabases(seeded.projectId as never))
    expect(databases).toHaveLength(1)
    expect(databases[0]!.engine).toBe("sqlite")
    expect(databases[0]!.name).toBe("data")

    const connections = await run(services.store.listConnections(databases[0]!.id))
    expect(connections).toHaveLength(1)
    expect(connections[0]!.filename).toBe(filename)

    const last = await run(services.store.getSetting("session.last"))
    expect(last).toBe(
      JSON.stringify({ projectId: seeded.projectId, connectionId: seeded.connectionId })
    )
  })

  test("re-running the same URI reuses the project, database, and connection", async () => {
    const services = await resolveTestServices(freshConfigFile())
    const filename = freshSqliteDataFile("users")

    const first = await run(seedConnectionFromUri(services.store, filename))
    const second = await run(seedConnectionFromUri(services.store, filename))

    expect(second.projectId).toBe(first.projectId)
    expect(second.connectionId).toBe(first.connectionId)

    const projects = await run(services.store.listProjects())
    expect(projects).toHaveLength(1)
    const databases = await run(services.store.listDatabases(first.projectId as never))
    expect(databases).toHaveLength(1)
    const connections = await run(services.store.listConnections(databases[0]!.id))
    expect(connections).toHaveLength(1)
  })

  test("maps a server URI onto host, port, credentials, and database name", async () => {
    const services = await resolveTestServices(freshConfigFile())

    const seeded = await run(seedConnectionFromUri(services.store, "postgres://amy:secret@db.example:5433/app"))

    const databases = await run(services.store.listDatabases(seeded.projectId as never))
    expect(databases[0]!.name).toBe("app")
    expect(databases[0]!.engine).toBe("postgres")

    const [connection] = await run(services.store.listConnections(databases[0]!.id))
    expect(connection).toMatchObject({
      host: "db.example",
      port: 5433,
      user: "amy",
      password: "secret",
      defaultDatabase: "app",
    })
  })

  test("an unparseable URI fails with a clear message", async () => {
    const services = await resolveTestServices(freshConfigFile())
    const result = await Effect.runPromise(
      Effect.flip(seedConnectionFromUri(services.store, "postgres://[bad"))
    )
    expect(result.message).toContain("could not parse")
  })
})
