/**
 * Insert/duplicate rows: the pure `$EDITOR` draft format, plus end-to-end
 * checks that `o` and `O` write through the same editor path as row editing.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Database as SqliteDatabase } from "bun:sqlite"
import App from "@/app"
import { makeTheme } from "@/theme"
import {
  buildInsert,
  insertDraft,
  parseRowInsert,
  serializeInsertRow,
} from "@/editor/row-insert"
import type { TableColumn } from "@/inspector/types"
import { pressKeys, renderApp, waitForFrameDriven } from "@test/support/render-ui"
import { freshConfigFile, freshSqliteDataFile, resolveTestServices, seedProject } from "@test/support/services-fixture"

const USERS: ReadonlyArray<TableColumn> = [
  { name: "id", type: "INTEGER", nullable: false },
  { name: "name", type: "TEXT", nullable: false },
  { name: "email", type: "TEXT", nullable: true },
]
const PK = ["id"]
const ALICE = { id: 1, name: "alice", email: "alice@example.com" }

describe("insert drafts", () => {
  test("a blank draft has no values, so every column renders DEFAULT", () => {
    expect(insertDraft(USERS, PK)).toEqual({})
    const text = serializeInsertRow(USERS, insertDraft(USERS, PK))
    expect(text).toContain("id: DEFAULT")
    expect(text).toContain("name: DEFAULT")
    expect(text).toContain("email: DEFAULT")
  })

  test("a duplicate copies every non-PK value and leaves the key to the engine", () => {
    expect(insertDraft(USERS, PK, ALICE)).toEqual({ name: "alice", email: "alice@example.com" })
    const text = serializeInsertRow(USERS, insertDraft(USERS, PK, ALICE))
    expect(text).toContain("id: DEFAULT")
    expect(text).toContain("name: alice")
    expect(text).toContain("email: alice@example.com")
  })

  test("nulls and empty strings survive the draft", () => {
    const draft = insertDraft(USERS, PK, { name: "", email: null })
    const text = serializeInsertRow(USERS, draft)
    expect(text).toContain('name: ""')
    expect(text).toContain("email: NULL")
  })
})

describe("parseRowInsert", () => {
  test("parses typed values in table order and ignores comments", () => {
    const result = parseRowInsert("# header\nname: amy\nid: 9\nemail: amy@example.com\n", USERS)
    expect(result).toEqual({
      ok: true,
      values: [
        { column: "id", param: 9 },
        { column: "name", param: "amy" },
        { column: "email", param: "amy@example.com" },
      ],
    })
  })

  test("DEFAULT omits a column so the database assigns it", () => {
    const result = parseRowInsert("id: DEFAULT\nname: amy\nemail: NULL\n", USERS)
    expect(result).toEqual({
      ok: true,
      values: [
        { column: "name", param: "amy" },
        { column: "email", param: null },
      ],
    })
  })

  test("quoted empty string is an empty value, not a missing one", () => {
    const result = parseRowInsert('name: ""\n', USERS)
    expect(result).toEqual({ ok: true, values: [{ column: "name", param: "" }] })
  })

  test("unknown, duplicate, and empty values fail with a line number", () => {
    expect(parseRowInsert("nope: 1\n", USERS)).toEqual({ ok: false, error: 'line 1: unknown column "nope"' })
    expect(parseRowInsert("name: a\nname: b\n", USERS)).toEqual({ ok: false, error: 'line 2: duplicate column "name"' })
    expect(parseRowInsert("name:\n", USERS)).toEqual({ ok: false, error: 'line 1: empty value for column "name"' })
  })

  test("NULL for a NOT NULL column fails", () => {
    expect(parseRowInsert("name: NULL\n", USERS)).toEqual({
      ok: false,
      error: 'line 1: column "name" cannot be NULL',
    })
  })

  test("numeric validation still applies", () => {
    expect(parseRowInsert("id: abc\n", USERS)).toEqual({
      ok: false,
      error: 'line 1: "id" expects a number',
    })
  })

  test("an all-DEFAULT file has nothing to insert", () => {
    expect(parseRowInsert("id: DEFAULT\nname: DEFAULT\nemail: DEFAULT\n", USERS)).toEqual({ ok: true, values: [] })
  })
})

describe("buildInsert", () => {
  test("quotes identifiers and parameterizes every value", () => {
    expect(
      buildInsert("mysql", "users", [
        { column: "name", param: "amy" },
        { column: "email", param: null },
      ])
    ).toEqual({
      sql: "INSERT INTO `users` (`name`, `email`) VALUES (?, ?)",
      params: ["amy", null],
    })
  })
})

const TMP_ROOT = mkdtempSync(join(tmpdir(), "dient-insert-test-"))
const installEditor = (name: string, body: string): string => {
  const file = join(TMP_ROOT, name)
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return file
}

let previousEditor: string | undefined
const setEditor = (program: string): void => {
  previousEditor = process.env.EDITOR
  process.env.EDITOR = program
}
afterEach(() => {
  if (previousEditor === undefined) delete process.env.EDITOR
  else process.env.EDITOR = previousEditor
})

async function openUsers(setup: Awaited<ReturnType<typeof renderApp>>) {
  await pressKeys(setup, ["RETURN"])
  await setup.waitForFrame(f => f.includes("○ main"))
  await pressKeys(setup, ["j", "RETURN"])
  await setup.waitForFrame(f => f.includes("▌ USERS") && f.includes("alice"))
}

const rows = (path: string): Array<{ id: number; name: string; email: string | null }> => {
  const db = new SqliteDatabase(path)
  const result = db.query<{ id: number; name: string; email: string | null }, []>(
    "SELECT id, name, email FROM users ORDER BY id"
  ).all()
  db.close()
  return result
}

describe("$EDITOR insert/duplicate", () => {
  test("o inserts a new row and reloads the page", async () => {
    const dataPath = freshSqliteDataFile()
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: dataPath })
    setEditor(
      installEditor(
        "insert.sh",
        `cat > "$1" <<'DIENTEOF'\nid: DEFAULT\nname: dave\nemail: dave@example.com\nDIENTEOF`
      )
    )
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await pressKeys(setup, ["o"])
      await waitForFrameDriven(setup, f => f.includes("inserted into users") && f.includes("dave"))

      const all = rows(dataPath)
      expect(all).toHaveLength(4)
      expect(all[3]).toEqual({ id: 4, name: "dave", email: "dave@example.com" })
    } finally {
      setup.renderer.destroy()
    }
  })

  test("O duplicates the cursor row without copying its primary key", async () => {
    const dataPath = freshSqliteDataFile()
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: dataPath })
    setEditor(
      installEditor(
        "duplicate.sh",
        `sed -i 's/^name: alice$/name: alicia/' "$1"`
      )
    )
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await pressKeys(setup, ["O"])
      await waitForFrameDriven(setup, f => f.includes("inserted into users") && f.includes("alicia"))

      const all = rows(dataPath)
      expect(all).toHaveLength(4)
      expect(all[3]).toEqual({ id: 4, name: "alicia", email: "alice@example.com" })
    } finally {
      setup.renderer.destroy()
    }
  })

  test("a malformed insert file changes nothing", async () => {
    const dataPath = freshSqliteDataFile()
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, { name: "demo", database: "main", engine: "sqlite", filename: dataPath })
    setEditor(installEditor("bad.sh", `printf 'nope: 1\\n' > "$1"`))
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await openUsers(setup)
      await pressKeys(setup, ["o"])
      await waitForFrameDriven(setup, f => f.includes('unknown column "nope"'))
      expect(rows(dataPath)).toHaveLength(3)
    } finally {
      setup.renderer.destroy()
    }
  })
})
