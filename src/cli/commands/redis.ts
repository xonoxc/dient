import { Argument, Command, Flag } from "effect/cli"
import { Option } from "effect"
import { leaf } from "./shared"
import * as ops from "../ops/redis"

const ref = Argument.String("ref")
const key = Argument.String("key")
const newKey = Argument.String("new-key")
const ttl = Argument.String("ttl")

const yes = Flag.optional(Flag.Boolean("yes"))
const match = Flag.optional(Flag.String("match").pipe(Flag.withDescription("SCAN MATCH glob pattern")))
const count = Flag.optional(Flag.Int("count").pipe(Flag.withDescription("Maximum items per page")))
const token = Flag.optional(Flag.String("token").pipe(Flag.withDescription("Opaque cursor from the previous page")))
const value = Flag.optional(Flag.String("value").pipe(Flag.withDescription("Replacement value text")))
const file = Flag.optional(Flag.String("file").pipe(Flag.withDescription("Read value from a file, or - for stdin")))
const draft = Flag.optional(Flag.String("draft").pipe(Flag.withDescription("JSON key draft")))
const draftFile = Flag.optional(
  Flag.String("draft-file").pipe(Flag.withDescription("Read the JSON key draft from a file, or - for stdin"))
)
const row = Flag.optional(Flag.String("row").pipe(Flag.withDescription("Original row as a JSON object")))
const set = Flag.optional(Flag.String("set").pipe(Flag.withDescription("Changes as a JSON object")))
const rowsFlag = Flag.optional(Flag.String("rows").pipe(Flag.withDescription("Rows to delete as a JSON array")))
const keysArg = Argument.String("key").pipe(Argument.variadic({ min: 1 }))
const commandArg = Argument.String("command").pipe(Argument.variadic({ min: 1 }))

const optionalString = (input: Option.Option<string> | undefined): string | undefined =>
  input !== undefined && Option.isSome(input) ? input.value : undefined

const optionalNumberString = (input: Option.Option<number> | undefined): string | undefined =>
  input !== undefined && Option.isSome(input) ? String(input.value) : undefined

const optionalBoolean = (input: Option.Option<boolean> | undefined): boolean =>
  input !== undefined && Option.isSome(input) && input.value

const listOf = (input: unknown): ReadonlyArray<string> =>
  Array.isArray(input) ? input.map(String) : input === undefined ? [] : [String(input)]

const keysGroup = Command.make("keys").pipe(
  Command.withDescription("Inspect and edit Redis keys"),
  Command.withSubcommands([
    leaf("list", { ref, match, count, token }, (ctx, config) =>
      ops.keysList(ctx, config.ref, {
        match: optionalString(config.match),
        count: optionalNumberString(config.count),
        token: optionalString(config.token),
      })
    ),
    leaf("describe", { ref, key }, (ctx, config) => ops.keysDescribe(ctx, config.ref, config.key)),
    leaf("value", { ref, key, count, token }, (ctx, config) =>
      ops.keysValue(ctx, config.ref, config.key, optionalNumberString(config.count), optionalString(config.token))
    ),
    leaf("read", { ref, key }, (ctx, config) => ops.keysRead(ctx, config.ref, config.key)),
    leaf("set", { ref, key, value, file }, (ctx, config) =>
      ops.keysSet(
        ctx,
        config.ref,
        config.key,
        optionalString(config.value),
        optionalString(config.file)
      )
    ),
    leaf("create", { ref, draft, "draft-file": draftFile }, (ctx, config) =>
      ops.keysCreate(
        ctx,
        config.ref,
        optionalString(config.draft),
        optionalString(config["draft-file"])
      )
    ),
    leaf("ttl", { ref, key, ttl }, (ctx, config) => ops.keysTtl(ctx, config.ref, config.key, config.ttl)),
    leaf("rename", { ref, key, newKey }, (ctx, config) =>
      ops.keysRename(ctx, config.ref, config.key, config.newKey)
    ),
    leaf("delete", { ref, key: keysArg, yes }, (ctx, config) =>
      ops.keysDelete(ctx, config.ref, listOf(config.key), optionalBoolean(config.yes))
    ),
  ])
)

const rowsGroup = Command.make("rows").pipe(
  Command.withDescription("Edit Redis collection rows"),
  Command.withSubcommands([
    leaf("update", { ref, key, row, set }, (ctx, config) =>
      ops.rowsUpdate(
        ctx,
        config.ref,
        config.key,
        optionalString(config.row),
        optionalString(config.set)
      )
    ),
    leaf("delete", { ref, key, rows: rowsFlag, yes }, (ctx, config) =>
      ops.rowsDelete(
        ctx,
        config.ref,
        config.key,
        optionalString(config.rows),
        optionalBoolean(config.yes)
      )
    ),
  ])
)

const commandLeaf = leaf("command", { ref, command: commandArg }, (ctx, config) =>
  ops.command(ctx, config.ref, listOf(config.command))
)

export const redisGroup = Command.make("redis").pipe(
  Command.withDescription("Inspect and edit Redis keys"),
  Command.withSubcommands([keysGroup, rowsGroup, commandLeaf])
)
