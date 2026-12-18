import { Argument, Command } from "effect/cli"
import { leaf } from "./shared"
import * as ops from "../ops/tables"

const ref = Argument.String("ref")
const table = Argument.String("table")

export const tablesGroup = Command.make("tables").pipe(
  Command.withDescription("List tables"),
  Command.withSubcommands([
    leaf("list", { ref }, (ctx, config) => ops.list(config.ref)),
    leaf("show", { ref, table }, (ctx, config) => ops.show(config.ref, config.table)),
    leaf("ddl", { ref, table }, (ctx, config) => ops.ddl(config.ref, config.table)),
    leaf("pk", { ref, table }, (ctx, config) => ops.pk(config.ref, config.table)),
  ])
)