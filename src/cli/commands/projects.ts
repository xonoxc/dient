import { Argument, Command, Flag } from "effect/cli"
import { Effect, Option } from "effect"
import { leaf } from "./shared"
import * as ops from "../ops/projects"
import { CliFailure } from "../errors"

const name = Flag.optional(Flag.String("name").pipe(Flag.withDescription("Project name")))

const renameName = Flag.optional(Flag.String("name").pipe(Flag.withDescription("New project name")))

export const projectsGroup = Command.make("projects").pipe(
  Command.withDescription("Manage projects"),
  Command.withSubcommands([
    leaf("list", {}, (ctx) => ops.list(ctx)),
    leaf("show", { id: Argument.String("project-id") }, (ctx, config) => ops.show(ctx, config.id)),
    leaf("create", { name }, (ctx, config) => {
      if (!Option.isSome(config.name)) {
        return Effect.fail(new CliFailure({ code: "usage", message: "--name is required" }))
      }
      return ops.create(ctx, config.name.value)
    }),
    leaf("rename", { id: Argument.String("project-id"), name: renameName }, (ctx, config) => {
      if (!Option.isSome(config.name)) {
        return Effect.fail(new CliFailure({ code: "usage", message: "--name is required" }))
      }
      return ops.rename(ctx, config.id, config.name.value)
    }),
    leaf(
      "delete",
      {
        id: Argument.String("project-id"),
        yes: Flag.optional(Flag.Boolean("yes")),
      },
      (ctx, config) => ops.remove(ctx, config.id, Option.isSome(config.yes) && config.yes.value)
    ),
  ])
)