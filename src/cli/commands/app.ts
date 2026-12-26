import { Argument, Command, Flag } from "effect/cli"
import { Option } from "effect"
import { leaf } from "./shared"
import * as ops from "../ops/app"

const action = Argument.String("action")
const session = Flag.optional(Flag.String("session"))
const args = Flag.optional(Flag.String("args"))
const arg = Flag.atLeast(
  Flag.String("arg").pipe(Flag.withDescription("Action argument as key=value (repeatable)")),
  0
)
const timeout = Flag.optional(Flag.String("timeout"))
const yes = Flag.optional(Flag.Boolean("yes"))

export const appGroup = Command.make("app").pipe(
  Command.withDescription("Inspect and control the running dient TUI"),
  Command.withSubcommands([
    leaf("state", { session }, (ctx, config) =>
      ops.state(ctx, Option.isSome(config.session) ? config.session.value : undefined)
    ),
    leaf("actions", { session }, (ctx, config) =>
      ops.actions(ctx, Option.isSome(config.session) ? config.session.value : undefined)
    ),
    leaf("do", { action, args, arg, session, timeout, yes }, (ctx, config) =>
      ops.run(ctx, config.action, {
        args: Option.isSome(config.args) ? config.args.value : undefined,
        arg: config.arg,
        session: Option.isSome(config.session) ? config.session.value : undefined,
        timeout: Option.isSome(config.timeout) ? config.timeout.value : undefined,
        yes: Option.isSome(config.yes) ? config.yes.value : false,
      })
    ),
  ])
)
