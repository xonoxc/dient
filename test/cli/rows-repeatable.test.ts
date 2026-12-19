import { describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { runCliForTest, parseEnvelope } from "../support/cli-fixture"
import { freshConfigFile, resolveTestServices, seedProject } from "../support/services-fixture"

const createDataFile = (): string => {
  const path = join(mkdtempSync(join(tmpdir(), "dient-rows-")), "data.db")
  const db = new Database(path)
  db.run(`CREATE TABLE items (
    a INTEGER NOT NULL,
    b TEXT NOT NULL,
    val TEXT,
    qty INTEGER,
    active BOOLEAN,
    required TEXT NOT NULL,
    PRIMARY KEY (a, b)
  )`)
  const insertItem = db.prepare(
    "INSERT INTO items (a, b, val, qty, active, required) VALUES (?, ?, ?, ?, ?, ?)"
  )
  insertItem.run(1, "x", "first", 10, 1, "r1")
  insertItem.run(1, "y", "second", 20, 0, "r2")
  insertItem.run(2, "x", "third", 30, 1, "r3")
  insertItem.run(3, "k=1 v", "equals", 40, 0, "r4")

  db.run(`CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT,
    age INTEGER,
    active BOOLEAN,
    note TEXT
  )`)
  const insertUser = db.prepare(
    "INSERT INTO users (name, email, age, active, note) VALUES (?, ?, ?, ?, ?)"
  )
  insertUser.run("alice", "alice@example.com", 30, 1, "n1")
  insertUser.run("bob", "bob@example.com", 40, 0, null)
  db.close()
  return path
}

const setupFixture = async () => {
  const configPath = freshConfigFile()
  const dataPath = createDataFile()
  const { store } = await resolveTestServices(configPath)
  const seeded = await seedProject(store, {
    name: "demo",
    database: "main",
    engine: "sqlite",
    filename: dataPath,
  })
  const readonlyConnection = await Effect.runPromise(
    store.createConnection({
      databaseId: seeded.database.id,
      filename: dataPath,
      readOnly: true,
    })
  )
  return {
    configPath,
    dataPath,
    ref: seeded.connection.id,
    readonlyRef: readonlyConnection.id,
  }
}

const rowsIn = (dataPath: string, sql: string): Array<Record<string, unknown>> => {
  const db = new Database(dataPath, { readonly: true })
  try {
    return db.query(sql).all() as Array<Record<string, unknown>>
  } finally {
    db.close()
  }
}

const invoke = async (
  configPath: string,
  argv: ReadonlyArray<string>,
  options: { readonly stdin?: string } = {}
) => {
  const result = await runCliForTest(["--config", configPath, ...argv], {
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
  })
  const envelope = result.stdout.length > 0 ? parseEnvelope(result.stdout) : null
  return { ...result, envelope }
}

describe("rows repeatable flags", () => {
  test("rows get resolves composite primary keys in any order", async () => {
    const { configPath, ref } = await setupFixture()
    const result = await invoke(configPath, [
      "rows",
      "get",
      ref,
      "items",
      "--key",
      "b=x",
      "--key",
      "a=1",
    ])
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    expect(result.envelope).toEqual({
      ok: true,
      data: {
        table: "items",
        row: {
          a: 1,
          b: "x",
          val: "first",
          qty: 10,
          active: 1,
          required: "r1",
        },
      },
    })
  })

  test("rows get splits values on the first = and preserves spaces", async () => {
    const { configPath, ref } = await setupFixture()
    const result = await invoke(configPath, [
      "rows",
      "get",
      ref,
      "items",
      "--key",
      "a=3",
      "--key",
      "b=k=1 v",
    ])
    expect(result.exitCode).toBe(0)
    const envelope = result.envelope
    expect(envelope?.ok).toBe(true)
    const data = envelope?.data as { table: string; row: Record<string, unknown> }
    expect(data.table).toBe("items")
    expect(data.row.a).toBe(3)
    expect(data.row.b).toBe("k=1 v")
    expect(data.row.val).toBe("equals")
  })

  test("inline --key=column=value flags also parse through effect/cli", async () => {
    const { configPath, ref } = await setupFixture()
    const result = await invoke(configPath, [
      "rows",
      "get",
      ref,
      "items",
      "--key=a=3",
      "--key=b=k=1 v",
    ])
    expect(result.exitCode).toBe(0)
    const data = result.envelope?.data as { row: Record<string, unknown> }
    expect(data.row.b).toBe("k=1 v")
  })

  test("rows get rejects duplicate key flags", async () => {
    const { configPath, ref } = await setupFixture()
    const result = await invoke(configPath, [
      "rows",
      "get",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "a=2",
      "--key",
      "b=x",
    ])
    expect(result.exitCode).toBe(2)
    expect(result.envelope?.ok).toBe(false)
    expect(result.envelope?.error?.code).toBe("usage")
    expect(result.envelope?.error?.message).toContain('duplicate --key column "a"')
  })

  test("rows get rejects missing and extra primary-key components", async () => {
    const { configPath, ref } = await setupFixture()
    const missing = await invoke(configPath, [
      "rows",
      "get",
      ref,
      "items",
      "--key",
      "a=1",
    ])
    expect(missing.exitCode).toBe(2)
    expect(missing.envelope?.error?.code).toBe("usage")
    expect(missing.envelope?.error?.message).toContain("missing primary-key column(s): b")

    const extra = await invoke(configPath, [
      "rows",
      "get",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=x",
      "--key",
      "val=first",
    ])
    expect(extra.exitCode).toBe(2)
    expect(extra.envelope?.error?.code).toBe("usage")
    expect(extra.envelope?.error?.message).toContain("non-primary-key column(s): val")
  })

  test("rows get validates numeric keys and rejects NULL keys", async () => {
    const { configPath, ref } = await setupFixture()
    const badNumber = await invoke(configPath, [
      "rows",
      "get",
      ref,
      "items",
      "--key",
      "a=abc",
      "--key",
      "b=x",
    ])
    expect(badNumber.exitCode).toBe(2)
    expect(badNumber.envelope?.error?.code).toBe("usage")
    expect(badNumber.envelope?.error?.message).toContain('column "a" expects a number')

    const nullKey = await invoke(configPath, [
      "rows",
      "get",
      ref,
      "items",
      "--key",
      "a=NULL",
      "--key",
      "b=x",
    ])
    expect(nullKey.exitCode).toBe(2)
    expect(nullKey.envelope?.error?.code).toBe("usage")
    expect(nullKey.envelope?.error?.message).toContain("cannot be NULL")
  })

  test("rows update applies multiple --set columns in order on a composite key", async () => {
    const { configPath, dataPath, ref } = await setupFixture()
    const result = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "b=x",
      "--key",
      "a=1",
      "--set",
      "val=updated",
      "--set",
      "qty=99",
      "--set",
      "active=0",
    ])
    expect(result.exitCode).toBe(0)
    expect(result.envelope).toEqual({
      ok: true,
      data: {
        table: "items",
        key: { a: 1, b: "x" },
        updates: [
          { column: "val", value: "updated" },
          { column: "qty", value: 99 },
          { column: "active", value: false },
        ],
      },
    })
    const rows = rowsIn(dataPath, "SELECT * FROM items ORDER BY a, b")
    expect(rows.find(row => row.a === 1 && row.b === "x")).toMatchObject({
      val: "updated",
      qty: 99,
      active: 0,
    })
    expect(rows.find(row => row.a === 1 && row.b === "y")).toMatchObject({
      val: "second",
      qty: 20,
      active: 0,
    })
  })

  test("rows update preserves = and spaces in --set values via argv array", async () => {
    const { configPath, dataPath, ref } = await setupFixture()
    const result = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=y",
      "--set=val=x=y z",
      "--set",
      "required= spaced ",
    ])
    expect(result.exitCode).toBe(0)
    expect(result.envelope?.data).toMatchObject({
      updates: [
        { column: "val", value: "x=y z" },
        { column: "required", value: " spaced " },
      ],
    })
    const row = rowsIn(dataPath, "SELECT val, required FROM items WHERE a = 1 AND b = 'y'")[0]
    expect(row).toEqual({ val: "x=y z", required: " spaced " })
  })

  test("rows update rejects duplicate --set columns and PK changes", async () => {
    const { configPath, dataPath, ref } = await setupFixture()
    const duplicate = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=x",
      "--set",
      "val=one",
      "--set",
      "val=two",
    ])
    expect(duplicate.exitCode).toBe(2)
    expect(duplicate.envelope?.error?.code).toBe("usage")
    expect(duplicate.envelope?.error?.message).toContain('duplicate --set column "val"')

    const pk = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=x",
      "--set",
      "a=9",
    ])
    expect(pk.exitCode).toBe(2)
    expect(pk.envelope?.error?.code).toBe("usage")
    expect(pk.envelope?.error?.message).toContain('cannot change primary-key column "a"')

    const row = rowsIn(dataPath, "SELECT val FROM items WHERE a = 1 AND b = 'x'")[0]
    expect(row).toEqual({ val: "first" })
  })

  test("rows update validates numeric, boolean, and NULL values before writing", async () => {
    const { configPath, dataPath, ref } = await setupFixture()
    const badNumber = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=x",
      "--set",
      "val=changed",
      "--set",
      "qty=abc",
    ])
    expect(badNumber.exitCode).toBe(2)
    expect(badNumber.envelope?.error?.code).toBe("usage")
    expect(badNumber.envelope?.error?.message).toContain('column "qty" expects a number')

    const badBool = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=x",
      "--set",
      "active=maybe",
    ])
    expect(badBool.exitCode).toBe(2)
    expect(badBool.envelope?.error?.code).toBe("usage")
    expect(badBool.envelope?.error?.message).toContain('column "active" expects true/false')

    const badNull = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=x",
      "--set",
      "required=NULL",
    ])
    expect(badNull.exitCode).toBe(2)
    expect(badNull.envelope?.error?.code).toBe("usage")
    expect(badNull.envelope?.error?.message).toContain('column "required" is not nullable')

    const row = rowsIn(dataPath, "SELECT val, qty, active FROM items WHERE a = 1 AND b = 'x'")[0]
    expect(row).toEqual({ val: "first", qty: 10, active: 1 })
  })

  test("rows update allows NULL only on nullable columns and empty string", async () => {
    const { configPath, dataPath, ref } = await setupFixture()
    const result = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=y",
      "--set",
      "val=NULL",
      "--set",
      "required=",
      "--set",
      "active=true",
    ])
    expect(result.exitCode).toBe(0)
    const row = rowsIn(dataPath, "SELECT val, required, active FROM items WHERE a = 1 AND b = 'y'")[0]
    expect(row).toEqual({ val: null, required: "", active: 1 })
  })

  test("rows update preserves --values and enforces mutual exclusion with --set", async () => {
    const { configPath, dataPath, ref } = await setupFixture()
    const jsonUpdate = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=2",
      "--key",
      "b=x",
      "--values",
      '{"val":"via-json","qty":5,"active":true}',
    ])
    expect(jsonUpdate.exitCode).toBe(0)
    expect(jsonUpdate.envelope?.data).toMatchObject({
      updates: [
        { column: "val", value: "via-json" },
        { column: "qty", value: 5 },
        { column: "active", value: true },
      ],
    })

    const both = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=2",
      "--key",
      "b=x",
      "--set",
      "val=from-set",
      "--values",
      '{"val":"from-json"}',
    ])
    expect(both.exitCode).toBe(2)
    expect(both.envelope?.error?.code).toBe("usage")
    expect(both.envelope?.error?.message).toContain("--set")
    expect(both.envelope?.error?.message).toContain("--values")
    const row = rowsIn(dataPath, "SELECT val FROM items WHERE a = 2 AND b = 'x'")[0]
    expect(row).toEqual({ val: "via-json" })
  })

  test("rows update supports --values-file and rejects mixing value sources", async () => {
    const { configPath, dataPath, ref } = await setupFixture()
    const dir = mkdtempSync(join(tmpdir(), "dient-values-"))
    const valuesPath = join(dir, "values.json")
    writeFileSync(valuesPath, '{"val":"from-file","qty":7}', "utf8")

    const fromFile = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=2",
      "--key",
      "b=x",
      "--values-file",
      valuesPath,
    ])
    expect(fromFile.exitCode).toBe(0)
    expect(fromFile.envelope?.data).toMatchObject({
      updates: [
        { column: "val", value: "from-file" },
        { column: "qty", value: 7 },
      ],
    })

    const fromStdin = await invoke(
      configPath,
      [
        "rows",
        "update",
        ref,
        "items",
        "--key",
        "a=2",
        "--key",
        "b=x",
        "--values-file",
        "-",
      ],
      { stdin: '{"val":"from-stdin"}' }
    )
    expect(fromStdin.exitCode).toBe(0)
    expect(fromStdin.envelope?.data).toMatchObject({
      updates: [{ column: "val", value: "from-stdin" }],
    })

    const bothValues = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=2",
      "--key",
      "b=x",
      "--values",
      '{"val":"a"}',
      "--values-file",
      valuesPath,
    ])
    expect(bothValues.exitCode).toBe(2)
    expect(bothValues.envelope?.error?.code).toBe("usage")
    expect(bothValues.envelope?.error?.message).toContain("--values")
    expect(bothValues.envelope?.error?.message).toContain("--values-file")

    const row = rowsIn(dataPath, "SELECT val FROM items WHERE a = 2 AND b = 'x'")[0]
    expect(row).toEqual({ val: "from-stdin" })
  })

  test("rows update with no changes reports no_changes", async () => {
    const { configPath, ref } = await setupFixture()
    const noFlags = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=x",
    ])
    expect(noFlags.exitCode).toBe(2)
    expect(noFlags.envelope?.error?.code).toBe("no_changes")

    const emptyJson = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=x",
      "--values",
      "{}",
    ])
    expect(emptyJson.exitCode).toBe(2)
    expect(emptyJson.envelope?.error?.code).toBe("no_changes")
  })

  test("rows update refuses read-only session and connection without writing", async () => {
    const { configPath, dataPath, ref, readonlyRef } = await setupFixture()
    const session = await invoke(configPath, [
      "--readonly",
      "rows",
      "update",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=x",
      "--set",
      "val=blocked",
    ])
    expect(session.exitCode).toBe(4)
    expect(session.envelope?.error?.code).toBe("read_only")

    const connection = await invoke(configPath, [
      "rows",
      "update",
      readonlyRef,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=x",
      "--set",
      "val=blocked",
    ])
    expect(connection.exitCode).toBe(4)
    expect(connection.envelope?.error?.code).toBe("read_only")

    const row = rowsIn(dataPath, "SELECT val FROM items WHERE a = 1 AND b = 'x'")[0]
    expect(row).toEqual({ val: "first" })
  })

  test("rows duplicate copies a row and applies multiple --set overrides", async () => {
    const { configPath, dataPath, ref } = await setupFixture()
    const result = await invoke(configPath, [
      "rows",
      "duplicate",
      ref,
      "users",
      "--key",
      "id=1",
      "--set",
      "name=alice copy",
      "--set",
      "email=a=b c@example.com",
      "--set",
      "active=0",
    ])
    expect(result.exitCode).toBe(0)
    expect(result.envelope).toEqual({
      ok: true,
      data: { table: "users", inserted: 1, sourceKey: { id: 1 } },
    })
    const rows = rowsIn(dataPath, "SELECT * FROM users ORDER BY id")
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({
      id: 1,
      name: "alice",
      email: "alice@example.com",
    })
    expect(rows[2]).toMatchObject({
      name: "alice copy",
      email: "a=b c@example.com",
      age: 30,
      active: 0,
      note: "n1",
    })
  })

  test("rows duplicate validates keys, rejects PK overrides, and enforces read-only", async () => {
    const { configPath, dataPath, readonlyRef, ref } = await setupFixture()
    const missing = await invoke(configPath, [
      "rows",
      "duplicate",
      ref,
      "items",
      "--key",
      "a=1",
    ])
    expect(missing.exitCode).toBe(2)
    expect(missing.envelope?.error?.code).toBe("usage")
    expect(missing.envelope?.error?.message).toContain("missing primary-key column(s): b")

    const duplicateKey = await invoke(configPath, [
      "rows",
      "duplicate",
      ref,
      "users",
      "--key",
      "id=1",
      "--key",
      "id=2",
    ])
    expect(duplicateKey.exitCode).toBe(2)
    expect(duplicateKey.envelope?.error?.code).toBe("usage")
    expect(duplicateKey.envelope?.error?.message).toContain('duplicate --key column "id"')

    const pkOverride = await invoke(configPath, [
      "rows",
      "duplicate",
      ref,
      "users",
      "--key",
      "id=1",
      "--set",
      "id=9",
    ])
    expect(pkOverride.exitCode).toBe(2)
    expect(pkOverride.envelope?.error?.code).toBe("usage")
    expect(pkOverride.envelope?.error?.message).toContain('cannot change primary-key column "id"')

    const readonly = await invoke(configPath, [
      "rows",
      "duplicate",
      readonlyRef,
      "users",
      "--key",
      "id=1",
      "--set",
      "name=blocked",
    ])
    expect(readonly.exitCode).toBe(4)
    expect(readonly.envelope?.error?.code).toBe("read_only")

    const rows = rowsIn(dataPath, "SELECT * FROM users")
    expect(rows).toHaveLength(2)
  })

  test("rows duplicate supports --values and --values-file mutually exclusively", async () => {
    const { configPath, dataPath, ref } = await setupFixture()
    const dir = mkdtempSync(join(tmpdir(), "dient-values-"))
    const valuesPath = join(dir, "duplicate.json")
    writeFileSync(valuesPath, '{"name":"from-file","age":55}', "utf8")

    const fileDup = await invoke(configPath, [
      "rows",
      "duplicate",
      ref,
      "users",
      "--key",
      "id=1",
      "--values-file",
      valuesPath,
    ])
    expect(fileDup.exitCode).toBe(0)
    const afterFile = rowsIn(dataPath, "SELECT * FROM users ORDER BY id")
    expect(afterFile).toHaveLength(3)
    expect(afterFile[2]).toMatchObject({ name: "from-file", age: 55, email: "alice@example.com" })

    const jsonDup = await invoke(configPath, [
      "rows",
      "duplicate",
      ref,
      "users",
      "--key",
      "id=1",
      "--values",
      '{"name":"from-json"}',
    ])
    expect(jsonDup.exitCode).toBe(0)
    const afterJson = rowsIn(dataPath, "SELECT * FROM users ORDER BY id")
    expect(afterJson).toHaveLength(4)
    expect(afterJson[3]).toMatchObject({ name: "from-json", age: 30 })

    const both = await invoke(configPath, [
      "rows",
      "duplicate",
      ref,
      "users",
      "--key",
      "id=1",
      "--set",
      "name=a",
      "--values",
      '{"name":"b"}',
    ])
    expect(both.exitCode).toBe(2)
    expect(both.envelope?.error?.code).toBe("usage")
    expect(rowsIn(dataPath, "SELECT * FROM users")).toHaveLength(4)
  })

  test("rows delete requires --yes and deletes only the composite-key row", async () => {
    const { configPath, dataPath, ref } = await setupFixture()
    const missingYes = await invoke(configPath, [
      "rows",
      "delete",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=y",
    ])
    expect(missingYes.exitCode).toBe(2)
    expect(missingYes.envelope?.error?.code).toBe("confirmation_required")
    expect(rowsIn(dataPath, "SELECT * FROM items")).toHaveLength(4)

    const deleted = await invoke(configPath, [
      "rows",
      "delete",
      ref,
      "items",
      "--key",
      "b=y",
      "--key",
      "a=1",
      "--yes",
    ])
    expect(deleted.exitCode).toBe(0)
    expect(deleted.envelope).toEqual({
      ok: true,
      data: { table: "items", deleted: 1, key: { a: 1, b: "y" } },
    })
    const remaining = rowsIn(dataPath, "SELECT a, b FROM items ORDER BY a, b")
    expect(remaining).toEqual([
      { a: 1, b: "x" },
      { a: 2, b: "x" },
      { a: 3, b: "k=1 v" },
    ])
  })

  test("rows delete rejects duplicate/missing keys and refuses read-only", async () => {
    const { configPath, dataPath, ref, readonlyRef } = await setupFixture()
    const duplicate = await invoke(configPath, [
      "rows",
      "delete",
      ref,
      "items",
      "--key",
      "a=1",
      "--key",
      "a=2",
      "--key",
      "b=x",
      "--yes",
    ])
    expect(duplicate.exitCode).toBe(2)
    expect(duplicate.envelope?.error?.code).toBe("usage")
    expect(duplicate.envelope?.error?.message).toContain('duplicate --key column "a"')

    const missing = await invoke(configPath, [
      "rows",
      "delete",
      ref,
      "items",
      "--key",
      "a=1",
      "--yes",
    ])
    expect(missing.exitCode).toBe(2)
    expect(missing.envelope?.error?.code).toBe("usage")
    expect(missing.envelope?.error?.message).toContain("missing primary-key column(s): b")

    const readonly = await invoke(configPath, [
      "rows",
      "delete",
      readonlyRef,
      "items",
      "--key",
      "a=1",
      "--key",
      "b=x",
      "--yes",
    ])
    expect(readonly.exitCode).toBe(4)
    expect(readonly.envelope?.error?.code).toBe("read_only")
    expect(rowsIn(dataPath, "SELECT * FROM items")).toHaveLength(4)
  })

  test("existing single-key and single-set behavior is preserved", async () => {
    const { configPath, dataPath, ref } = await setupFixture()
    const update = await invoke(configPath, [
      "rows",
      "update",
      ref,
      "users",
      "--key",
      "id=2",
      "--set",
      "name=bobby",
    ])
    expect(update.exitCode).toBe(0)
    expect(update.envelope?.data).toEqual({
      table: "users",
      key: { id: 2 },
      updates: [{ column: "name", value: "bobby" }],
    })

    const get = await invoke(configPath, [
      "rows",
      "get",
      ref,
      "users",
      "--key",
      "id=2",
    ])
    expect(get.exitCode).toBe(0)
    expect(get.envelope?.data).toMatchObject({
      table: "users",
      row: { id: 2, name: "bobby" },
    })

    const deleted = await invoke(configPath, [
      "rows",
      "delete",
      ref,
      "users",
      "--key",
      "id=2",
      "--yes",
    ])
    expect(deleted.exitCode).toBe(0)
    expect(rowsIn(dataPath, "SELECT id FROM users")).toEqual([{ id: 1 }])
  })
})
