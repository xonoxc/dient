import { describe, expect, test } from "bun:test"
import { actionMetadata, redactAppValue } from "@/app-control/protocol"

describe("app control protocol", () => {
  test("redacts password fields and URI credentials recursively", () => {
    const redacted = redactAppValue({
      connection: { id: "c1", password: "hunter2", host: "db.local" },
      nested: [
        { password: "another", uri: "postgres://alice:secret@db.local/app?ssl=true" },
        { password: "", token: "kept" },
      ],
      form: { values: { password: "typed-secret" } },
      text: "redis://:redis-pass@cache:6379/0",
    }) as Record<string, any>
    expect(redacted.connection).toEqual({ id: "c1", password: "***", host: "db.local" })
    expect(redacted.nested[0].password).toBe("***")
    expect(redacted.nested[0].uri).toBe("postgres://alice:***@db.local/app?ssl=true")
    expect(redacted.nested[1].password).toBe("")
    expect(redacted.form.values.password).toBe("***")
    expect(redacted.text).toBe("redis://:***@cache:6379/0")
  })

  test("action metadata normalizes optional flags", () => {
    const metadata = actionMetadata("explorer", {
      name: "explorer.focus",
      summary: "Focus a panel",
      run: () => null,
    })
    expect(metadata).toEqual({
      name: "explorer.focus",
      controller: "explorer",
      summary: "Focus a panel",
      mutating: false,
      requiresConfirmation: false,
      args: {},
    })
  })
})
