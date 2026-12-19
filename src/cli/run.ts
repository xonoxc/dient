/**
 * Entry point for headless invocations: builds the real service layer, runs the
 * command tree, and returns the process exit code. Never calls process.exit and
 * never renders the TUI.
 */
import { BunServices } from "@effect/platform-bun"
import { Cause, Effect, Layer, Ref } from "effect"
import { CliError, CliOutput, Command } from "effect/cli"
import { buildAppLayer } from "@/runtime"
import { APP_VERSION } from "@/version"
import { configFilePath, helpText } from "@/cli"
import { defaultLogPath, makeErrorLog } from "@/log/error-log"
import { homedir } from "node:os"
import { join } from "node:path"
import { root } from "./root"
import { makeContext, type CliContext } from "./context"
import { presenterLayer } from "./presenter"
import { processReporter, reporterLayer, type ReporterService } from "./reporter"
import { emitFailure } from "./output"
import { CliFailure, SilentExit, exitCodeFor, failure } from "./errors"
import { mapError } from "./error-map"
import { routeArgv, extractConfigPath } from "./route"
import { resolveGlobalFlags } from "./global-flags"
import { stdinLayer } from "./input"
import { RedisDriver } from "@/drivers/redis"
import { RabbitMqDriver } from "@/rabbitmq/driver"
import { UpdateChecker } from "@/update/update-checker"

export interface RunCliOptions {
  readonly configPath?: string
  readonly reporter?: ReporterService
  readonly logPath?: string
  /** Inject stdin (tests) instead of draining process.stdin. */
  readonly stdin?: string
  /** Test seams for driver/checker layers; production leaves them undefined. */
  readonly overrides?: {
    readonly redisDriver?: Layer.Layer<RedisDriver>
    readonly rabbitMqDriver?: Layer.Layer<RabbitMqDriver>
    readonly updateChecker?: Layer.Layer<UpdateChecker>
  }
}

const defaultConfig = configFilePath(join(homedir(), ".dient"))

const modeFromArgv = (argv: ReadonlyArray<string>) => ({
  human: argv.includes("--human"),
  pretty: argv.includes("--pretty"),
  readOnly: argv.includes("--readonly") || argv.includes("--read-only"),
})

const exitForCause = (
  cause: Parameters<typeof Cause.findErrorOption>[0],
  ctx: CliContext,
  logPath: string
): Effect.Effect<number, never> =>
  Effect.gen(function* () {
    const failure_ = Cause.findErrorOption(cause)
    const defect = Cause.findDefect(cause)
    const value =
      failure_._tag === "Some"
        ? failure_.value
        : defect._tag === "Success"
          ? (defect.success as unknown)
          : new Error("unknown failure")

    if (value instanceof SilentExit) return value.code
    if (value instanceof CliError.ShowHelp) {
      if (value.errors.length === 0) return 0
      const usage = failure("usage", value.errors.map(error => error.message).join("; "))
      yield* emitFailure(ctx, usage)
      return exitCodeFor(usage.code)
    }
    if (value instanceof CliFailure) {
      yield* emitFailure(ctx, value)
      return exitCodeFor(value.code)
    }
    if (CliError.isCliError(value)) {
      const usage = failure("usage", value.message)
      yield* emitFailure(ctx, usage)
      return exitCodeFor(usage.code)
    }
    const mapped = mapError(value, { log: makeErrorLog(logPath), source: "cli" })
    yield* emitFailure(ctx, mapped)
    return exitCodeFor(mapped.code)
  })

interface ExecuteCommandOptions {
  readonly configPath?: string
  readonly stdin?: string
}

/**
 * Runs an already route-normalized command argv using the services currently
 * in scope. App services and BunServices are inherited from the caller's
 * context; only the per-invocation reporter, presenter, formatter and stdin
 * are overridden. This lets `batch` run lines against the same service layer.
 */
