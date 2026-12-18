import { describe, expect, test } from "bun:test"
import { ConfigError } from "@/config"
import { ConnectionError, QueryError } from "@/drivers/types"
import { IdentifierError } from "@/query/identifier"
import { UpdateError } from "@/update/errors"
import { mapError } from "@/cli/error-map"
import { CliFailure } from "@/cli/errors"

describe("error mapping", () => {
  test("CliFailure passes through with code and hint", () => {
    const original = new CliFailure({ code: "read_only", message: "locked", hint: "use a write session" })
    const mapped = mapError(original)
    expect(mapped).toBe(original)
    expect(mapped.code).toBe("read_only")
    expect(mapped.hint).toBe("use a write session")
  })

  test("ConfigError maps to config", () => {
    const mapped = mapError(new ConfigError({ message: "cannot open config" }))
    expect(mapped.code).toBe("config")
    expect(mapped.message).toBe("cannot open config")
  })

  test("ConnectionError maps to connection", () => {
    const mapped = mapError(new ConnectionError({ engine: "sqlite", message: "unable to open" }))
    expect(mapped.code).toBe("connection")
    expect(mapped.message).toBe("unable to open")
  })

  test("QueryError maps to query", () => {
    const mapped = mapError(new QueryError({ engine: "sqlite", message: "no such table" }))
    expect(mapped.code).toBe("query")
    expect(mapped.message).toBe("no such table")
  })

  test("UpdateError maps to update", () => {
    const mapped = mapError(new UpdateError({ message: "network down" }))
    expect(mapped.code).toBe("update")
  })

  test("IdentifierError maps to usage", () => {
    const mapped = mapError(new IdentifierError({ name: "bad name" }))
    expect(mapped.code).toBe("usage")
    expect(mapped.message).toContain("bad name")
  })

  test("filesystem errors map to io and keep the code", () => {
    const mapped = mapError(Object.assign(new Error("boom"), { code: "ENOENT" }))
    expect(mapped.code).toBe("io")
    expect(mapped.message).toContain("ENOENT")
  })

  test("unknown errors map to internal without a stack", () => {
    const logged: Array<unknown> = []
    const mapped = mapError(new Error("kaboom"), { log: { append: (_source, error) => logged.push(error) } })
    expect(mapped.code).toBe("internal")
    expect(mapped.message).toBe("kaboom")
    expect(mapped.message).not.toContain("\n")
    expect(logged).toHaveLength(1)
  })
})