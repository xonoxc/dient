/**
 * Per-command context: everything a leaf needs besides the Effect services.
 * Built from the root's shared flags so a command never re-reads argv.
 */
import { Effect } from "effect"
import { configFilePath } from "@/cli"
import { makeErrorLog, type ErrorLog } from "@/log/error-log"
import { defaultLogPath } from "@/log/error-log"
import type { GlobalFlags } from "./global-flags"
import type { ReporterService } from "./reporter"
import { CliFailure } from "./errors"

export interface CliContext {
  readonly configPath: string
  readonly readOnly: boolean
  readonly pretty: boolean
  readonly human: boolean
  readonly reporter: ReporterService
  readonly logPath: string
  readonly errorLog: ErrorLog
}

export const makeContext = (
  parent: GlobalFlags,
  reporter: ReporterService,
  logPath: string = defaultLogPath()
): CliContext => ({
  configPath: configFilePath(parent.config),
  readOnly: parent.readonly,
  pretty: parent.pretty,
  human: parent.human,
  reporter,
  logPath,
  errorLog: makeErrorLog(logPath),
})

/** Session-wide guard: blocks every mutating command. */
export const assertWritable = (ctx: CliContext, action: string): Effect.Effect<void, CliFailure> =>
  ctx.readOnly
    ? Effect.fail(new CliFailure({ code: "read_only", message: `read-only session — ${action} is disabled` }))
    : Effect.void