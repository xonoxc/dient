/**
 * Mapping from the application's tagged failures to the CLI's closed error
 * codes. Pure so every branch is unit-testable without a database.
 */
import { ConfigError } from "@/config"
import { ConnectionError, QueryError } from "@/drivers/types"
import { IdentifierError } from "@/query/identifier"
import { UpdateError } from "@/update/errors"
import { Cause, Effect } from "effect"
import { describeError } from "@/errors/describe"
import { CliFailure, exitCodeFor, failure, type CliErrorCode } from "./errors"

export interface ErrorLogSink {
  readonly append: (source: string, error: unknown) => void
}

export interface MapErrorDeps {
  readonly log?: ErrorLogSink
  readonly source?: string
}

const isFsError = (cause: unknown): boolean => {
  if (typeof cause !== "object" || cause === null) return false
  const code = (cause as { code?: unknown }).code
  return typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code) && code.length > 3
}

const fsCode = (cause: unknown): string =>
  typeof cause === "object" && cause !== null && typeof (cause as { code?: unknown }).code === "string"
    ? ((cause as { code: string }).code)
    : "error"

/**
 * Map any failure the CLI can produce to a `CliFailure`. `CliFailure` passes
 * through untouched so callers keep their precise codes/hints.
 */
export const mapError = (cause: unknown, deps: MapErrorDeps = {}): CliFailure => {
  if (cause instanceof CliFailure) return cause
  if (cause instanceof ConfigError) return failure("config", cause.message, undefined, cause)
  if (cause instanceof ConnectionError) return failure("connection", cause.message, undefined, cause)
  if (cause instanceof QueryError) return failure("query", cause.message, undefined, cause)
  if (cause instanceof UpdateError) return failure("update", cause.message, undefined, cause)
  if (cause instanceof IdentifierError)
    return failure("usage", `invalid identifier "${cause.name}"`, undefined, cause)
  if (cause instanceof Cause.TimeoutError)
    return failure("timeout", "operation timed out", undefined, cause)

  if (isFsError(cause))
    return failure("io", `filesystem error (${fsCode(cause)}): ${describeError(cause)}`, undefined, cause)

  const code = deps.source ?? "cli"
  deps.log?.append(code, cause)
  return failure("internal", describeError(cause), undefined, cause)
}

/** Exit code for any failure value. */
export const exitCodeForFailure = (cause: unknown): number => {
  if (cause instanceof CliFailure) return exitCodeFor(cause.code)
  return exitCodeFor(mapError(cause).code)
}

export type { CliErrorCode }