const executeCommandInContext = (
  normalized: ReadonlyArray<string>,
  reporter: ReporterService,
  logPath: string,
  options: ExecuteCommandOptions = {}
): Effect.Effect<number, never, any> =>
  Effect.gen(function* () {
    const mode = modeFromArgv(normalized)
    const errorsRef = yield* Ref.make<ReadonlyArray<CliError.NonShowHelpErrors>>([])
    const layer = Layer.mergeAll(
      reporterLayer(reporter),
      CliOutput.layer(CliOutput.defaultFormatter({ colors: false })),
      presenterLayer(reporter, errorsRef),
      stdinLayer(options.stdin)
    )
    const ctx = makeContext(
      resolveGlobalFlags({
        config: options.configPath,
        human: mode.human,
        pretty: mode.pretty,
        readonly: mode.readOnly,
      }),
      reporter,
      logPath
    )
    const program = Command.runWith(root as any, { version: APP_VERSION })(normalized)
    const run = Effect.provide(program, layer) as Effect.Effect<number, never, any>
    return yield* run.pipe(
      Effect.as(0),
      Effect.catchCause(cause => exitForCause(cause, ctx, logPath))
    )
  })

/** Internal runner used by batch to execute one line in the caller's layer. */
export const runCommandInContext = (
  normalized: ReadonlyArray<string>,
  reporter: ReporterService,
  options: ExecuteCommandOptions & { readonly logPath: string }
): Effect.Effect<number, never, any> =>
  executeCommandInContext(normalized, reporter, options.logPath, {
    configPath: options.configPath,
    stdin: options.stdin,
  })

/**
 * Runs `argv` against the real app services and resolves the exit code.
 * All stdout/stderr goes through the Reporter (or the supplied test reporter).
 */
export const runCli = (argv: ReadonlyArray<string>, options: RunCliOptions = {}): Effect.Effect<number, never> =>
  Effect.gen(function* () {
    const route = routeArgv(argv)
    const reporter = options.reporter ?? processReporter
    const logPath = options.logPath ?? defaultLogPath()
    const mode = modeFromArgv(route.mode === "command" ? route.argv : argv)

    if (route.mode === "error") {
      const ctx = makeContext(
        resolveGlobalFlags({ human: mode.human, pretty: mode.pretty, readonly: mode.readOnly }),
        reporter,
        logPath
      )
      const usage = failure("usage", route.message)
      yield* emitFailure(ctx, usage)
      return exitCodeFor(usage.code)
    }

    if (route.mode === "tui") {
      /* runCli is not the TUI entry point; the two terminal flags still work
         when called directly (the binary handles them before createCliRenderer). */
      if (route.argv.includes("--help")) {
        yield* reporter.stdout(helpText(APP_VERSION))
        return 0
      }
      if (route.argv.includes("--version")) {
        yield* reporter.stdout(`dient ${APP_VERSION}\n`)
        return 0
      }
      return 0
    }

    const normalized = route.argv
    const argvConfig = route.configPath ?? extractConfigPath(normalized)
    const configPath = argvConfig ?? options.configPath ?? defaultConfig
    const effectiveArgv =
      argvConfig === undefined && options.configPath !== undefined
        ? ["--config", options.configPath, ...normalized]
        : normalized
    const base = buildAppLayer(configPath, undefined, options.overrides)
    const run = executeCommandInContext(effectiveArgv, reporter, logPath, {
      configPath,
      stdin: options.stdin,
    })
    const outerCtx = makeContext(
      resolveGlobalFlags({
        config: configPath,
        human: mode.human,
        pretty: mode.pretty,
        readonly: mode.readOnly,
      }),
      reporter,
      logPath
    )
    return yield* (Effect.provide(run, Layer.mergeAll(base, BunServices.layer)) as Effect.Effect<number, never, never>).pipe(
      Effect.catchCause(cause => exitForCause(cause, outerCtx, logPath))
    )
  })