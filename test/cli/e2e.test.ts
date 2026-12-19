/**
 * End-to-end spawn tests for the agent-facing CLI.
 *
 * Each case runs the real source entrypoint (`bun src/index.tsx`) against a
 * throwaway config directory, data file, and HOME. JSON commands must emit one
 * compact document on stdout and nothing on stderr; raw commands (help, legacy
 * version, export stdout) are asserted explicitly.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { APP_VERSION } from "@/version"
import {
  freshTempDir,
  makeSqliteFixture,
  spawnCli,
  type SpawnCliOptions,
  type SpawnCliResult,
} from "../support/cli-e2e"

interface Envelope {
  readonly ok: boolean
  readonly data?: unknown
  readonly error?: { readonly code: string; readonly message: string; readonly hint?: string }
}

type CliRun = (args: ReadonlyArray<string>, options?: SpawnCliOptions) => Promise<SpawnCliResult>

const cli = (config: string, home: string): CliRun => (args, options = {}) =>
  spawnCli(["--config", config, ...args], {
    ...options,
    env: { HOME: home },
  })

/** JSON mode: stderr empty, one compact line on stdout ending in a newline. */
const compactEnvelope = (result: SpawnCliResult): Envelope => {
  expect(result.stderr).toBe("")
  expect(result.stdout.endsWith("\n")).toBe(true)
  expect(result.stdout.trimEnd().split("\n")).toHaveLength(1)
  return JSON.parse(result.stdout) as Envelope
}

const successData = <T>(result: SpawnCliResult): T => {
  expect(result.exitCode).toBe(0)
  const envelope = compactEnvelope(result)
  expect(envelope.ok).toBe(true)
  return envelope.data as T
}

const failureError = (
  result: SpawnCliResult,
  code: string,
  exitCode: number
): { readonly code: string; readonly message: string; readonly hint?: string } => {
  expect(result.exitCode).toBe(exitCode)
  const envelope = compactEnvelope(result)
  expect(envelope.ok).toBe(false)
  expect(envelope.error?.code).toBe(code)
  expect(typeof envelope.error?.message).toBe("string")
  return envelope.error!
}

const seedSqliteConnection = async (run: CliRun, dataFile: string) => {
  const project = successData<{ project: { id: string } }>(
    await run(["projects", "create", "--name", "e2e"])
  ).project
  const database = successData<{ database: { id: string } }>(
    await run(["databases", "create", "--project", project.id, "--name", "main", "--engine", "sqlite"])
  ).database
  const connection = successData<{ connection: { id: string } }>(
    await run(["connections", "create", "--database", database.id, "--filename", dataFile])
  ).connection
  return { projectId: project.id, databaseId: database.id, connectionId: connection.id }
}

