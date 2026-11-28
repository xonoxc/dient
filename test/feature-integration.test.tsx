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
import App from "@/app"
import { makeTheme } from "@/theme"
import { pressKeys, renderApp, waitForFrameDriven } from "@test/support/render-ui"
import { freshConfigFile, freshSqliteDataFile, resolveTestServices, seedProject } from "@test/support/services-fixture"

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
})
