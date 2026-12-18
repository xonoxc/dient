import { Argument, Flag } from "effect/cli"
import { Option } from "effect"
import { leaf } from "./shared"
import * as ops from "../ops/query"

const ref = Argument.String("ref")
const sql = Flag.optional(Flag.String("sql").pipe(Flag.withDescription("SQL statement")))
const file = Flag.optional(Flag.String("file").pipe(Flag.withDescription("Read SQL from a file, or - for stdin")))
const noHistory = Flag.optional(Flag.Boolean("no-history"))

export const queryCommand = leaf("query", { ref, sql, file, "no-history": noHistory }, (ctx, config) => {
  const skipHistory =
    Option.isSome(config["no-history"] as Option.Option<boolean>) ? Boolean((config["no-history"] as { value: boolean }).value) : false
  const sqlValue = Option.isSome(config.sql) ? config.sql.value : undefined
  const fileValue = Option.isSome(config.file) ? config.file.value : undefined
  return ops.run(ctx, config.ref, sqlValue, fileValue, skipHistory)
})
