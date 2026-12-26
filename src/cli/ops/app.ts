import { Effect } from "effect"
import { ConfigStore, type AppCommandRecord, type AppSessionRecord, type ConfigStoreService } from "@/config"
import type { ConfigError } from "@/config"
import {
  APP_SESSION_STALE_MS,
  isRecord,
  redactAppValue,
  type AppActionMetadata,
} from "@/app-control/protocol"
import { CliFailure } from "../errors"
import type { CliContext } from "../context"
import { fail, ok, parseJsonObject, type ArgResult } from "../args"
import { requireWritable, requireYes } from "./util"

const POLL_INTERVAL_MS = 40
const DEFAULT_TIMEOUT_MS = 5000
const NO_SESSION_HINT = "start dient in another terminal"

const resolveSession = (
  store: ConfigStoreService,
  sessionId: string | undefined
): Effect.Effect<AppSessionRecord, ConfigError | CliFailure> =>
  Effect.gen(function* () {
    if (sessionId !== undefined) {
      const session = yield* store.getAppSession(sessionId)
      if (session === null) {
        return yield* Effect.fail(
          new CliFailure({
            code: "not_found",
            message: `no app session with id ${sessionId}`,
            hint: NO_SESSION_HINT,
          })
        )
      }
      const updatedAt = Date.parse(session.updatedAt)
      if (!Number.isFinite(updatedAt) || updatedAt < Date.now() - APP_SESSION_STALE_MS) {
        return yield* Effect.fail(
          new CliFailure({
            code: "not_found",
            message: `app session ${sessionId} is stale`,
            hint: NO_SESSION_HINT,
          })
        )
      }
      return session
    }
    const session = yield* store.getLatestAppSession(APP_SESSION_STALE_MS)
    if (session === null) {
      return yield* Effect.fail(
        new CliFailure({
          code: "not_found",
          message: "no running dient TUI session found",
          hint: NO_SESSION_HINT,
        })
      )
    }
    return session
  })

const snapshotActions = (snapshot: Record<string, unknown>): ReadonlyArray<AppActionMetadata> =>
  Array.isArray(snapshot.actions)
    ? (snapshot.actions.filter(isRecord) as unknown as ReadonlyArray<AppActionMetadata>)
    : []

const redactedSnapshot = (snapshot: Record<string, unknown>): Record<string, unknown> =>
  redactAppValue(snapshot) as Record<string, unknown>

const failArg = (result: ArgResult<never>): Effect.Effect<never, CliFailure> =>
  result.ok ? Effect.die("unreachable") : Effect.fail(result.failure)

const parseActionArgs = (
  rawArgs: string | undefined,
  pairs: ReadonlyArray<string>
): ArgResult<Record<string, unknown>> => {
  const args: Record<string, unknown> = {}
  if (rawArgs !== undefined) {
    const parsed = parseJsonObject(rawArgs, "--args")
    if (!parsed.ok) return parsed
    Object.assign(args, parsed.value)
  }
  for (const pair of pairs) {
    const index = pair.indexOf("=")
    if (index <= 0) return fail("usage", `--arg expects key=value, got "${pair}"`)
    const key = pair.slice(0, index)
    const raw = pair.slice(index + 1)
    let value: unknown = raw
    try {
      value = JSON.parse(raw)
    } catch {
      value = raw
    }
    args[key] = value
  }
  return ok(args)
}

const parseTimeout = (raw: string | undefined): ArgResult<number> => {
  if (raw === undefined) return ok(DEFAULT_TIMEOUT_MS)
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fail("usage", "--timeout must be a positive number of milliseconds")
  }
  return ok(parsed)
}

const sleep = (ms: number): Effect.Effect<void> =>
  Effect.promise(() => new Promise<void>(resolve => setTimeout(resolve, ms)))

const pollCommand = (
  store: ConfigStoreService,
  initial: AppCommandRecord,
  action: string,
  timeoutMs: number
): Effect.Effect<AppCommandRecord, ConfigError | CliFailure> =>
  Effect.gen(function* () {
    const deadline = Date.now() + timeoutMs
    let command = initial
    while (command.status === "pending") {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        return yield* Effect.fail(
          new CliFailure({
            code: "timeout",
            message: `timed out after ${timeoutMs}ms waiting for app action ${action}`,
            hint: "the TUI may be busy or not polling; try again or pass a larger --timeout",
          })
        )
      }
      yield* sleep(Math.min(POLL_INTERVAL_MS, remaining))
      const latest = yield* store.getAppCommand(command.id)
      if (latest === null) {
        return yield* Effect.fail(
          new CliFailure({
            code: "not_found",
            message: `app command ${command.id} disappeared while waiting for ${action}`,
          })
        )
      }
      command = latest
    }
    return command
  })

export const state = (
  _ctx: CliContext,
  sessionId?: string
): Effect.Effect<Record<string, unknown>, ConfigError | CliFailure, ConfigStore> =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const session = yield* resolveSession(store, sessionId)
    return redactedSnapshot(session.snapshot)
  })

export const actions = (
  _ctx: CliContext,
  sessionId?: string
): Effect.Effect<
  {
    readonly sessionId: string
    readonly screen: string | null
    readonly actions: ReadonlyArray<AppActionMetadata>
  },
  ConfigError | CliFailure,
  ConfigStore
> =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const session = yield* resolveSession(store, sessionId)
    return {
      sessionId: session.sessionId,
      screen: session.screen,
      actions: snapshotActions(session.snapshot),
    }
  })

export interface DoOptions {
  readonly args?: string
  readonly arg?: ReadonlyArray<string>
  readonly session?: string
  readonly timeout?: string
  readonly yes?: boolean
}

export const run = (
  ctx: CliContext,
  action: string,
  options: DoOptions
): Effect.Effect<
  {
    readonly action: string
    readonly sessionId: string
    readonly commandId: number
    readonly result: unknown
    readonly state: Record<string, unknown> | null
  },
  ConfigError | CliFailure,
  ConfigStore
> =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const session = yield* resolveSession(store, options.session)
    const metadata = snapshotActions(session.snapshot).find(item => item.name === action)
    if (metadata === undefined) {
      return yield* Effect.fail(
        new CliFailure({ code: "not_found", message: `unknown app action: ${action}` })
      )
    }

    const parsedArgs = parseActionArgs(options.args, options.arg ?? [])
    if (!parsedArgs.ok) return yield* failArg(parsedArgs)

    if (metadata.mutating === true) {
      yield* requireWritable(ctx.readOnly, `app action ${action}`)
    }
    if (metadata.requiresConfirmation === true) {
      yield* requireYes(options.yes === true, `run app action ${action}`)
    }

    const parsedTimeout = parseTimeout(options.timeout)
    if (!parsedTimeout.ok) return yield* failArg(parsedTimeout)

    const enqueued = yield* store.enqueueAppCommand({
      sessionId: session.sessionId,
      action,
      args: parsedArgs.value,
    })
    const command = yield* pollCommand(store, enqueued, action, parsedTimeout.value)
    if (command.status === "failed") {
      const errorText = command.error ?? "unknown error"
      const code = errorText.startsWith("unknown action:") ? "not_found" : "usage"
      return yield* Effect.fail(
        new CliFailure({ code, message: `action failed: ${errorText}` })
      )
    }

    const latest = yield* store.getAppSession(session.sessionId)
    return {
      action,
      sessionId: session.sessionId,
      commandId: command.id,
      result: redactAppValue(command.result),
      state: latest === null ? null : redactedSnapshot(latest.snapshot),
    }
  })
