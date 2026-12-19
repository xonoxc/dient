import { Command, Flag } from "effect/cli"
import { Option } from "effect"
import { leaf } from "./shared"
import * as ops from "../ops/logs"

const tail = Flag.optional(
  Flag.Int("tail").pipe(Flag.withDescription("Last N lines (1-2000)"))
)

export const logsGroup = Command.make("logs").pipe(
  Command.withDescription("Read the error log"),
  Command.withSubcommands([
    leaf("show", { tail }, (ctx, config) =>
      ops.show(ctx, Option.isSome(config.tail) ? config.tail.value : undefined)
    ),
  ])
)