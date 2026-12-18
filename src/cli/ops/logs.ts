import { Effect } from "effect"
import { readFile } from "node:fs/promises"
import { CliFailure } from "../errors"
import type { CliContext } from "../context"

export interface LogsShowResult {
  readonly path: string
  readonly exists: boolean
  readonly lines: number
  readonly text: string
}

const readLog = (path: string): Effect.Effect<string | null, CliFailure> =>
  Effect.tryPromise({
    try: () => readFile(path, "utf8"),
    catch: (error: unknown) =>
      new CliFailure({
        code: isNotFound(error) ? "not_found" : "io",
        message: isNotFound(error) ? `log file not found: ${path}` : `cannot read log file ${path}: ${describe(error)}`,
      }),
  })

export const show = (ctx: CliContext, tail: number | undefined): Effect.Effect<LogsShowResult, CliFailure> =>
  Effect.gen(function* () {
    const contents = yield* readLog(ctx.logPath).pipe(
      Effect.catchIf(
        (failure: CliFailure) => failure.code === "not_found",
        () => Effect.succeed(null)
      )
    )
    if (contents === null) {
      return { path: ctx.logPath, exists: false, lines: 0, text: "" }
    }
    const lines = contents.split("\n")
    const selected = tail === undefined ? lines : lines.slice(-tail)
    return { path: ctx.logPath, exists: true, lines: selected.length, text: selected.join("\n") }
  })

const isNotFound = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "ENOENT"

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error))
