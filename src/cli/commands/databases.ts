import { Argument, Command, Flag } from "effect/cli"
import { Effect, Option } from "effect"
import { leaf } from "./shared"
import * as ops from "../ops/databases"
import { CliFailure } from "../errors"

const projectId = Flag.optional(Flag.String("project").pipe(Flag.withDescription("Project id")))

const engine = Flag.optional(
  Flag.Literals("engine", ["postgres", "mysql", "sqlite", "redis", "rabbitmq"]).pipe(
    Flag.withDescription("Database engine")
  )
)

const name = Flag.optional(Flag.String("name").pipe(Flag.withDescription("Database name")))

export const databasesGroup = Command.make("databases").pipe(
  Command.withDescription("Manage databases"),
  Command.withSubcommands([
    leaf("list", { project: projectId }, (ctx, config) => ops.list(ctx, Option.isSome(config.project) ? config.project.value : undefined)),
    leaf("show", { id: Argument.String("database-id") }, (ctx, config) => ops.show(ctx, config.id)),
    leaf(
      "create",
      {
        project: Flag.String("project").pipe(Flag.withDescription("Project id")),
        name: Flag.String("name").pipe(Flag.withDescription("Database name")),
        engine: Flag.Literals("engine", ["postgres", "mysql", "sqlite", "redis", "rabbitmq"]).pipe(
          Flag.withDescription("Database engine")
        ),
      },
      (ctx, config) => ops.create(ctx, config.project, config.name, config.engine)
    ),
    leaf(
      "update",
      {
        id: Argument.String("database-id"),
        name: Flag.optional(Flag.String("name").pipe(Flag.withDescription("New name"))),
        engine: Flag.optional(
          Flag.Literals("engine", ["postgres", "mysql", "sqlite", "redis", "rabbitmq"]).pipe(
            Flag.withDescription("New engine")
          )
        ),
        project: Flag.optional(Flag.String("project").pipe(Flag.withDescription("Move to project id"))),
      },
      (ctx, config) =>
        ops.update(ctx, config.id, {
          name: config.name,
          engine: config.engine,
          projectId: config.project,
        })
    ),
    leaf(
      "delete",
      {
        id: Argument.String("database-id"),
        yes: Flag.optional(Flag.Boolean("yes")),
      },
      (ctx, config) => ops.remove(ctx, config.id, Option.isSome(config.yes) && config.yes.value)
    ),
  ])
)