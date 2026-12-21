/**
 * End-to-end coverage for the feature set that lives on top of the explorer:
 * sorting, the read-only guard, export/import commands, and the SQL console.
 * Each test drives the real App against a throwaway SQLite database.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Database as SqliteDatabase } from "bun:sqlite"
import { Effect } from "effect"
import App from "@/app"
import { makeTheme } from "@/theme"
import { pasteText, pressKeys, renderApp, waitForFrameDriven } from "@test/support/render-ui"
import { freshConfigFile, freshSqliteDataFile, resolveTestServices, seedProject } from "@test/support/services-fixture"
import {
  parseTableViewState,
  serializeTableViewState,
  tableViewKey,
} from "@/explorer/view-state"

const TMP_ROOT = mkdtempSync(join(tmpdir(), "dient-features-"))

async function openUsers(setup: Awaited<ReturnType<typeof renderApp>>) {
  await pressKeys(setup, ["RETURN"])
  await setup.waitForFrame(f => f.includes("○ main"))
  await pressKeys(setup, ["j", "RETURN"])
  await setup.waitForFrame(f => f.includes("USERS") && f.includes("alice"))
}

const rows = (path: string): Array<{ id: number; name: string; email: string | null }> => {
  const db = new SqliteDatabase(path)
  const result = db
    .query<{ id: number; name: string; email: string | null }, []>("SELECT id, name, email FROM users ORDER BY id")
    .all()
  db.close()
  return result
}

const command = (text: string): string[] => [":", ...text, "RETURN"]

describe("explorer feature integration", () => {
  test("] cycles sort direction on the current column, then advances", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: freshSqliteDataFile() })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await pressKeys(setup, ["2"])

      await pressKeys(setup, ["]"])
      await setup.waitForFrame(f => f.includes("ID ▲"))

      await pressKeys(setup, ["]"])
      await setup.waitForFrame(f => f.includes("ID ▼"))

      await pressKeys(setup, ["]"])
      await setup.waitForFrame(f => !f.includes("ID ▲") && !f.includes("ID ▼"))

      await pressKeys(setup, ["]"])
      await setup.waitForFrame(f => f.includes("NAME ▲"))
    } finally {
      setup.renderer.destroy()
    }
  })

  test("--readonly blocks insert before the editor opens", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: freshSqliteDataFile() })
    const setup = await renderApp(
      <App theme={makeTheme("dark")} services={services.services} readOnly />
    )
    try {
      await openUsers(setup)
      await pressKeys(setup, ["2", "o"])
      await waitForFrameDriven(setup, f => f.includes("read-only"))
    } finally {
      setup.renderer.destroy()
    }
  })

  test(":export csv writes the current rows to a file", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: freshSqliteDataFile() })
    const target = join(TMP_ROOT, "users-export.csv")
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await pressKeys(setup, command(`export csv ${target}`))
      await waitForFrameDriven(setup, f => f.includes("exported 3 rows"))

      const text = readFileSync(target, "utf8")
      expect(text).toBe(
        "id,name,email\n1,alice,alice@example.com\n2,bob,bob@example.com\n3,carol,carol@example.com\n"
      )
    } finally {
      setup.renderer.destroy()
    }
  })

  test(":import inserts CSV rows into the open table", async () => {
    const dataPath = freshSqliteDataFile()
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: dataPath })
    const source = join(TMP_ROOT, "users-import.csv")
    writeFileSync(source, "id,name,email\n4,dave,dave@example.com\n", "utf8")

    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await pressKeys(setup, command(`import ${source}`))
      await waitForFrameDriven(setup, f => f.includes("inserted into users"))

      const all = rows(dataPath)
      expect(all).toHaveLength(4)
      expect(all[3]).toEqual({ id: 4, name: "dave", email: "dave@example.com" })
    } finally {
      setup.renderer.destroy()
    }
  })

  test("per-table view state persists sort, filter, and active column", async () => {
    const services = await resolveTestServices(freshConfigFile())
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const key = tableViewKey(seeded.connection.id, "users")
    const expected = { sort: { column: "id", dir: "desc" as const }, search: "bob", activeColumn: 1 }
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await pressKeys(setup, ["2"])
      await pressKeys(setup, ["]"])
      await setup.waitForFrame(f => f.includes("ID ▲"))
      await pressKeys(setup, ["]"])
      await setup.waitForFrame(f => f.includes("ID ▼"))
      await pressKeys(setup, ["/", ..."bob", "RETURN"])
      await setup.waitForFrame(f => f.includes("1 matches"))
      await pressKeys(setup, ["l"])

      let stored = null
      for (let attempt = 0; attempt < 100; attempt++) {
        stored = parseTableViewState(await Effect.runPromise(services.store.getSetting(key)))
        if (JSON.stringify(stored) === JSON.stringify(expected)) break
        await Bun.sleep(10)
      }
      expect(stored).toEqual(expected)
    } finally {
      setup.renderer.destroy()
    }
  })

  test("a stored view state restores sort, filter, and active column", async () => {
    const services = await resolveTestServices(freshConfigFile())
    const seeded = await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    await Effect.runPromise(
      services.store.setSetting(
        tableViewKey(seeded.connection.id, "users"),
        serializeTableViewState({ sort: { column: "id", dir: "desc" }, search: "bob", activeColumn: 1 })
      )
    )

    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await pressKeys(setup, ["RETURN"])
      await setup.waitForFrame(f => f.includes("○ main"))
      await pressKeys(setup, ["j", "RETURN"])
      await setup.waitForFrame(f => f.includes("ID ▼") && f.includes("bob@example.com"))
      /* The filter hint lives in the table pane's status line. */
      await pressKeys(setup, ["2"])
      await setup.waitForFrame(f => f.includes("1 matches"))

      /* The active column is drawn brighter than the other headers. */
      const nameHeader = setup
        .captureSpans()
        .lines.flatMap(line => line.spans)
        .find(span => span.text.startsWith("NAME"))
      expect(nameHeader).toBeDefined()
      expect(nameHeader!.fg.toInts()).toEqual(makeTheme("dark").colors.textBright.toInts())
    } finally {
      setup.renderer.destroy()
    }
  })

  test(":theme light applies the light theme and persists the override", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: freshSqliteDataFile() })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await pressKeys(setup, command("theme light"))
      await waitForFrameDriven(setup, f => f.includes("theme: light"))

      /* The table header paints `bgSurface`, which drifts toward a light tint
         in dark mode and a dark tint in light mode. Finding the light value
         proves the whole tree re-rendered, not just the toast. */
      const lightSurface = makeTheme("light").colors.bgSurface.toInts()
      const spans = setup.captureSpans().lines.flatMap(line => line.spans)
      expect(spans.some(span => JSON.stringify(span.bg.toInts()) === JSON.stringify(lightSurface))).toBe(true)

      let stored: string | undefined
      for (let attempt = 0; attempt < 100; attempt++) {
        stored = await Effect.runPromise(services.store.getSetting("theme.mode"))
        if (stored === "light") break
        await Bun.sleep(10)
      }
      expect(stored).toBe("light")
    } finally {
      setup.renderer.destroy()
    }
  })

  test("a stored theme override is applied on launch", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: freshSqliteDataFile() })
    await Effect.runPromise(services.store.setSetting("theme.mode", "light"))
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      const lightSurface = makeTheme("light").colors.bgSurface.toInts()
      const hasLightSurface = () =>
        setup
          .captureSpans()
          .lines.flatMap(line => line.spans)
          .some(span => JSON.stringify(span.bg.toInts()) === JSON.stringify(lightSurface))
      for (let attempt = 0; attempt < 50 && !hasLightSurface(); attempt++) await Bun.sleep(10)
      expect(hasLightSurface()).toBe(true)
    } finally {
      setup.renderer.destroy()
    }
  })

  test("Q opens the SQL console and Ctrl+Enter runs the query", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: freshSqliteDataFile() })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await pressKeys(setup, ["2", "SHIFT+q"])
      await setup.waitForFrame(f => f.includes("Ctrl+Enter run"))

      await pressKeys(setup, [..."select name from users where id = 2"])
      await pressKeys(setup, ["CTRL+RETURN"])
      await waitForFrameDriven(setup, f => f.includes("query returned 1 row") && f.includes("bob"))
    } finally {
      setup.renderer.destroy()
    }
  })

  test("SQL console pastes multi-line text verbatim through bracketed paste", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: freshSqliteDataFile() })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await pressKeys(setup, ["2"])
      await pressKeys(setup, ["SHIFT+q"])
      await setup.waitForFrame(f => f.includes("Ctrl+Enter run"))

      await pasteText(setup, "select name\nfrom users where id = 2")
      const pasted = await setup.waitForFrame(
        f => f.includes("1 │ select name") && f.includes("2 │ from users where id = 2")
      )
      expect(pasted).toContain("2 │ from users where id = 2")

      await pressKeys(setup, ["CTRL+RETURN"])
      await waitForFrameDriven(setup, f => f.includes("query returned 1 row") && f.includes("bob"))
    } finally {
      setup.renderer.destroy()
    }
  })

  test("SQL console Ctrl+V and p paste the last yanked table", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: freshSqliteDataFile() })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await pressKeys(setup, ["2"])
      await pressKeys(setup, ["SHIFT+v"])
      await setup.waitForFrame(f => f.includes("VISUAL"))
      await pressKeys(setup, ["y"])
      await waitForFrameDriven(setup, f =>
        /copied 1 row to the clipboard|could not write to the clipboard/.test(f)
      )

      await pressKeys(setup, ["SHIFT+q"])
      await setup.waitForFrame(f => f.includes("Ctrl+Enter run"))
      await pressKeys(setup, ["CTRL+v"])
      const pastedByCtrlV = await waitForFrameDriven(setup, f => f.includes("| id") && f.includes("| name"))
      expect(pastedByCtrlV).toContain("alice@example.com")

      /* Esc leaves INSERT for NORMAL; a second Esc closes the console. The
         yanked table stays as this connection's draft when it reopens. */
      await pressKeys(setup, ["ESCAPE"])
      await setup.waitForFrame(f => f.includes("SQL · main · NORMAL"))
      await pressKeys(setup, ["ESCAPE"])
      await setup.waitForFrame(f => !f.includes("Ctrl+Enter run"))

      await pressKeys(setup, ["SHIFT+q"])
      await setup.waitForFrame(f => f.includes("Ctrl+Enter run"))
      const reopened = await setup.waitForFrame(f => f.includes("1 │| id"))
      expect(reopened).toContain("alice@example.com")
      /* Clear the restored draft with Vim operators: Esc, gg, dG. */
      await pressKeys(setup, ["ESCAPE", "g", "g", "d", "SHIFT+G"])
      await setup.waitForFrame(f => !f.includes("| email"))
      await pressKeys(setup, ["ESCAPE"])
      await setup.waitForFrame(f => !f.includes("Ctrl+Enter run"))

      await pressKeys(setup, ["SHIFT+q"])
      await setup.waitForFrame(f => f.includes("Ctrl+Enter run"))
      await pressKeys(setup, ["p"])
      const pastedByP = await setup.waitForFrame(f => f.includes("| id") && f.includes("| name"))
      expect(pastedByP).toContain("alice@example.com")
    } finally {
      setup.renderer.destroy()
    }
  })

  test("command line accepts bracketed paste", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: freshSqliteDataFile() })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await pressKeys(setup, [":"])
      await pasteText(setup, "settings")
      await pressKeys(setup, ["RETURN"])
      await setup.waitForFrame(f => f.includes("SETTINGS"))
    } finally {
      setup.renderer.destroy()
    }
  })

  test("legacy terminals run with Ctrl+J/Alt+Enter and close with Esc", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: freshSqliteDataFile() })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />, {
      kittyKeyboard: false,
    })
    try {
      await openUsers(setup)
      await pressKeys(setup, ["2"])
      await pressKeys(setup, ["SHIFT+q"])
      await setup.waitForFrame(f => f.includes("Ctrl+Enter run"))
      await pressKeys(setup, [..."select 'ctrl_j' as v"])
      await pressKeys(setup, ["CTRL+j"])
      await setup.waitForFrame(f => f.includes("ctrl_j") && f.includes("query returned 1 row"))

      await pressKeys(setup, ["SHIFT+q"])
      await setup.waitForFrame(f => f.includes("Ctrl+Enter run"))
      /* The previous query survives as the draft; Ctrl+U clears the line. */
      await pressKeys(setup, ["CTRL+u"])
      await pressKeys(setup, [..."select 'alt_enter' as v"])
      await pressKeys(setup, ["ALT+RETURN"])
      await setup.waitForFrame(f => f.includes("alt_enter") && f.includes("query returned 1 row"))

      await pressKeys(setup, ["SHIFT+q"])
      await setup.waitForFrame(f => f.includes("Ctrl+Enter run"))
      /* Esc leaves INSERT; a raw legacy ESC settles only after OpenTUI's 20ms
         sequence timeout, then a second Esc closes from NORMAL. */
      await pressKeys(setup, ["ESCAPE"])
      await Bun.sleep(60)
      await setup.waitForFrame(f => f.includes("SQL · main · NORMAL"))
      await pressKeys(setup, ["ESCAPE"])
      await Bun.sleep(60)
      await setup.waitForFrame(f => !f.includes("Ctrl+Enter run"))
    } finally {
      setup.renderer.destroy()
    }
  })

  test("page filter accepts bracketed paste", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: freshSqliteDataFile() })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await pressKeys(setup, ["2"])
      await pressKeys(setup, ["/"])
      await pasteText(setup, "bob")
      await pressKeys(setup, ["RETURN"])
      const frame = await setup.waitForFrame(f => f.includes("1 matches"))
      expect(frame).toContain("bob")
      expect(frame).not.toContain("alice@example.com")
    } finally {
      setup.renderer.destroy()
    }
  })
})
