import { Argument, Command, Flag } from "effect/cli"
import { Option } from "effect"
import { leaf } from "./shared"
import * as ops from "../ops/rows"

const ref = Argument.String("ref")
const table = Argument.String("table")
const key = Flag.atLeast(
  Flag.String("key").pipe(Flag.withDescription("Primary key column=value (repeat for composite keys)")),
  0
)
const set = Flag.atLeast(
  Flag.String("set").pipe(Flag.withDescription("column=value to set (repeat for multiple columns)")),
  0
)
const values = Flag.optional(Flag.String("values").pipe(Flag.withDescription("JSON object or array of objects")))
const valuesFile = Flag.optional(
  Flag.String("values-file").pipe(Flag.withDescription("Read JSON from a file, or - for stdin"))
)
const file = Flag.optional(Flag.String("file").pipe(Flag.withDescription("Read JSON from a file, or - for stdin")))
const yes = Flag.optional(Flag.Boolean("yes"))
const limit = Flag.optional(Flag.Int("limit"))
const offset = Flag.optional(Flag.Int("offset"))
const sort = Flag.optional(Flag.String("sort"))
const filter = Flag.optional(Flag.String("filter"))

const valuesFilePath = (config: { readonly "values-file"?: unknown }): string | undefined => {
  const value = config["values-file"] as Option.Option<string> | undefined
  return value !== undefined && Option.isSome(value) ? value.value : undefined
}

export const rowsGroup = Command.make("rows").pipe(
  Command.withDescription("Read and write rows"),
  Command.withSubcommands([
    leaf(
      "list",
      { ref, table, limit, offset, sort, filter },
      (ctx, config) =>
        ops.list(
          ctx,
          config.ref,
          config.table,
          Option.isSome(config.limit) ? String(config.limit.value) : undefined,
          Option.isSome(config.offset) ? String(config.offset.value) : undefined,
          Option.isSome(config.sort) ? config.sort.value : undefined,
          Option.isSome(config.filter) ? config.filter.value : undefined
        )
    ),
    leaf("get", { ref, table, key }, (ctx, config) => ops.get(ctx, config.ref, config.table, config.key)),
    leaf(
      "update",
      { ref, table, key, set, values, "values-file": valuesFile },
      (ctx, config) =>
        ops.update(
          ctx,
          config.ref,
          config.table,
          config.key,
          config.set,
          Option.isSome(config.values) ? config.values.value : undefined,
          valuesFilePath(config)
        )
    ),
    leaf(
      "insert",
      { ref, table, values, file },
      (ctx, config) =>
        ops.insert(
          ctx,
          config.ref,
          config.table,
          Option.isSome(config.values) ? config.values.value : undefined,
          Option.isSome(config.file) ? config.file.value : undefined
        )
    ),
    leaf(
      "duplicate",
      { ref, table, key, set, values, "values-file": valuesFile },
      (ctx, config) =>
        ops.duplicate(
          ctx,
          config.ref,
          config.table,
          config.key,
          config.set,
          Option.isSome(config.values) ? config.values.value : undefined,
          valuesFilePath(config)
        )
    ),
    leaf("delete", { ref, table, key, yes }, (ctx, config) =>
      ops.remove(ctx, config.ref, config.table, config.key, Option.isSome(config.yes) && config.yes.value)
    ),
  ])
)
