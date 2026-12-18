import { Argument, Command, Flag } from "effect/cli"
import { Effect, Option } from "effect"
import { rootCommand } from "../root-state"
import { makeContext } from "../context"
import { Reporter } from "../reporter"
import { emitSuccess } from "../output"
import * as ops from "../ops/export"

const ref = Argument.String("ref")
const table = Argument.String("table")
const format = Flag.optional(
  Flag.Literals("format", ["csv", "tsv", "json", "insert"]).pipe(Flag.withDefault("csv"))
)
const limit = Flag.optional(Flag.Int("limit"))
const offset = Flag.optional(Flag.Int("offset"))
const sort = Flag.optional(Flag.String("sort"))
const filter = Flag.optional(Flag.String("filter"))
const out = Flag.optional(Flag.String("out"))

export const exportCommand = Command.make("export", {
  ref,
  table,
  format,
  limit,
  offset,
  sort,
  filter,
  out,
}, (config) =>
  Effect.gen(function* () {
    const parent = yield* rootCommand
    const reporter = yield* Reporter
    const ctx = makeContext(parent, reporter)
    const result = yield* ops.run(
      ctx,
      config.ref,
      config.table,
      (config.format as { value: "csv" | "tsv" | "json" | "insert" }).value,
      Option.isSome(config.limit) ? String(config.limit.value) : undefined,
      Option.isSome(config.offset) ? String(config.offset.value) : undefined,
      Option.isSome(config.sort) ? config.sort.value : undefined,
      Option.isSome(config.filter) ? config.filter.value : undefined,
      Option.isSome(config.out) ? config.out.value : undefined
    )
    if (result.raw !== undefined) {
      yield* reporter.stdout(result.raw)
      return
    }
    yield* emitSuccess(ctx, result)
  })
)