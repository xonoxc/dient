import { Command, Flag } from "effect/cli"
import { Effect, Option } from "effect"
import { rootCommand } from "../root-state"
import { Reporter } from "../reporter"
import { makeContext } from "../context"
import { SilentExit } from "../errors"
import * as ops from "../ops/batch"

const file = Flag.optional(
  Flag.String("file").pipe(Flag.withDescription("Read NDJSON commands from a file, or - for stdin (default stdin)"))
)
const stopOnError = Flag.Boolean("stop-on-error").pipe(
  Flag.withDescription("Stop after the first failing line"),
  Flag.withDefault(false)
)

export const batchGroup = Command.make(
  "batch",
  { file, "stop-on-error": stopOnError },
  (config) =>
    Effect.gen(function* () {
      const parent = yield* rootCommand
      const reporter = yield* Reporter
      const ctx = makeContext(parent, reporter)
      const exitCode = yield* ops.run(
        ctx,
        Option.isSome(config.file) ? config.file.value : undefined,
        config["stop-on-error"] === true
      )
      if (exitCode !== 0) {
        return yield* Effect.fail(new SilentExit({ code: exitCode }))
      }
    })
).pipe(
  Command.withDescription("Run a batch of commands from an NDJSON stream, one JSON envelope per line")
)
