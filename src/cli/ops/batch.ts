/**
 * Batch operation: read NDJSON lines of `{ "argv": [...] }`, execute each
 * through the same command tree/service layer, and emit one compact JSON
 * envelope per non-empty input line. The returned number is the process exit
 * code (first failure, or 0 when every line succeeded).
 */
import { Effect } from "effect"
import { readFileSync } from "node:fs"
import { CliInput, type CliInputService } from "../input"
import { CliFailure, exitCodeFor } from "../errors"
import type { CliContext } from "../context"
import { jsonSafe } from "../json"
import { routeArgv } from "../route"
import type { ReporterService } from "../reporter"
import { runCommandInContext } from "../run"

export const RAW_OUTPUT_MESSAGE = "raw output is not supported inside batch; use --out <file>"

interface ParseSuccess {
  readonly ok: true
  readonly argv: ReadonlyArray<string>
}

interface ParseFailure {
  readonly ok: false
  readonly failure: CliFailure
}

type ParseResult = ParseSuccess | ParseFailure

const failure = (message: string, hint?: string): ParseFailure => ({
  ok: false,
  failure: new CliFailure({ code: "usage", message, hint }),
})

const errorEnvelope = (error: CliFailure) => ({
  ok: false,
  error:
    error.hint === undefined
      ? { code: error.code, message: error.message }
      : { code: error.code, message: error.message, hint: error.hint },
})

const emitEnvelope = (ctx: CliContext, value: unknown): Effect.Effect<void> =>
  ctx.reporter.stdout(JSON.stringify(jsonSafe(value)) + "\n")

const readInput = (file: string | undefined): Effect.Effect<string, CliFailure, CliInputService> =>
  Effect.gen(function* () {
    if (file === undefined || file === "-") {
      return yield* (yield* CliInput).readStdin
    }
    return yield* Effect.try({
      try: () => readFileSync(file, "utf8"),
      catch: (error: unknown) =>
        new CliFailure({
          code: "io",
          message: `cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`,
        }),
    })
  })

const parseLine = (line: string, lineNumber: number): ParseResult => {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    return failure(`batch line ${lineNumber}: invalid JSON: ${message}`)
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return failure(`batch line ${lineNumber}: expected {"argv": string[]}`)
  }
  const argv = (value as { readonly argv?: unknown }).argv
  if (!Array.isArray(argv) || !argv.every(item => typeof item === "string")) {
    return failure(`batch line ${lineNumber}: expected {"argv": string[]}`)
  }
  return { ok: true, argv: argv as ReadonlyArray<string> }
}

const VALUE_FLAGS = new Set(["--config", "-c"])
const BOOLEAN_FLAGS = new Set(["--readonly", "--read-only", "--pretty", "--human", "-h", "--help", "-v", "--version"])

/** First token that is not a global flag (the command group for routed argv). */
const commandGroup = (argv: ReadonlyArray<string>): string | undefined => {
  let index = 0
  while (index < argv.length) {
    const token = argv[index]!
    if (VALUE_FLAGS.has(token)) {
      const value = argv[index + 1]
      if (value !== undefined && !value.startsWith("-")) index += 2
      else index += 1
      continue
    }
    if (token.startsWith("--config=") || token.startsWith("-c=") || BOOLEAN_FLAGS.has(token)) {
      index += 1
      continue
    }
    return token
  }
  return undefined
}

const hasRawFlag = (argv: ReadonlyArray<string>): boolean =>
  argv.some(token => token === "--human" || token === "--help" || token === "-h" || token === "--version" || token === "-v")

const isRawExport = (argv: ReadonlyArray<string>): boolean => {
  let seenOut = false
  let out: string | undefined
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]!
    if (token === "--out") {
      seenOut = true
      const value = argv[index + 1]
      out = value
      if (value !== undefined && !value.startsWith("-")) index += 1
      continue
    }
    if (token.startsWith("--out=")) {
      seenOut = true
      out = token.slice("--out=".length)
    }
  }
  if (!seenOut) return true
  return out === undefined || out === "" || out === "-"
}

const prepareArgv = (argv: ReadonlyArray<string>, lineNumber: number, outerReadOnly: boolean): ParseResult => {
  if (argv.length === 0) return failure(`batch line ${lineNumber}: argv must not be empty`)
  if (hasRawFlag(argv)) return failure(RAW_OUTPUT_MESSAGE)

  const route = routeArgv(argv)
  if (route.mode === "error") return failure(route.message)
  if (route.mode !== "command") {
    return failure(`batch line ${lineNumber}: expected a dient command group`)
  }
  const group = commandGroup(route.argv)
  if (group === "batch") return failure(`batch line ${lineNumber}: nested batch is not supported`)
  if (group === "export" && isRawExport(route.argv)) return failure(RAW_OUTPUT_MESSAGE)

  const effective =
    outerReadOnly && !route.argv.includes("--readonly") ? ["--readonly", ...route.argv] : route.argv
  return { ok: true, argv: effective }
}

const parseEnvelopeOutput = (text: string): unknown | undefined => {
  if (text === "") return undefined
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined
    if (typeof (parsed as { readonly ok?: unknown }).ok !== "boolean") return undefined
    return parsed
  } catch {
    return undefined
  }
}

const runLine = (
  ctx: CliContext,
  argv: ReadonlyArray<string>
): Effect.Effect<{ readonly exitCode: number; readonly envelope: unknown }, never, any> =>
  Effect.gen(function* () {
    const chunks: Array<string> = []
    const captured: ReporterService = {
      stdout: text => Effect.sync(() => chunks.push(text)),
      stderr: () => Effect.void,
    }
    const exitCode = yield* runCommandInContext(argv, captured, {
      configPath: ctx.configPath,
      logPath: ctx.logPath,
      stdin: "",
    })
    const envelope = parseEnvelopeOutput(chunks.join("").trim())
    if (envelope === undefined) {
      const invalid = new CliFailure({ code: "usage", message: RAW_OUTPUT_MESSAGE })
      return { exitCode: exitCodeFor(invalid.code), envelope: errorEnvelope(invalid) }
    }
    return { exitCode, envelope }
  })

export const run = (
  ctx: CliContext,
  file: string | undefined,
  stopOnError: boolean
): Effect.Effect<number, CliFailure, CliInputService> =>
  Effect.gen(function* () {
    const source = yield* readInput(file)
    if (source.trim() === "") {
      return yield* Effect.fail(new CliFailure({ code: "usage", message: "batch input is empty" }))
    }

    const lines = source.split(/\r?\n/)
    let firstFailure: number | undefined
    for (let index = 0; index < lines.length; index++) {
      const rawLine = lines[index]!
      if (rawLine.trim() === "") continue
      const lineNumber = index + 1

      let exitCode: number
      let envelope: unknown
      const parsed = parseLine(rawLine, lineNumber)
      if (!parsed.ok) {
        exitCode = exitCodeFor(parsed.failure.code)
        envelope = errorEnvelope(parsed.failure)
      } else {
        const prepared = prepareArgv(parsed.argv, lineNumber, ctx.readOnly)
        if (!prepared.ok) {
          exitCode = exitCodeFor(prepared.failure.code)
          envelope = errorEnvelope(prepared.failure)
        } else {
          const outcome = yield* runLine(ctx, prepared.argv)
          exitCode = outcome.exitCode
          envelope = outcome.envelope
        }
      }

      yield* emitEnvelope(ctx, envelope)

      if (exitCode !== 0) {
        if (firstFailure === undefined) firstFailure = exitCode
        if (stopOnError) break
      }
    }
    return firstFailure ?? 0
  })
