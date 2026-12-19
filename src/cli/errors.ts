/**
 * CLI error codes and their stable exit codes. The table is the contract:
 * scripts branch on these, so never renumber one without a version bump.
 */
import { Data } from "effect"

export type CliErrorCode =
  | "usage"
  | "unsupported"
  | "confirmation_required"
  | "ambiguous_reference"
  | "no_changes"
  | "no_primary_key"
  | "not_found"
  | "empty"
  | "read_only"
  | "connection"
  | "query"
  | "timeout"
  | "config"
  | "update"
  | "io"
  | "internal"

export const EXIT_CODES: Readonly<Record<CliErrorCode, number>> = {
  usage: 2,
  unsupported: 2,
  confirmation_required: 2,
  ambiguous_reference: 2,
  no_changes: 2,
  no_primary_key: 2,
  not_found: 3,
  empty: 3,
  read_only: 4,
  connection: 5,
  query: 6,
  timeout: 6,
  config: 7,
  update: 8,
  io: 9,
  internal: 1,
}

export const exitCodeFor = (code: CliErrorCode): number => EXIT_CODES[code]

export class CliFailure extends Data.TaggedError("CliFailure")<{
  readonly code: CliErrorCode
  readonly message: string
  readonly hint?: string
  readonly cause?: unknown
}> {}

/**
 * Internal control-flow failure: the command has already emitted its output
 * (batch prints one envelope per line) and only needs to set the process exit
 * code without another envelope.
 */
export class SilentExit extends Data.TaggedError("SilentExit")<{
  readonly code: number
}> {}

export const failure = (code: CliErrorCode, message: string, hint?: string, cause?: unknown): CliFailure =>
  new CliFailure({ code, message, hint, cause })