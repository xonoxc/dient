/**
 * Live concurrent updates: a TUI already open must react when an agent CLI
 * invocation modifies data or configuration in another process/connection.
 */
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import App from "@/app"
import {
  AGENT_QUERY_ACTION,
  AGENT_QUERY_KIND,
  AGENT_QUERY_STARTED_ACTION,
  encodeAgentQueryDetail,
} from "@/query/agent-query"
import { makeTheme } from "@/theme"
import { pressKeys, renderApp, waitForFrameDriven } from "@test/support/render-ui"
import { runCliForTest } from "@test/support/cli-fixture"
import { freshConfigFile, freshSqliteDataFile, resolveTestServices, seedProject } from "@test/support/services-fixture"

async function openUsers(setup: Awaited<ReturnType<typeof renderApp>>) {
  await pressKeys(setup, ["RETURN"])
  await setup.waitForFrame(frame => frame.includes("○ main"))
  await pressKeys(setup, ["j", "RETURN"])
  await setup.waitForFrame(frame => frame.includes("USERS") && frame.includes("alice"))
}

const waitLong = (setup: Awaited<ReturnType<typeof renderApp>>, predicate: (frame: string) => boolean) =>
  waitForFrameDriven(setup, predicate, 300)

describe("live TUI sync with the CLI", () => {
  test("an agent row update refreshes the open table without manual refresh", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      const cli = await runCliForTest(
        ["rows", "update", seeded.connection.id, "users", "--key", "id=1", "--set", "name=zoe"],
        { configPath }
      )
      expect(cli.exitCode).toBe(0)
      await waitLong(setup, frame => frame.includes("zoe") && frame.includes("agent: rows update"))
    } finally {
      setup.renderer.destroy()
    }
  })

  test("an agent read-only query shows its returned rows in the open view", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      const cli = await runCliForTest(
        [
          "query",
          seeded.connection.id,
          "--sql",
          "select name as agent_name, 'query-live-value' as agent_marker from users where id = 2",
          "--no-history",
        ],
        { configPath }
      )
      expect(cli.exitCode).toBe(0)
      const frame = await waitLong(
        setup,
        text =>
          text.includes("AGENT QUERY DONE") &&
          text.includes("1 row") &&
          text.includes("QUERY") &&
          text.includes("AGENT_NAME") &&
          text.includes("AGENT_MARKER") &&
          text.includes("query-live-value") &&
          text.includes("agent: query · 1 row — select name")
      )
      expect(frame).toContain("bob")
    } finally {
      setup.renderer.destroy()
    }
  })

  test("a fast agent query still flashes the working banner before its result", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const external = await resolveTestServices(configPath)
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      const base = {
        connectionId: seeded.connection.id,
        databaseId: seeded.database.id,
      }
      await Effect.runPromise(
        external.store.recordActivity({
          ...base,
          kind: AGENT_QUERY_KIND,
          action: AGENT_QUERY_STARTED_ACTION,
          detail: encodeAgentQueryDetail({
            sql: "select 'fast-result' as fast_marker",
            readOnly: true,
            result: null,
          }),
        })
      )
      await Effect.runPromise(
        external.store.recordActivity({
          ...base,
          kind: AGENT_QUERY_KIND,
          action: AGENT_QUERY_ACTION,
          detail: encodeAgentQueryDetail({
            sql: "select 'fast-result' as fast_marker",
            readOnly: true,
            result: {
              columns: [{ name: "fast_marker" }],
              rows: [{ fast_marker: "fast-result" }],
              rowCount: 1,
              durationMs: 3,
              historyRecorded: false,
            },
          }),
        })
      )
      const running = await waitLong(
        setup,
        frame =>
          frame.includes("AGENT WORKING") &&
          frame.includes("fast_marker") &&
          frame.includes("USERS")
      )
      expect(running).not.toContain("2 QUERY")
      await waitLong(
        setup,
        frame =>
          frame.includes("AGENT QUERY DONE") &&
          frame.includes("2 QUERY") &&
          frame.includes("fast-result") &&
          !frame.includes("AGENT WORKING")
      )
    } finally {
      setup.renderer.destroy()
    }
  })

  test("an in-flight agent query shows a progress indicator until its result arrives", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const external = await resolveTestServices(configPath)
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await Effect.runPromise(
        external.store.recordActivity({
          kind: AGENT_QUERY_KIND,
          action: AGENT_QUERY_STARTED_ACTION,
          connectionId: seeded.connection.id,
          databaseId: seeded.database.id,
          detail: encodeAgentQueryDetail({
            sql: "select * from users where name = 'slow-marker'",
            readOnly: true,
            result: null,
          }),
        })
      )
      const progress = await waitLong(
        setup,
        frame =>
          frame.includes("AGENT WORKING") &&
          frame.includes("running query") &&
          frame.includes("agent: running query") &&
          frame.includes("slow-marker")
      )
      expect(progress).toContain("USERS")

      const cli = await runCliForTest(
        [
          "query",
          seeded.connection.id,
          "--sql",
          "select name as agent_name, 'slow-result' as agent_marker from users where id = 1",
          "--no-history",
        ],
        { configPath }
      )
      expect(cli.exitCode).toBe(0)
      await waitLong(
        setup,
        frame =>
          frame.includes("AGENT QUERY DONE") &&
          frame.includes("1 row") &&
          frame.includes("QUERY") &&
          frame.includes("slow-result") &&
          frame.includes("agent: query · 1 row — select name") &&
          !frame.includes("AGENT WORKING") &&
          !frame.includes("agent: running query")
      )
    } finally {
      setup.renderer.destroy()
    }
  })

  test("a failed agent query reports the error and leaves the open table unchanged", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      const cli = await runCliForTest(
        [
          "query",
          seeded.connection.id,
          "--sql",
          "select * from missing_table_live",
          "--no-history",
        ],
        { configPath }
      )
      expect(cli.exitCode).toBe(6)
      const frame = await waitLong(
        setup,
        text =>
          text.includes("AGENT QUERY FAILED") &&
          text.includes("agent: query failed") &&
          text.includes("missing_table_live") &&
          text.includes("USERS") &&
          text.includes("alice")
      )
      expect(frame).not.toContain("2 QUERY")
    } finally {
      setup.renderer.destroy()
    }
  })

  test("an agent query for another connection switches to it and shows the result", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    await seedProject(services.store, {
      name: "alpha",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const other = await seedProject(services.store, {
      name: "beta",
      database: "other",
      engine: "sqlite",
      filename: freshSqliteDataFile("orders", [{ id: 1, name: "order-one", email: "order@example.com" }]),
    })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      const cli = await runCliForTest(
        [
          "query",
          other.connection.id,
          "--sql",
          "select 'cross-connection-live' as agent_marker from orders",
          "--no-history",
        ],
        { configPath }
      )
      expect(cli.exitCode).toBe(0)
      await waitLong(
        setup,
        frame =>
          frame.includes("AGENT QUERY DONE") &&
          frame.includes("QUERY") &&
          frame.includes("AGENT_MARKER") &&
          frame.includes("cross-connection-live") &&
          frame.includes("agent: query")
      )
    } finally {
      setup.renderer.destroy()
    }
  })

  test("an agent config change reloads the sidebar tree live", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await setup.waitForFrame(frame => frame.includes("demo"))
      const cli = await runCliForTest(["projects", "rename", seeded.project.id, "--name", "agentlive"], {
        configPath,
      })
      expect(cli.exitCode).toBe(0)
      await waitLong(setup, frame => frame.includes("agentlive"))
    } finally {
      setup.renderer.destroy()
    }
  })

  test("settings reloads on external config changes while an expanded project stays open", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await pressKeys(setup, [":", ..."settings", "RETURN"])
      await setup.waitForFrame(frame => frame.includes("SETTINGS"))
      await pressKeys(setup, ["RETURN"])
      await setup.waitForFrame(frame => frame.includes("▾ demo") && frame.includes("main"))

      const cli = await runCliForTest(
        ["databases", "create", "--project", seeded.project.id, "--name", "agentdb", "--engine", "sqlite"],
        { configPath }
      )
      expect(cli.exitCode).toBe(0)
      await waitLong(setup, frame => frame.includes("agentdb"))
    } finally {
      setup.renderer.destroy()
    }
  })

  test("an agent query with --no-history still refreshes the open table", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      const cli = await runCliForTest(
        [
          "query",
          seeded.connection.id,
          "--sql",
          "UPDATE users SET name = 'yara' WHERE id = 2",
          "--no-history",
        ],
        { configPath }
      )
      expect(cli.exitCode).toBe(0)
      await waitLong(
        setup,
        frame =>
          frame.includes("yara") &&
          frame.includes("AGENT QUERY DONE") &&
          frame.includes("statement complete") &&
          frame.includes("agent: query")
      )
    } finally {
      setup.renderer.destroy()
    }
  })

  test("changing the active connection's config reconnects and restores the table", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const replacement = freshSqliteDataFile("users", [
      { id: 1, name: "from-new-file", email: "new@example.com" },
    ])
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      const cli = await runCliForTest(
        ["connections", "update", seeded.connection.id, "--filename", replacement],
        { configPath }
      )
      expect(cli.exitCode).toBe(0)
      await waitLong(setup, frame => frame.includes("from-new-file") && frame.includes("reconnected main"))
    } finally {
      setup.renderer.destroy()
    }
  })

  test("deleting the active connection clears the open view live", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      const cli = await runCliForTest(["connections", "delete", seeded.connection.id, "--yes"], {
        configPath,
      })
      expect(cli.exitCode).toBe(0)
      await waitLong(
        setup,
        frame =>
          frame.includes("select a connection in the sidebar") &&
          frame.includes('connection "main" was removed') &&
          !frame.includes("USERS")
      )
    } finally {
      setup.renderer.destroy()
    }
  })

  test("separate config connections write concurrently and observe external activity", async () => {
    const configPath = freshConfigFile()
    const first = await resolveTestServices(configPath)
    const second = await resolveTestServices(configPath)
    await Effect.runPromise(first.store.createProject({ name: "one" }))
    const before = await Effect.runPromise(first.store.getChangeMarker())
    await Effect.runPromise(second.store.recordActivity({ kind: "test", action: "agent action" }))
    const after = await Effect.runPromise(first.store.getChangeMarker())
    expect(after.dataVersion).not.toBe(before.dataVersion)
    expect(after.activityId).toBeGreaterThan(before.activityId)
    const activity = await Effect.runPromise(first.store.listActivityAfter(before.activityId))
    expect(activity.map(entry => entry.action)).toEqual(["agent action"])

    await Promise.all([
      Effect.runPromise(first.store.createProject({ name: "two" })),
      Effect.runPromise(second.store.createProject({ name: "three" })),
    ])
    const projects = await Effect.runPromise(first.store.listProjects())
    expect(projects.map(project => project.name).sort()).toEqual(["one", "three", "two"])
  })
})
