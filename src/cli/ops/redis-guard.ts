/**
 * Conservative read-only guard for `dient redis command`.
 *
 * Read-only sessions/connections may only run data-reading commands; the
 * decision is based solely on the command name (first token), case-insensitively.
 */
import { Effect } from "effect"
import type { ParsedRedisCommand } from "@/redis/command"
import { CliFailure } from "../errors"

export const REDIS_READ_ONLY_COMMANDS: ReadonlyArray<string> = [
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

const ALLOWED: ReadonlySet<string> = new Set(REDIS_READ_ONLY_COMMANDS)

/** Kept as a named export for callers that want the set directly. */
export const REDIS_READONLY_ALLOWLIST: ReadonlySet<string> = ALLOWED

const firstToken = (input: string): string => {
  const trimmed = input.trim()
  if (trimmed === "") return ""
  return (trimmed.split(/\s+/)[0] ?? "").toUpperCase()
}

/** True when the command name (or line's first token) is allowlisted. */
export const isRedisReadOnlyCommand = (input: string): boolean => {
  const name = firstToken(input)
  return name !== "" && ALLOWED.has(name)
}

export const isRedisCommandAllowedInReadOnly = (input: string): boolean => isRedisReadOnlyCommand(input)

export const isAllowlistedRedisCommand = (input: string): boolean => isRedisReadOnlyCommand(input)

export interface RedisReadOnlyMode {
  readonly session: boolean
  readonly connection: boolean
}

/** Fail with `read_only` when either guard is active and the command is not allowlisted. */
export const assertRedisCommandReadOnly = (
  mode: RedisReadOnlyMode,
  parsed: Pick<ParsedRedisCommand, "name">
): Effect.Effect<void, CliFailure> => {
  if (!mode.session && !mode.connection) return Effect.void
  if (isRedisReadOnlyCommand(parsed.name)) return Effect.void
  if (mode.session) {
    return Effect.fail(
      new CliFailure({
        code: "read_only",
        message: `read-only session — redis command ${parsed.name} is disabled`,
      })
    )
  }
  return Effect.fail(
    new CliFailure({
      code: "read_only",
      message: `read-only connection — redis command ${parsed.name} is disabled`,
    })
  )
}
