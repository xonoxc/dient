/**
 * Cross-process app-operation interface: a running TUI publishes a live state
 * snapshot and executes actions enqueued by the headless CLI — no tmux or
 * terminal key injection involved.
 */
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import App from "@/app"
import { makeTheme } from "@/theme"
import { parseEnvelope, runCliForTest } from "@test/support/cli-fixture"
import { renderApp } from "@test/support/render-ui"
import { freshConfigFile, freshSqliteDataFile, resolveTestServices, seedProject } from "@test/support/services-fixture"

const waitForSession = async (store: Awaited<ReturnType<typeof resolveTestServices>>["store"]) => {
  for (let i = 0; i < 200; i++) {
    const session = await Effect.runPromise(store.getLatestAppSession())
    if (session !== null) return session
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error("TUI did not publish an app session")
}


const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

const readAppState = async (configPath: string): Promise<Record<string, any>> => {
  const cli = await runCliForTest(["app", "state"], { configPath })
  expect(cli.exitCode).toBe(0)
  return parseEnvelope(cli.stdout).data as Record<string, any>
}

const waitForAppState = async (
  configPath: string,
  predicate: (state: Record<string, any>) => boolean,
  timeoutMs = 4000
): Promise<Record<string, any>> => {
  const deadline = Date.now() + timeoutMs
  let last: Record<string, any> = {}
  while (Date.now() < deadline) {
    last = await readAppState(configPath)
    if (predicate(last)) return last
    await sleep(40)
  }
  throw new Error(`app state condition not met: ${JSON.stringify(last.explorer).slice(0, 700)}`)
}

describe("app control interface", () => {
  test("app state exposes the live shell state and redacts secrets", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      const session = await waitForSession(services.store)
      expect(session.screen).toBe("explorer")
      const cli = await runCliForTest(["app", "state"], { configPath })
      expect(cli.exitCode).toBe(0)
      const envelope = parseEnvelope(cli.stdout)
      expect(envelope.ok).toBe(true)
      const data = envelope.data as Record<string, unknown>
      expect(data.screen).toBe("explorer")
      expect(data.sessionId).toBe(session.sessionId)
      expect((data.shell as Record<string, unknown>).screen).toBe("explorer")
      expect(Array.isArray(data.actions)).toBe(true)
    } finally {
      setup.renderer.destroy()
    }
  })

  test("app actions lists controller actions and app do navigates the real TUI", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await waitForSession(services.store)
      const listed = await runCliForTest(["app", "actions"], { configPath })
      expect(listed.exitCode).toBe(0)
      const actions = (parseEnvelope(listed.stdout).data as { actions: Array<Record<string, unknown>> }).actions
      const names = actions.map(action => action.name)
      expect(names).toContain("shell.navigate")
      expect(names).toContain("shell.help.open")

      const navigated = await runCliForTest(["app", "do", "shell.navigate", "--arg", "screen=settings"], {
        configPath,
      })
      expect(navigated.exitCode).toBe(0)
      const data = parseEnvelope(navigated.stdout).data as Record<string, unknown>
      expect(data.action).toBe("shell.navigate")
      expect(data.result).toEqual({ screen: "settings" })
      expect((data.state as Record<string, unknown>).screen).toBe("settings")
      await setup.waitForFrame(frame => frame.includes("SETTINGS"))

      const back = await runCliForTest(["app", "do", "shell.navigate", "--arg", "screen=explorer"], {
        configPath,
      })
      expect(back.exitCode).toBe(0)
      await setup.waitForFrame(frame => !frame.includes("SETTINGS"))
    } finally {
      setup.renderer.destroy()
    }
  })

  test("app do accepts --args JSON and executes shell command-line actions", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await waitForSession(services.store)
      const set = await runCliForTest(
        ["app", "do", "shell.commandline.set", "--args", JSON.stringify({ text: "help" })],
        { configPath }
      )
      expect(set.exitCode).toBe(0)
      const setData = parseEnvelope(set.stdout).data as Record<string, unknown>
      expect(setData.result).toEqual({ open: true, text: "help" })
      expect(((setData.state as Record<string, unknown>).shell as Record<string, any>).commandLine.text).toBe("help")

      const run = await runCliForTest(
        ["app", "do", "shell.commandline.run", "--args", '{"text":"colon"}', "--arg", "text=help"],
        { configPath }
      )
      expect(run.exitCode).toBe(0)
      const runData = parseEnvelope(run.stdout).data as Record<string, unknown>
      expect(runData.result).toEqual({ command: "help", text: "help" })
      const shell = (runData.state as Record<string, unknown>).shell as Record<string, any>
      expect(shell.helpOpen).toBe(true)
      expect(shell.commandLine).toEqual({ open: false, text: "" })
      await setup.waitForFrame(frame => frame.includes("preview row"))
    } finally {
      setup.renderer.destroy()
    }
  })

  test("app do guards mutating and confirmation-requiring actions", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await waitForSession(services.store)
      const unknown = await runCliForTest(["app", "do", "nope.missing"], { configPath })
      expect(unknown.exitCode).toBe(3)
      expect(parseEnvelope(unknown.stdout).error?.code).toBe("not_found")

      const unconfirmed = await runCliForTest(["app", "do", "shell.quit"], { configPath })
      expect(unconfirmed.exitCode).toBe(2)
      expect(parseEnvelope(unconfirmed.stdout).error?.code).toBe("confirmation_required")

      const readOnly = await runCliForTest(
        ["--readonly", "app", "do", "shell.theme.set", "--arg", "mode=dark"],
        { configPath }
      )
      expect(readOnly.exitCode).toBe(4)
      expect(parseEnvelope(readOnly.stdout).error?.code).toBe("read_only")
    } finally {
      setup.renderer.destroy()
    }
  })

  test("settings actions drive the real settings screen and forms", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await waitForSession(services.store)
      const nav = await runCliForTest(["app", "do", "shell.navigate", "--arg", "screen=settings"], {
        configPath,
      })
      expect(nav.exitCode).toBe(0)
      const navState = parseEnvelope(nav.stdout).data as Record<string, any>
      expect(navState.state.settings).not.toBeNull()
      expect(navState.state.actions.some((a: any) => a.name === "settings.addProject")).toBe(true)

      const opened = await runCliForTest(["app", "do", "settings.addProject"], { configPath })
      expect(opened.exitCode).toBe(0)
      await setup.waitForFrame(frame => frame.includes("New project"))

      const typed = await runCliForTest(
        ["app", "do", "settings.form.type", "--arg", "text=demo"],
        { configPath }
      )
      expect(typed.exitCode).toBe(0)
      const typedState = parseEnvelope(typed.stdout).data as Record<string, any>
      expect(typedState.state.settings.form.kind).toBe("project")
      expect(typedState.state.settings.draft).toBe("demo")

      const submitted = await runCliForTest(["app", "do", "settings.form.submit", "--yes"], { configPath })
      expect(submitted.exitCode).toBe(0)
      const submittedState = parseEnvelope(submitted.stdout).data as Record<string, any>
      expect(submittedState.state.settings.form).toBeNull()
      expect(submittedState.state.settings.items.some((item: any) => item.kind === "project" && item.label.includes("demo"))).toBe(true)
      const projects = await Effect.runPromise(services.store.listProjects())
      expect(projects.map(project => project.name)).toEqual(["demo"])
    } finally {
      setup.renderer.destroy()
    }
  })

  test("state snapshots never leak stored connection passwords", async () => {
    const configPath = freshConfigFile()
    const services = await resolveTestServices(configPath)
    const secret = "super-secret-password-xyz"
    await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
      password: secret,
    })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await waitForSession(services.store)
      const state = await runCliForTest(["app", "state"], { configPath })
      expect(state.exitCode).toBe(0)
      expect(state.stdout).not.toContain(secret)
      const nav = await runCliForTest(["app", "do", "shell.navigate", "--arg", "screen=settings"], {
        configPath,
      })
      expect(nav.exitCode).toBe(0)
      expect(nav.stdout).not.toContain(secret)
      const after = await runCliForTest(["app", "state"], { configPath })
      expect(after.exitCode).toBe(0)
      expect(after.stdout).not.toContain(secret)
    } finally {
      setup.renderer.destroy()
    }
  })

  test("explorer actions navigate, inspect, search, finder, console, and delete rows", async () => {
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
      await waitForSession(services.store)
      const opened = await runCliForTest(
        [
          "app",
          "do",
          "explorer.jumpToConnection",
          "--arg",
          `connectionId=${seeded.connection.id}`,
          "--arg",
          "table=users",
          "--arg",
          "focus=table",
        ],
        { configPath }
      )
      expect(opened.exitCode).toBe(0)
      await setup.waitForFrame(frame => frame.includes("USERS") && frame.includes("alice"))

      const state = await waitForAppState(
        configPath,
        value => value.explorer?.tableName === "users" && value.explorer?.rows?.length === 3
      )
      expect(state.explorer.active.connection.id).toBe(seeded.connection.id)
      expect(state.explorer.active.connection.password).toBeUndefined()
      expect(state.explorer.active.database.engine).toBe("sqlite")
      expect(state.explorer.focus).toBe("table")
      expect(state.explorer.columns.map((column: any) => column.name)).toContain("name")
      expect(state.explorer.rows[0].name).toBe("alice")
      expect(state.explorer.sidebar.items.some((item: any) => item.kind === "connection")).toBe(true)
      expect(state.explorer.panels.find((panel: any) => panel.id === "table").focused).toBe(true)

      const hide = await runCliForTest(["app", "do", "sidebar.hide"], { configPath })
      expect(hide.exitCode).toBe(0)
      expect((parseEnvelope(hide.stdout).data as any).result).toEqual({ sidebarVisible: false })
      const hidden = await waitForAppState(configPath, value => value.explorer?.sidebarVisible === false)
      expect(hidden.explorer.focus).toBe("table")

      await runCliForTest(["app", "do", "sidebar.show"], { configPath })
      await runCliForTest(["app", "do", "explorer.focusPanel", "--arg", "panel=sidebar"], { configPath })
      await waitForAppState(configPath, value => value.explorer?.focus === "sidebar" && value.explorer?.sidebarVisible === true)
      await runCliForTest(["app", "do", "explorer.focusPanel", "--arg", "panel=table"], { configPath })

      const cursor = await runCliForTest(["app", "do", "explorer.cursor.set", "--arg", "row=1"], { configPath })
      expect(cursor.exitCode).toBe(0)
      expect((parseEnvelope(cursor.stdout).data as any).result).toEqual({ row: 1 })
      const moved = await waitForAppState(configPath, value => value.explorer?.vim?.cursor === 1)
      expect(moved.explorer.cursor).toBe(1)

      const search = await runCliForTest(["app", "do", "explorer.search.set", "--arg", "query=alice"], {
        configPath,
      })
      expect(search.exitCode).toBe(0)
      const searched = await waitForAppState(
        configPath,
        value => value.explorer?.search === "alice" && value.explorer?.searchCount === 1
      )
      expect(searched.explorer.rows.map((row: any) => row.name)).toEqual(["alice"])
      await runCliForTest(["app", "do", "explorer.search.clear"], { configPath })
      await waitForAppState(configPath, value => value.explorer?.search === "" && value.explorer?.rows?.length === 3)

      const preview = await runCliForTest(["app", "do", "explorer.preview.open"], { configPath })
      expect(preview.exitCode).toBe(0)
      await waitForAppState(configPath, value => value.explorer?.previewOpen === true)
      await runCliForTest(["app", "do", "explorer.preview.close"], { configPath })

      const finder = await runCliForTest(["app", "do", "explorer.finder.open"], { configPath })
      expect(finder.exitCode).toBe(0)
      await runCliForTest(["app", "do", "explorer.finder.setQuery", "--arg", "query=users"], { configPath })
      const finderState = await waitForAppState(
        configPath,
        value => value.explorer?.finder?.open === true && value.explorer?.finder?.matches?.length >= 1
      )
      expect(finderState.explorer.finder.query).toBe("users")
      await runCliForTest(["app", "do", "explorer.finder.close"], { configPath })

      const consoleOpen = await runCliForTest(["app", "do", "explorer.console.open"], { configPath })
      expect(consoleOpen.exitCode).toBe(0)
      const consoleState = await waitForAppState(configPath, value => value.explorer?.consoleOpen === true)
      expect(consoleState.explorer.console.open).toBe(true)
      await runCliForTest(
        [
          "app",
          "do",
          "explorer.console.setText",
          "--arg",
          "mode=normal",
          "--args",
          JSON.stringify({ text: "select 'console-marker' as marker" }),
        ],
        { configPath }
      )
      const executed = await runCliForTest(
        ["app", "do", "explorer.console.execute", "--arg", "sql=select 'console-marker' as marker"],
        { configPath }
      )
      expect(executed.exitCode).toBe(0)
      await waitForAppState(
        configPath,
        value => value.explorer?.rows?.[0]?.marker === "console-marker"
      )
      await setup.waitForFrame(frame => frame.includes("console-marker"))

      const reopen = await runCliForTest(
        ["app", "do", "explorer.openTable", "--arg", "name=users"],
        { configPath }
      )
      expect(reopen.exitCode).toBe(0)
      await waitForAppState(
        configPath,
        value => value.explorer?.tableName === "users" && value.explorer?.rows?.length === 3
      )

      const refused = await runCliForTest(["app", "do", "explorer.rows.delete"], { configPath })
      expect(refused.exitCode).toBe(2)
      expect(parseEnvelope(refused.stdout).error?.code).toBe("confirmation_required")
      const stillThere = await runCliForTest(["rows", "list", seeded.connection.id, "users"], { configPath })
      expect((parseEnvelope(stillThere.stdout).data as any).rows.length).toBe(3)

      const deleted = await runCliForTest(["app", "do", "explorer.rows.delete", "--yes"], { configPath })
      expect(deleted.exitCode).toBe(0)
      await waitForAppState(configPath, value => value.explorer?.rows?.length === 2)
      const rows = await runCliForTest(["rows", "list", seeded.connection.id, "users"], { configPath })
      expect((parseEnvelope(rows.stdout).data as any).rows.length).toBe(2)
    } finally {
      setup.renderer.destroy()
    }
  })

  test("app do without a running TUI reports not_found", async () => {
    const configPath = freshConfigFile()
    const cli = await runCliForTest(["app", "state"], { configPath })
    expect(cli.exitCode).toBe(3)
    expect(parseEnvelope(cli.stdout).error?.code).toBe("not_found")
  })
})
