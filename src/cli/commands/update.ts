import { Argument, Command, Flag } from "effect/cli"
import { Option } from "effect"
import { leaf } from "./shared"
import * as ops from "../ops/update"

const force = Flag.optional(Flag.Boolean("force"))

export const updateGroup = Command.make("update").pipe(
  Command.withDescription("Check for and install updates"),
  Command.withSubcommands([
    leaf("check", { force }, (ctx, config) => ops.check(ctx, Option.isSome(config.force) && config.force.value)),
    leaf("ignore", { version: Argument.String("version") }, (ctx, config) => ops.ignore(ctx, config.version)),
    leaf(
      "install",
      { yes: Flag.optional(Flag.Boolean("yes")) },
      (ctx, config) => ops.install(ctx, Option.isSome(config.yes) && config.yes.value)
    ),
  ])
)