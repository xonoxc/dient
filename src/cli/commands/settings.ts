import { Argument, Command, Flag } from "effect/cli"
import { Effect, Option } from "effect"
import { leaf } from "./shared"
import * as ops from "../ops/settings"
import { CliFailure } from "../errors"

const key = Argument.String("key")

export const settingsGroup = Command.make("settings").pipe(
  Command.withDescription("Read and write settings"),
  Command.withSubcommands([
    leaf("list", {}, (ctx) => ops.list(ctx)),
    leaf("get", { key }, (ctx, config) => ops.get(ctx, config.key)),
    leaf(
      "set",
      { key, value: Argument.String("value") },
      (ctx, config) => ops.set(ctx, config.key, config.value)
    ),
    leaf("unset", { key }, (ctx, config) => ops.unset(ctx, config.key)),
  ])
)