describe("cli e2e", () => {
  test("legacy help/version and JSON version/commands", async () => {
    const dir = freshTempDir("dient-e2e-meta-")
    const home = freshTempDir("dient-e2e-home-")
    const run = cli(dir, home)

    const help = await run(["--help"])
    expect(help.exitCode).toBe(0)
    expect(help.stderr).toBe("")
    expect(help.stdout).toContain("Usage: dient [options]")
    expect(help.stdout).toContain(`dient ${APP_VERSION}`)
    expect(help.stdout).not.toContain('"ok"')
    expect(() => JSON.parse(help.stdout)).toThrow()

    const legacyVersion = await run(["--version"])
    expect(legacyVersion.exitCode).toBe(0)
    expect(legacyVersion.stderr).toBe("")
    expect(legacyVersion.stdout).toBe(`dient ${APP_VERSION}\n`)

    const version = await run(["version"])
    expect(version.exitCode).toBe(0)
    expect(version.stdout).toBe(`${JSON.stringify({ ok: true, data: { version: APP_VERSION } })}\n`)
    expect(successData<{ version: string }>(version)).toEqual({ version: APP_VERSION })

    const commands = await run(["commands"])
    expect(commands.exitCode).toBe(0)
    expect(commands.stderr).toBe("")
    const manifest = compactEnvelope(commands)
    expect(manifest.ok).toBe(true)
    const entries = (manifest.data as { commands: ReadonlyArray<Record<string, unknown>> }).commands
    expect(Array.isArray(entries)).toBe(true)
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      expect(typeof entry.path).toBe("string")
      expect(typeof entry.summary).toBe("string")
      expect(typeof entry.mutating).toBe("boolean")
      expect(typeof entry.requiresConfirmation).toBe("boolean")
    }
    expect(entries.some(entry => entry.path === "version")).toBe(true)
  })

  test(
    "projects, databases, connections, settings and logs flow",
    async () => {
      const dir = freshTempDir("dient-e2e-config-")
      const home = freshTempDir("dient-e2e-home-")
      const dataFile = join(dir, "data.db")
      makeSqliteFixture(dataFile)
      const run = cli(dir, home)

      expect(successData<{ projects: unknown[] }>(await run(["projects", "list"]))).toEqual({ projects: [] })

      const createdProject = successData<{ project: { id: string; name: string } }>(
        await run(["projects", "create", "--name", "demo"])
      )
      expect(createdProject.project.name).toBe("demo")
      const projectId = createdProject.project.id
      expect(
        successData<{ project: { id: string; name: string } }>(await run(["projects", "show", projectId]))
      ).toEqual({ project: { id: projectId, name: "demo" } })

      expect(
        successData<{ project: { id: string; name: string } }>(
          await run(["projects", "rename", projectId, "--name", "renamed"])
        ).project
      ).toEqual({ id: projectId, name: "renamed" })
      expect(
        successData<{ projects: Array<{ id: string; name: string }> }>(await run(["projects", "list"])).projects
      ).toContainEqual({ id: projectId, name: "renamed" })
      failureError(await run(["projects", "create", "--name", "   "]), "usage", 2)

      const database = successData<{ database: { id: string; name: string; engine: string } }>(
        await run(["databases", "create", "--project", projectId, "--name", "main", "--engine", "sqlite"])
      ).database
      expect(database).toMatchObject({ name: "main", engine: "sqlite" })
      const databaseId = database.id
      const allDatabases = successData<{ databases: Array<{ id: string; projectId?: string; name: string }> }>(
        await run(["databases", "list"])
      ).databases
      expect(allDatabases.find(entry => entry.id === databaseId)).toMatchObject({ projectId, name: "main" })
      expect(
        successData<{ databases: Array<{ id: string }> }>(
          await run(["databases", "list", "--project", projectId])
        ).databases.map(entry => entry.id)
      ).toEqual([databaseId])
      expect(
        successData<{ database: { id: string } }>(await run(["databases", "show", databaseId])).database.id
      ).toBe(databaseId)
      expect(
        successData<{ database: { name: string } }>(
          await run(["databases", "update", databaseId, "--name", "main2"])
        ).database.name
      ).toBe("main2")

      const tempDatabase = successData<{ database: { id: string } }>(
        await run(["databases", "create", "--project", projectId, "--name", "temp", "--engine", "postgres"])
      ).database
      failureError(await run(["databases", "delete", tempDatabase.id]), "confirmation_required", 2)
      expect(
        successData<{ deleted: boolean; databaseId: string }>(
          await run(["databases", "delete", tempDatabase.id, "--yes"])
        )
      ).toEqual({ deleted: true, databaseId: tempDatabase.id })
      failureError(await run(["databases", "show", tempDatabase.id]), "not_found", 3)

      const connCreate = await run([
        "connections",
        "create",
        "--database",
        databaseId,
        "--filename",
        dataFile,
        "--user",
        "alice",
        "--password",
        "supersecret",
        "--query-timeout-ms",
        "5000",
      ])
      expect(connCreate.stdout).not.toContain("supersecret")
      expect(connCreate.stderr).not.toContain("supersecret")
      const connection = successData<{
        connection: {
          id: string
          user?: string
          password?: string
          filename?: string
          queryTimeoutMs?: number
        }
      }>(connCreate).connection
      expect(connection).toMatchObject({
        user: "alice",
        password: "***",
        filename: dataFile,
        queryTimeoutMs: 5000,
      })
      const connectionId = connection.id

      const listResult = await run(["connections", "list"])
      expect(listResult.stdout).not.toContain("supersecret")
      const listEntry = successData<{ connections: Array<Record<string, unknown>> }>(listResult).connections.find(
        entry => entry.id === connectionId
      )
      expect(listEntry).toMatchObject({
        id: connectionId,
        projectId,
        projectName: "renamed",
        databaseId,
        databaseName: "main2",
        engine: "sqlite",
        password: "***",
      })

      const showResult = await run(["connections", "show", connectionId])
      expect(showResult.stdout).not.toContain("supersecret")
      const shown = successData<{
        connection: { id: string; password?: string }
        database: { id: string }
      }>(showResult)
      expect(shown.connection.id).toBe(connectionId)
      expect(shown.connection.password).toBe("***")
      expect(shown.database.id).toBe(databaseId)

      const updateResult = await run(["connections", "update", connectionId, "--password", "rotatedsecret"])
      expect(updateResult.stdout).not.toContain("rotatedsecret")
      expect(updateResult.stderr).not.toContain("rotatedsecret")
      expect(successData<{ connection: { password?: string } }>(updateResult).connection.password).toBe("***")
      const listAfterUpdate = await run(["connections", "list"])
      expect(listAfterUpdate.stdout).not.toContain("rotatedsecret")
      expect(listAfterUpdate.stdout).not.toContain("supersecret")

      expect(successData<{ reachable: boolean }>(await run(["connections", "test", connectionId]))).toEqual({
        reachable: true,
      })

      expect(
        successData<{ key: string; value: string }>(await run(["settings", "set", "theme.mode", "dark"]))
      ).toEqual({ key: "theme.mode", value: "dark" })
      expect(
        successData<{ key: string; found: boolean; value: string | null }>(
          await run(["settings", "get", "theme.mode"])
        )
      ).toEqual({ key: "theme.mode", found: true, value: "dark" })
      expect(
        successData<{ key: string; found: boolean; value: string | null }>(
          await run(["settings", "get", "missing.key"])
        )
      ).toEqual({ key: "missing.key", found: false, value: null })
      expect(
        successData<{ settings: Array<{ key: string; value: string }> }>(await run(["settings", "list"])).settings
      ).toContainEqual({ key: "theme.mode", value: "dark" })
      expect(
        successData<{ key: string; deleted: boolean }>(await run(["settings", "unset", "theme.mode"]))
      ).toEqual({ key: "theme.mode", deleted: true })
      expect(
        successData<{ found: boolean; value: string | null }>(await run(["settings", "get", "theme.mode"]))
      ).toMatchObject({ found: false, value: null })

      const logPath = join(home, ".dient", "error.log")
      expect(
        successData<{ path: string; exists: boolean; lines: number; text: string }>(await run(["logs", "show"]))
      ).toEqual({ path: logPath, exists: false, lines: 0, text: "" })

      failureError(await run(["connections", "delete", connectionId]), "confirmation_required", 2)
      expect(
        successData<{ deleted: boolean; connectionId: string }>(
          await run(["connections", "delete", connectionId, "--yes"])
        )
      ).toEqual({ deleted: true, connectionId })
      failureError(await run(["connections", "show", connectionId]), "not_found", 3)

      failureError(await run(["projects", "delete", projectId]), "confirmation_required", 2)
      expect(
        successData<{ deleted: boolean; projectId: string }>(
          await run(["projects", "delete", projectId, "--yes"])
        )
      ).toEqual({ deleted: true, projectId })
      failureError(await run(["projects", "show", projectId]), "not_found", 3)
    },
    60_000
  )

  test(
    "connections add --uri seeds a sqlite connection without touching session.last",
    async () => {
      const dir = freshTempDir("dient-e2e-add-")
      const home = freshTempDir("dient-e2e-home-")
      const dataFile = join(dir, "data.db")
      makeSqliteFixture(dataFile)
      const run = cli(dir, home)

      expect(successData<{ found: boolean }>(await run(["settings", "get", "session.last"]))).toMatchObject({
        found: false,
      })

      const uri = `sqlite://${dataFile}`
      const added = successData<{
        projectId: string
        databaseId: string
        connectionId: string
        name: string
        engine: string
        connection: { password?: string; filename?: string }
      }>(await run(["connections", "add", "--uri", uri]))
      expect(added).toMatchObject({ name: "data", engine: "sqlite" })
      expect(added.connection.filename).toBe(dataFile)
      expect(added.connection.password).toBeUndefined()

      expect(
        successData<{ found: boolean; value: string | null }>(await run(["settings", "get", "session.last"]))
      ).toMatchObject({ found: false, value: null })

      const again = successData<{ databaseId: string; connectionId: string }>(
        await run(["connections", "add", "--uri", uri])
      )
      expect(again).toMatchObject({ databaseId: added.databaseId, connectionId: added.connectionId })

      const customProject = successData<{ project: { id: string } }>(
        await run(["projects", "create", "--name", "custom"])
      ).project
      const withProject = successData<{ projectId: string; name: string; engine: string }>(
        await run(["connections", "add", "--uri", uri, "--project", "custom", "--name", "named"])
      )
      expect(withProject).toMatchObject({ projectId: customProject.id, name: "named", engine: "sqlite" })
      expect(successData<{ found: boolean }>(await run(["settings", "get", "session.last"]))).toMatchObject({
        found: false,
      })

      const pgResult = await run(["connections", "add", "--uri", "postgres://user:topsecret@dbhost:5432/appdb"])
      expect(pgResult.stdout).not.toContain("topsecret")
      expect(pgResult.stderr).not.toContain("topsecret")
      const pg = successData<{
        name: string
        engine: string
        connection: { host?: string; port?: number; password?: string }
      }>(pgResult)
      expect(pg).toMatchObject({ name: "appdb", engine: "postgres" })
      expect(pg.connection).toMatchObject({ host: "dbhost", port: 5432, password: "***" })
      const pgList = await run(["connections", "list"])
      expect(pgList.stdout).not.toContain("topsecret")
    },
    45_000
  )

  test(
    "connections add rejects invalid URIs with the password redacted",
    async () => {
      const dir = freshTempDir("dient-e2e-add-bad-")
      const home = freshTempDir("dient-e2e-home-")
      const run = cli(dir, home)

      const result = await run([
        "connections",
        "add",
        "--uri",
        "postgres://user:topsecret@dbhost:badport/appdb",
      ])
      expect(result.stdout).not.toContain("topsecret")
      expect(result.stderr).not.toContain("topsecret")
      const error = failureError(result, "usage", 2)
      expect(error.message).toContain("invalid connection string")
      expect(error.message).toContain("***")
      expect(successData<{ projects: unknown[] }>(await run(["projects", "list"]))).toEqual({ projects: [] })
    },
    30_000
  )

  test(
    "SQL tables, schema, query, history, rows and read-only guards",
    async () => {
      const dir = freshTempDir("dient-e2e-sql-")
      const home = freshTempDir("dient-e2e-home-")
      const dataFile = join(dir, "data.db")
      makeSqliteFixture(dataFile)
      const run = cli(dir, home)
      const seeded = await seedSqliteConnection(run, dataFile)
      const conn = seeded.connectionId

      const tables = successData<{ tables: string[] }>(await run(["tables", "list", conn])).tables
      expect([...tables].sort()).toEqual(["empty", "nopk", "users"])

      const schema = successData<{
        table: { name: string; columns: Array<{ name: string }>; primaryKey: string[]; ddl: string }
      }>(await run(["schema", "show", conn, "users"])).table
      expect(schema.name).toBe("users")
      expect(schema.primaryKey).toEqual(["id"])
      expect(schema.columns.map(column => column.name)).toEqual(["id", "name", "email"])
      expect(schema.ddl).toContain("CREATE TABLE users")
      expect(successData<{ table: string; ddl: string | null }>(await run(["schema", "ddl", conn, "users"]))).toEqual({
        table: "users",
        ddl: schema.ddl,
      })
      expect(successData<{ table: string; primaryKey: string[] }>(await run(["schema", "pk", conn, "users"]))).toEqual(
        { table: "users", primaryKey: ["id"] }
      )
      failureError(await run(["schema", "show", conn, "missing_table"]), "not_found", 3)

      const query = successData<{
        columns: Array<{ name: string }>
        rows: Array<Record<string, unknown>>
        rowCount: number
        durationMs: number
        historyRecorded: boolean
      }>(await run(["query", conn, "--sql", "select id, name, email from users order by id"]))
      expect(query.columns.map(column => column.name)).toEqual(["id", "name", "email"])
      expect(query.rows).toEqual([
        { id: 1, name: "alice", email: "alice@example.com" },
        { id: 2, name: "bob", email: null },
      ])
      expect(query.rowCount).toBe(2)
      expect(query.historyRecorded).toBe(true)
      expect(typeof query.durationMs).toBe("number")

      const queryInsert = successData<{ rows: unknown[]; rowCount: number; historyRecorded: boolean }>(
        await run(["query", conn, "--sql", "insert into empty (id, name) values (1, 'q')"])
      )
      expect(queryInsert.rowCount).toBe(0)
      expect(queryInsert.rows).toEqual([])
      expect(queryInsert.historyRecorded).toBe(true)
      expect(
        successData<{ rows: Array<Record<string, unknown>>; total: number }>(
          await run(["rows", "list", conn, "empty"])
        )
      ).toMatchObject({ rows: [{ id: 1, name: "q" }], total: 1 })

      const queryFile = join(dir, "query.sql")
      writeFileSync(queryFile, "select id, name from users order by id", "utf8")
      const fromFile = successData<{ columns: Array<{ name: string }>; rows: unknown[]; historyRecorded: boolean }>(
        await run(["query", conn, "--file", queryFile])
      )
      expect(fromFile.columns.map(column => column.name)).toEqual(["id", "name"])
      expect(fromFile.rows).toEqual([
        { id: 1, name: "alice" },
        { id: 2, name: "bob" },
      ])
      expect(fromFile.historyRecorded).toBe(true)

      const history = successData<{
        connectionId: string
        entries: Array<{ connectionId: string; sql: string; durationMs: number }>
      }>(await run(["history", "list", conn]))
      expect(history.connectionId).toBe(conn)
      expect(history.entries.length).toBeGreaterThanOrEqual(3)
      expect(history.entries.some(entry => entry.sql.includes("select id, name, email from users"))).toBe(true)
      expect(successData<{ entries: unknown[] }>(await run(["history", "list", conn, "--limit", "1"])).entries).toHaveLength(1)
      failureError(await run(["history", "clear", conn]), "confirmation_required", 2)
      expect(successData<{ connectionId: string; cleared: boolean }>(await run(["history", "clear", conn, "--yes"]))).toEqual(
        { connectionId: conn, cleared: true }
      )
      expect(successData<{ entries: unknown[] }>(await run(["history", "list", conn])).entries).toEqual([])

      const noHistory = successData<{ historyRecorded: boolean; rows: unknown[] }>(
        await run(["query", conn, "--sql", "select 1 as one", "--no-history"])
      )
      expect(noHistory.historyRecorded).toBe(false)
      expect(noHistory.rows).toEqual([{ one: 1 }])
      expect(successData<{ entries: unknown[] }>(await run(["history", "list", conn])).entries).toEqual([])

      expect(
        successData<{ rows: unknown[] }>(await run(["--readonly", "query", conn, "--sql", "select 1 as one"])).rows
      ).toEqual([{ one: 1 }])
      failureError(
        await run(["--readonly", "query", conn, "--sql", "update users set name = 'x' where id = 1"]),
        "read_only",
        4
      )
      expect(
        successData<{ row: Record<string, unknown> }>(
          await run(["--readonly", "rows", "get", conn, "users", "--key", "id=1"])
        ).row
      ).toEqual({ id: 1, name: "alice", email: "alice@example.com" })

      const rowsList = successData<{
        table: string
        columns: Array<{ name: string }>
        rows: Array<Record<string, unknown>>
        total: number
        limit: number
        offset: number
        sort: { column: string; dir: string } | null
        filter: string
      }>(await run(["rows", "list", conn, "users", "--limit", "10", "--sort", "name:asc"]))
      expect(rowsList).toMatchObject({
        table: "users",
        total: 2,
        limit: 10,
        offset: 0,
        sort: { column: "name", dir: "asc" },
        filter: "",
      })
      expect(rowsList.columns.map(column => column.name)).toEqual(["id", "name", "email"])
      expect(rowsList.rows).toEqual([
        { id: 1, name: "alice", email: "alice@example.com" },
        { id: 2, name: "bob", email: null },
      ])
      const filtered = successData<{ rows: Array<Record<string, unknown>>; filter: string }>(
        await run(["rows", "list", conn, "users", "--filter", "ali"])
      )
      expect(filtered.filter).toBe("ali")
      expect(filtered.rows).toEqual([{ id: 1, name: "alice", email: "alice@example.com" }])
      failureError(await run(["rows", "list", conn, "users", "--sort", "nope:asc"]), "usage", 2)
      failureError(await run(["rows", "list", conn, "users", "--limit", "0"]), "usage", 2)

      expect(
        successData<{ table: string; row: Record<string, unknown> }>(
          await run(["rows", "get", conn, "users", "--key", "id=1"])
        )
      ).toEqual({ table: "users", row: { id: 1, name: "alice", email: "alice@example.com" } })
      failureError(await run(["rows", "get", conn, "users", "--key", "id=999"]), "not_found", 3)
      failureError(await run(["rows", "get", conn, "nopk", "--key", "a=x"]), "no_primary_key", 2)

      expect(
        successData<{
          table: string
          key: Record<string, unknown>
          updates: Array<{ column: string; value: unknown }>
        }>(await run(["rows", "update", conn, "users", "--key", "id=1", "--set", "name=ALICE"]))
      ).toEqual({ table: "users", key: { id: 1 }, updates: [{ column: "name", value: "ALICE" }] })
      expect(
        successData<{ row: Record<string, unknown> }>(
          await run(["rows", "get", conn, "users", "--key", "id=1"])
        ).row.name
      ).toBe("ALICE")
      failureError(await run(["rows", "update", conn, "users", "--key", "id=1", "--set", "id=5"]), "usage", 2)
      expect(
        successData<{ updates: Array<{ column: string; value: unknown }> }>(
          await run(["rows", "update", conn, "users", "--key", "id=2", "--values", '{"name":"BOB"}'])
        ).updates
      ).toEqual([{ column: "name", value: "BOB" }])

      expect(
        successData<{ table: string; inserted: number }>(
          await run([
            "rows",
            "insert",
            conn,
            "users",
            "--values",
            '{"id":3,"name":"carol","email":"c@example.com"}',
          ])
        )
      ).toEqual({ table: "users", inserted: 1 })
      expect(
        successData<{ row: Record<string, unknown> }>(
          await run(["rows", "get", conn, "users", "--key", "id=3"])
        ).row
      ).toEqual({ id: 3, name: "carol", email: "c@example.com" })
      failureError(
        await run(["rows", "insert", conn, "users", "--values", '{"id":4,"name":"dave","unknown":1}']),
        "usage",
        2
      )
      failureError(await run(["rows", "get", conn, "users", "--key", "id=4"]), "not_found", 3)

      expect(
        successData<{ table: string; inserted: number; sourceKey: Record<string, unknown> }>(
          await run(["rows", "duplicate", conn, "users", "--key", "id=3", "--set", "name=carol-copy"])
        )
      ).toEqual({ table: "users", inserted: 1, sourceKey: { id: 3 } })

      failureError(await run(["rows", "delete", conn, "users", "--key", "id=3"]), "confirmation_required", 2)
      expect(
        successData<{ row: Record<string, unknown> }>(
          await run(["rows", "get", conn, "users", "--key", "id=3"])
        ).row
      ).toBeDefined()
      expect(
        successData<{ table: string; deleted: number; key: Record<string, unknown> }>(
          await run(["rows", "delete", conn, "users", "--key", "id=3", "--yes"])
        )
      ).toEqual({ table: "users", deleted: 1, key: { id: 3 } })
      failureError(await run(["rows", "get", conn, "users", "--key", "id=3"]), "not_found", 3)

      const roConnection = successData<{ connection: { id: string; readOnly?: boolean } }>(
        await run([
          "connections",
          "create",
          "--database",
          seeded.databaseId,
          "--filename",
          dataFile,
          "--read-only",
        ])
      ).connection
      expect(roConnection.readOnly).toBe(true)
      failureError(
        await run(["query", roConnection.id, "--sql", "update users set name = 'nope' where id = 1"]),
        "read_only",
        4
      )
      failureError(
        await run(["rows", "update", roConnection.id, "users", "--key", "id=1", "--set", "name=nope"]),
        "read_only",
        4
      )
      expect(
        successData<{ rows: Array<Record<string, unknown>> }>(
          await run(["query", roConnection.id, "--sql", "select name from users where id = 1"])
        ).rows
      ).toEqual([{ name: "ALICE" }])
    },
    90_000
  )

  test(
    "export and import flow",
    async () => {
      const dir = freshTempDir("dient-e2e-transfer-")
      const home = freshTempDir("dient-e2e-home-")
      const dataFile = join(dir, "data.db")
      makeSqliteFixture(dataFile)
      const run = cli(dir, home)
      const { connectionId: conn } = await seedSqliteConnection(run, dataFile)

      const expectedCsv = "id,name,email\n1,alice,alice@example.com\n2,bob,\n"
      const raw = await run(["export", conn, "users", "--format", "csv"])
      expect(raw.exitCode).toBe(0)
      expect(raw.stderr).toBe("")
      expect(raw.stdout).toBe(expectedCsv)
      expect(raw.stdout).not.toContain('"ok"')

      const rawDash = await run(["export", conn, "users", "--format", "csv", "--out", "-"])
      expect(rawDash.exitCode).toBe(0)
      expect(rawDash.stderr).toBe("")
      expect(rawDash.stdout).toBe(expectedCsv)

      const insertRaw = await run(["export", conn, "users", "--format", "insert", "--limit", "1"])
      expect(insertRaw.exitCode).toBe(0)
      expect(insertRaw.stderr).toBe("")
      expect(insertRaw.stdout).toContain('INSERT INTO "users"')
      expect(insertRaw.stdout).not.toContain('"ok"')

      const outPath = join(dir, "users.csv")
      expect(
        successData<{ path: string; format: string; rows: number; bytes: number }>(
          await run(["export", conn, "users", "--format", "csv", "--out", outPath])
        )
      ).toEqual({ path: outPath, format: "csv", rows: 2, bytes: Buffer.byteLength(expectedCsv, "utf8") })
      expect(readFileSync(outPath, "utf8")).toBe(expectedCsv)

      failureError(await run(["export", conn, "empty", "--format", "csv"]), "empty", 3)
      const emptyOut = join(dir, "empty.csv")
      failureError(await run(["export", conn, "empty", "--format", "csv", "--out", emptyOut]), "empty", 3)
      expect(existsSync(emptyOut)).toBe(false)

      const badCsv = join(dir, "bad.csv")
      writeFileSync(badCsv, "id,name,bogus\n5,eve,x\n", "utf8")
      const unknown = failureError(await run(["import", conn, "users", "--file", badCsv]), "usage", 2)
      expect(unknown.message).toContain("bogus")
      expect(successData<{ total: number }>(await run(["rows", "list", conn, "users"])).total).toBe(2)

      const validCsv = join(dir, "valid.csv")
      writeFileSync(validCsv, "id,name,email\n3,carol,carol@example.com\n4,dave,\n", "utf8")
      expect(
        successData<{ table: string; inserted: number; columns: string[] }>(
          await run(["import", conn, "users", "--file", validCsv])
        )
      ).toEqual({ table: "users", inserted: 2, columns: ["id", "name", "email"] })
      const afterImport = successData<{ total: number; rows: Array<Record<string, unknown>> }>(
        await run(["rows", "list", conn, "users", "--limit", "10"])
      )
      expect(afterImport.total).toBe(4)
      expect(afterImport.rows.find(row => row.id === 3)).toEqual({
        id: 3,
        name: "carol",
        email: "carol@example.com",
      })
      expect(afterImport.rows.find(row => row.id === 4)).toEqual({ id: 4, name: "dave", email: null })

      const emptyCsv = join(dir, "empty.csv")
      writeFileSync(emptyCsv, "", "utf8")
      failureError(await run(["import", conn, "users", "--file", emptyCsv]), "empty", 3)
      expect(successData<{ total: number }>(await run(["rows", "list", conn, "users"])).total).toBe(4)

      expect(
        successData<{ table: string; inserted: number; columns: string[] }>(
          await run(["import", conn, "users", "--file", "-"], {
            input: "id,name,email\n5,eve,eve@example.com\n",
          })
        )
      ).toEqual({ table: "users", inserted: 1, columns: ["id", "name", "email"] })
      expect(successData<{ total: number }>(await run(["rows", "list", conn, "users"])).total).toBe(5)

      failureError(await run(["--readonly", "import", conn, "users", "--file", validCsv]), "read_only", 4)
      expect(successData<{ total: number }>(await run(["rows", "list", conn, "users"])).total).toBe(5)

      const readOnlyOut = join(dir, "readonly-export.csv")
      expect(
        successData<{ path: string; rows: number }>(
          await run(["--readonly", "export", conn, "users", "--format", "csv", "--out", readOnlyOut])
        ).rows
      ).toBe(5)
      expect(existsSync(readOnlyOut)).toBe(true)
    },
    60_000
  )

  test(
    "logs show --tail returns only the last N lines",
    async () => {
      const dir = freshTempDir("dient-e2e-logs-")
      const home = freshTempDir("dient-e2e-home-")
      const run = cli(dir, home)

      const logPath = join(home, ".dient", "error.log")
      const missing = successData<{ path: string; exists: boolean; lines: number; text: string }>(
        await run(["logs", "show"])
      )
      expect(missing).toEqual({ path: logPath, exists: false, lines: 0, text: "" })

      mkdirSync(join(home, ".dient"), { recursive: true })
      writeFileSync(logPath, "one\ntwo\nthree", "utf8")
      expect(
        successData<{ path: string; exists: boolean; lines: number; text: string }>(
          await run(["logs", "show", "--tail", "2"])
        )
      ).toEqual({ path: logPath, exists: true, lines: 2, text: "two\nthree" })
      failureError(await run(["logs", "show", "--tail", "0"]), "usage", 2)
      failureError(await run(["logs", "show", "--tail", "2001"]), "usage", 2)
    },
    30_000
  )

  test("error envelopes, human mode, pretty output, read-only and --connect routing", async () => {
    const dir = freshTempDir("dient-e2e-modes-")
    const home = freshTempDir("dient-e2e-home-")
    const run = cli(dir, home)

    const readonlyCreate = await run(["--readonly", "projects", "create", "--name", "blocked"])
    const readonlyError = failureError(readonlyCreate, "read_only", 4)
    expect(readonlyError.message).toContain("read-only")
    failureError(await run(["--read-only", "projects", "create", "--name", "blocked"]), "read_only", 4)
    expect(successData<{ projects: unknown[] }>(await run(["projects", "list"]))).toEqual({ projects: [] })

    const unknown = failureError(await run(["version", "--bogus"]), "usage", 2)
    expect(unknown.message).toContain("bogus")

    const humanError = await run(["version", "--bogus", "--human"])
    expect(humanError.exitCode).toBe(2)
    expect(humanError.stdout).toBe("")
    expect(humanError.stderr).toContain("dient:")
    expect(humanError.stderr).toContain("bogus")

    const pretty = await run(["--pretty", "version"])
    expect(pretty.exitCode).toBe(0)
    expect(pretty.stderr).toBe("")
    expect(pretty.stdout.trimEnd().split("\n").length).toBeGreaterThan(1)
    expect(JSON.parse(pretty.stdout)).toEqual({ ok: true, data: { version: APP_VERSION } })

    const humanList = await run(["--human", "settings", "list"])
    expect(humanList.exitCode).toBe(0)
    expect(humanList.stderr).toBe("")
    expect(humanList.stdout.trim().length).toBeGreaterThan(0)
    expect(humanList.stdout).not.toContain('"ok":true')
    expect(humanList.stdout).not.toContain('"ok": true')

    const connect = await spawnCli(
      ["--config", dir, "--connect", "postgres://user:topsecret@host/db", "projects", "list"],
      { env: { HOME: home } }
    )
    expect(connect.exitCode).toBe(2)
    expect(connect.stdout).toBe("")
    expect(connect.stderr).toContain("dient:")
    expect(connect.stderr).toContain("--connect")
    expect(connect.stdout).not.toContain("topsecret")
    expect(connect.stderr).not.toContain("topsecret")

    const otherDir = freshTempDir("dient-e2e-config2-")
    const duplicateConfig = await spawnCli(["--config", dir, "--config", otherDir, "version"], {
      env: { HOME: home },
    })
    failureError(duplicateConfig, "usage", 2)
  }, 30_000)
})
