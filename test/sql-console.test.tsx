/**
 * SQL console session behavior beyond pure buffer editing: per-connection
 * draft persistence (close / run / clear / restart) and modal Vim runs.
 */
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import App from "@/app"
import { makeTheme } from "@/theme"
import { consoleDraftKey } from "@/query/console-draft"
import { pressKeys, renderApp } from "@test/support/render-ui"
import { freshConfigFile, freshSqliteDataFile, resolveTestServices, seedProject } from "@test/support/services-fixture"

async function openUsers(setup: Awaited<ReturnType<typeof renderApp>>) {
  await pressKeys(setup, ["RETURN"])
  await setup.waitForFrame(f => f.includes("○ main"))
  await pressKeys(setup, ["j", "RETURN"])
  await setup.waitForFrame(f => f.includes("USERS") && f.includes("alice"))
}

const openConsole = async (setup: Awaited<ReturnType<typeof renderApp>>) => {
  await pressKeys(setup, ["2", "SHIFT+q"])
  await setup.waitForFrame(f => f.includes("Ctrl+Enter run"))
}

describe("SQL console drafts and modal editing", () => {
  test("a draft survives closing, running, clearing, and an app restart", async () => {
    const configPath = freshConfigFile()
    const sqlitePath = freshSqliteDataFile()
    const services = await resolveTestServices(configPath)
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: sqlitePath,
    })
    const first = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(first)
      await openConsole(first)
      await pressKeys(first, [..."select 42 as answer"])
      await first.waitForFrame(f => f.includes("select 42 as answer"))

      /* Esc enters NORMAL, then closes; closing flushes the draft to config. */
      await pressKeys(first, ["ESCAPE"])
      await first.waitForFrame(f => f.includes("SQL · main · NORMAL"))
      await pressKeys(first, ["ESCAPE"])
      await first.waitForFrame(f => !f.includes("Ctrl+Enter run"))

      let stored: string | undefined
      for (let attempt = 0; attempt < 100; attempt++) {
        stored = await Effect.runPromise(services.store.getSetting(consoleDraftKey(seeded.connection.id)))
        if (stored === "select 42 as answer") break
        await Bun.sleep(10)
      }
      expect(stored).toBe("select 42 as answer")

      await openConsole(first)
      const reopened = await first.waitForFrame(f => f.includes("select 42 as answer"))
      expect(reopened).toContain("SQL · main · INSERT")
      await pressKeys(first, ["CTRL+RETURN"])
      await first.waitForFrame(f => f.includes("query returned 1 row") && f.includes("ANSWER"))

      /* Running keeps the draft so the query can be tweaked and re-run. */
      await openConsole(first)
      await first.waitForFrame(f => f.includes("select 42 as answer"))
      await pressKeys(first, ["ESCAPE", "g", "g", "d", "SHIFT+G"])
      await first.waitForFrame(f => !f.includes("select 42 as answer"))
      await pressKeys(first, ["ESCAPE"])
      await first.waitForFrame(f => !f.includes("Ctrl+Enter run"))

      for (let attempt = 0; attempt < 100; attempt++) {
        stored = await Effect.runPromise(services.store.getSetting(consoleDraftKey(seeded.connection.id)))
        if (stored === "") break
        await Bun.sleep(10)
      }
      expect(stored).toBe("")

      await openConsole(first)
      const cleared = await first.waitForFrame(f => !f.includes("select 42 as answer"))
      expect(cleared).toContain("SQL · main · INSERT")
      await pressKeys(first, [..."select 'persisted' as note"])
      await pressKeys(first, ["ESCAPE", "ESCAPE"])
      await first.waitForFrame(f => !f.includes("Ctrl+Enter run"))
      for (let attempt = 0; attempt < 100; attempt++) {
        stored = await Effect.runPromise(services.store.getSetting(consoleDraftKey(seeded.connection.id)))
        if (stored === "select 'persisted' as note") break
        await Bun.sleep(10)
      }
      expect(stored).toBe("select 'persisted' as note")
    } finally {
      first.renderer.destroy()
    }

    /* Reopen the same config file in a fresh service layer: the draft comes
       back from disk, not from the previous React component's memory. */
    const restarted = await resolveTestServices(configPath)
    const second = await renderApp(<App theme={makeTheme("dark")} services={restarted.services} />)
    try {
      /* The last session restores the open table directly. */
      await second.waitForFrame(f => f.includes("USERS") && f.includes("alice"))
      await openConsole(second)
      await second.waitForFrame(f => f.includes("select 'persisted' as note"))
    } finally {
      second.renderer.destroy()
    }
  })

  test("NORMAL-mode edits feed the next run", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: freshSqliteDataFile() })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await openConsole(setup)
      await pressKeys(setup, [..."select 1"])
      await pressKeys(setup, ["ESCAPE"])
      await setup.waitForFrame(f => f.includes("SQL · main · NORMAL"))
      /* A appends at end of line in INSERT mode. */
      await pressKeys(setup, ["A", ..." + 2"])
      await setup.waitForFrame(f => f.includes("select 1 + 2"))
      await pressKeys(setup, ["CTRL+RETURN"])
      await setup.waitForFrame(f => f.includes("query returned 1 row"))
      expect(setup.captureCharFrame()).toContain("3")
    } finally {
      setup.renderer.destroy()
    }
  })
})
