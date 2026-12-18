import { Argument, Command, Flag } from "effect/cli"
import { Effect, Option } from "effect"
import { leaf } from "./shared"
import * as ops from "../ops/history"
import { CliFailure } from "../errors"

const ref = Argument.String("ref")
const limit = Flag.optional(
  Flag.Int("limit").pipe(Flag.withDescription("Entries to return (1-500)"))
)

export const historyGroup = Command.make("history").pipe(
  Command.withDescription("Query history"),
  Command.withSubcommands([
    leaf("list", { ref, limit }, (ctx, config) =>
      ops.list(ctx, config.ref, Option.isSome(config.limit) ? config.limit.value : 50)
    ),
    leaf(
      "clear",
      {
        ref,
        yes: Flag.optional(Flag.Boolean("yes")),
      },
      (ctx, config) => ops.clear(ctx, config.ref, Option.isSome(config.yes) && config.yes.value)
    ),
  ])
)