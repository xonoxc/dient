import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { CliFailure } from "@/cli/errors"
import {
  REDIS_READ_ONLY_COMMANDS,
  assertRedisCommandReadOnly,
  isRedisCommandAllowedInReadOnly,
  isRedisReadOnlyCommand,
} from "@/cli/ops/redis-guard"

const ALLOWED = [
  "PING",
  "ECHO",
  "GET",
  "MGET",
  "STRLEN",
  "GETRANGE",
  "EXISTS",
  "TYPE",
  "TTL",
  "PTTL",
  "SCAN",
  "KEYS",
  "DBSIZE",
  "INFO",
  "TIME",
  "HGET",
  "HMGET",
  "HGETALL",
  "HKEYS",
  "HVALS",
  "HLEN",
  "HSCAN",
  "LRANGE",
  "LLEN",
  "SMEMBERS",
  "SCARD",
  "SSCAN",
  "ZRANGE",
  "ZREVRANGE",
  "ZCARD",
  "ZSCORE",
  "ZSCAN",
  "XLEN",
  "XRANGE",
  "XREVRANGE",
  "JSON.GET",
  "OBJECT",
]

describe("redis read-only command allowlist", () => {
  test("contains exactly the conservative allowlist", () => {
    expect([...REDIS_READ_ONLY_COMMANDS].sort()).toEqual([...ALLOWED].sort())
  })

  test("allows every allowlisted command case-insensitively", () => {
    for (const command of ALLOWED) {
      expect(isRedisReadOnlyCommand(command)).toBe(true)
      expect(isRedisReadOnlyCommand(command.toLowerCase())).toBe(true)
      expect(isRedisCommandAllowedInReadOnly(command)).toBe(true)
    }
  })

  test("allows JSON.GET with arguments and rejects other JSON commands", () => {
    expect(isRedisCommandAllowedInReadOnly("json.get doc $.user")).toBe(true)
    expect(isRedisCommandAllowedInReadOnly("JSON.GET")).toBe(true)
    expect(isRedisCommandAllowedInReadOnly("JSON.SET doc $ 1")).toBe(false)
    expect(isRedisCommandAllowedInReadOnly("JSON.DEL doc")).toBe(false)
    expect(isRedisCommandAllowedInReadOnly("JSON GET doc")).toBe(false)
  })

  test("matches only the first token, never a later argument", () => {
    expect(isRedisCommandAllowedInReadOnly("GET SET")).toBe(true)
    expect(isRedisCommandAllowedInReadOnly("SET GET")).toBe(false)
    expect(isRedisCommandAllowedInReadOnly("  hget  user:1 name")).toBe(true)
    expect(isRedisCommandAllowedInReadOnly("DEL GET")).toBe(false)
  })

  test("rejects mutating and unknown commands", () => {
    for (const command of ["SET", "DEL", "HSET", "FLUSHDB", "FLUSHALL", "EVAL", "CONFIG", "RENAME", "EXPIRE", "MULTI"]) {
      expect(isRedisCommandAllowedInReadOnly(command)).toBe(false)
      expect(isRedisReadOnlyCommand(command)).toBe(false)
    }
  })

  test("empty, whitespace-only, and malformed first tokens are not allowed", () => {
    expect(isRedisCommandAllowedInReadOnly("")).toBe(false)
    expect(isRedisCommandAllowedInReadOnly("   ")).toBe(false)
    expect(isRedisReadOnlyCommand("")).toBe(false)
    expect(isRedisReadOnlyCommand(" GET")).toBe(true)
    expect(isRedisCommandAllowedInReadOnly("GET\u0000")).toBe(false)
  })

  test("guard passes allowlisted commands in both read-only modes", async () => {
    const parsed = { name: "GET", args: ["k"], display: "GET k" }
    for (const mode of [
      { session: false, connection: false },
      { session: true, connection: false },
      { session: false, connection: true },
      { session: true, connection: true },
    ]) {
      const exit = await Effect.runPromiseExit(assertRedisCommandReadOnly(mode, parsed))
      expect(exit._tag).toBe("Success")
    }
  })

  test("guard blocks non-allowlisted commands with the right source", async () => {
    const parsed = { name: "SET", args: ["k", "v"], display: "SET k v" }
    const failureOf = (mode: { session: boolean; connection: boolean }) =>
      Effect.runPromise(
        assertRedisCommandReadOnly(mode, parsed).pipe(
          Effect.match({
            onSuccess: () => null,
            onFailure: error => error,
          })
        )
      )

    const session = await failureOf({ session: true, connection: false })
    expect(session).toBeInstanceOf(CliFailure)
    if (session instanceof CliFailure) {
      expect(session.code).toBe("read_only")
      expect(session.message).toContain("read-only session")
      expect(session.message).toContain("SET")
    }

    const connection = await failureOf({ session: false, connection: true })
    expect(connection).toBeInstanceOf(CliFailure)
    if (connection instanceof CliFailure) {
      expect(connection.code).toBe("read_only")
      expect(connection.message).toContain("read-only connection")
      expect(connection.message).toContain("SET")
    }

    const both = await failureOf({ session: true, connection: true })
    expect(both).toBeInstanceOf(CliFailure)
    if (both instanceof CliFailure) expect(both.message).toContain("read-only session")
  })

  test("guard blocks non-allowlisted commands when not read-only? no — writable sessions allow all", async () => {
    const parsed = { name: "SET", args: ["k", "v"], display: "SET k v" }
    const exit = await Effect.runPromiseExit(
      assertRedisCommandReadOnly({ session: false, connection: false }, parsed)
    )
    expect(exit._tag).toBe("Success")
  })
})
