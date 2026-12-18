import { Argument, Flag } from "effect/cli"
import { leaf } from "./shared"
import * as ops from "../ops/import"

const ref = Argument.String("ref")
const table = Argument.String("table")
const file = Flag.String("file")

export const importCommand = leaf("import", { ref, table, file }, (ctx, config) =>
  ops.run(ctx, config.ref, config.table, config.file)
)