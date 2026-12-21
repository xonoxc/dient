/**
 * Redis CLI operations. All protocol work is delegated to `RedisInspector`;
 * this layer only resolves the connection, enforces guards/confirmations,
 * validates CLI inputs with the app's Redis parsers, and shapes output.
 */
import { Effect, Result } from "effect"
import { readFileSync } from "node:fs"
import { ConfigStore } from "@/config"
import { ConnectionManager } from "@/connection/connection-manager"
import type { ActiveConnection } from "@/drivers/types"
import { QueryError } from "@/drivers/types"
import { RedisInspector, type RedisInspectorService } from "@/redis/redis-inspector"
import { parseRedisCommand, type ParsedRedisCommand } from "@/redis/command"
import { isRedisScore } from "@/redis/format"
import { parseRedisKeyDraft, parseRedisTtl, redisRowShape, type RedisRowShape } from "@/redis/editing"
import type { RedisRowUpdate } from "@/redis/types"
import { describeError } from "@/errors/describe"
import { fail, ok, parseJsonArray, parseJsonObject, parseLimit, type ArgResult } from "../args"
import { CliFailure } from "../errors"
import type { CliContext } from "../context"
import { CliInput, type CliInputService } from "../input"
import {
  assertConnectionWritable,
  resolveConnectionRef,
  withActiveConnection,
  type ConnectionTarget,
} from "../resolve"
import { requireWritable, requireYes } from "./util"
import { assertRedisCommandReadOnly, isRedisReadOnlyCommand } from "./redis-guard"
import { recordActivity } from "./activity"
import { jsonSafe } from "../json"

const toCliFailure = (error: unknown): CliFailure => {
  if (error instanceof CliFailure) return error
  if (error instanceof QueryError) {
    return new CliFailure({ code: "query", message: error.message, cause: error })
  }
  return new CliFailure({ code: "internal", message: describeError(error), cause: error })
}

const targetFor = (
  ref: string,
  command: string
): Effect.Effect<ConnectionTarget, CliFailure, ConfigStore> =>
  Effect.gen(function* () {
    const target = yield* resolveConnectionRef(ref)
    if (target.database.engine !== "redis") {
      return yield* Effect.fail(
        new CliFailure({
          code: "unsupported",
          message: `${command} is not supported on a ${target.database.engine} connection`,
        })
      )
    }
    return target
  })

const guardWritable = (
  ctx: CliContext,
  target: ConnectionTarget,
  action: string
): Effect.Effect<void, CliFailure> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, action)
    yield* assertConnectionWritable(ctx, target.connection, action)
  })

const runRedis = <A>(
  target: ConnectionTarget,
  use: (
    handle: ActiveConnection,
    inspector: RedisInspectorService
  ) => Effect.Effect<A, QueryError | CliFailure>,
  activity?: string
): Effect.Effect<A, CliFailure, ConfigStore | ConnectionManager | RedisInspector> =>
  Effect.gen(function* () {
    const inspector = yield* RedisInspector
    const store = yield* ConfigStore
    return yield* withActiveConnection(target.connection.id)(handle =>
      use(handle, inspector).pipe(
        Effect.mapError(toCliFailure),
        Effect.tap(() =>
          activity === undefined
            ? Effect.void
            : recordActivity(store, {
                kind: "redis",
                action: activity,
                connectionId: target.connection.id,
                databaseId: target.database.id,
              })
        )
      )
    )
  })

const readFileText = (path: string): Effect.Effect<string, CliFailure> =>
  Effect.try({
    try: () => readFileSync(path, "utf8"),
    catch: error =>
      new CliFailure({ code: "io", message: `cannot read ${path}: ${describeError(error)}` }),
  })

const readStdin = (): Effect.Effect<string, CliFailure, CliInputService> =>
  Effect.gen(function* () {
    const input = yield* CliInput
    return yield* input.readStdin
  })

const readFileOrStdin = (path: string): Effect.Effect<string, CliFailure, CliInputService> =>
  path === "-" ? readStdin() : readFileText(path)

const chooseText = (
  inline: string | undefined,
  file: string | undefined,
  inlineFlag: string,
  fileFlag: string
): Effect.Effect<string, CliFailure, CliInputService> => {
  if (inline !== undefined && file !== undefined) {
    return Effect.fail(
      new CliFailure({ code: "usage", message: `use either ${inlineFlag} or ${fileFlag}, not both` })
    )
  }
  if (inline !== undefined) return Effect.succeed(inline)
  if (file !== undefined) return readFileOrStdin(file)
  return Effect.fail(
    new CliFailure({ code: "usage", message: `pass either ${inlineFlag} or ${fileFlag}` })
  )
}

const parseCount = (raw: string | undefined, fallback: number, max: number): Effect.Effect<number, CliFailure> =>
  Effect.gen(function* () {
    const parsed = parseLimit(raw, fallback, max, "--count")
    if (!parsed.ok) return yield* Effect.fail(parsed.failure)
    return parsed.value
  })

export const keysList = (
  ctx: CliContext,
  ref: string,
  options: { readonly match?: string; readonly count?: string; readonly token?: string }
): Effect.Effect<
  { readonly rows: ReadonlyArray<{ readonly key: string; readonly type: string; readonly ttl: number }>; readonly total: number; readonly nextToken: string | null },
  CliFailure,
  ConfigStore | ConnectionManager | RedisInspector
> =>
  Effect.gen(function* () {
    const target = yield* targetFor(ref, "redis keys list")
    const count = yield* parseCount(options.count, 100, 5000)
    const token = options.token ?? null
    return yield* runRedis(target, (handle, inspector) =>
      inspector.listKeys(handle, {
        token,
        count,
        ...(options.match === undefined ? {} : { match: options.match }),
      })
    )
  })

export const keysDescribe = (
  ctx: CliContext,
  ref: string,
  key: string
): Effect.Effect<{ readonly info: unknown }, CliFailure, ConfigStore | ConnectionManager | RedisInspector> =>
  Effect.gen(function* () {
    const target = yield* targetFor(ref, "redis keys describe")
    return yield* runRedis(target, (handle, inspector) =>
      inspector.describeKey(handle, key).pipe(Effect.map(info => ({ info })))
    )
  })

export const keysValue = (
  ctx: CliContext,
  ref: string,
  key: string,
  countRaw: string | undefined,
  token: string | undefined
): Effect.Effect<
  unknown,
  CliFailure,
  ConfigStore | ConnectionManager | RedisInspector
> =>
  Effect.gen(function* () {
    const target = yield* targetFor(ref, "redis keys value")
    const count = yield* parseCount(countRaw, 100, 5000)
    return yield* runRedis(target, (handle, inspector) =>
      inspector.loadValue(handle, key, { token: token ?? null, count })
    )
  })

export const keysRead = (
  ctx: CliContext,
  ref: string,
  key: string
): Effect.Effect<
  { readonly key: string; readonly info: unknown; readonly text: string },
  CliFailure,
  ConfigStore | ConnectionManager | RedisInspector
> =>
  Effect.gen(function* () {
    const target = yield* targetFor(ref, "redis keys read")
    return yield* runRedis(target, (handle, inspector) =>
      Effect.gen(function* () {
        const info = yield* inspector.describeKey(handle, key)
        const text = yield* inspector.readValueText(handle, info)
        return { key, info, text }
      })
    )
  })

export const keysSet = (
  ctx: CliContext,
  ref: string,
  key: string,
  value: string | undefined,
  file: string | undefined
): Effect.Effect<
  { readonly key: string; readonly saved: true },
  CliFailure,
  ConfigStore | ConnectionManager | RedisInspector | CliInputService
> =>
  Effect.gen(function* () {
    const target = yield* targetFor(ref, "redis keys set")
    yield* guardWritable(ctx, target, "redis keys set")
    const text = yield* chooseText(value, file, "--value", "--file")
    yield* runRedis(
      target,
      (handle, inspector) =>
        Effect.gen(function* () {
          const info = yield* inspector.describeKey(handle, key)
          yield* inspector.updateText(handle, info, text)
        }),
      "redis keys set"
    )
    return { key, saved: true }
  })

export const keysCreate = (
  ctx: CliContext,
  ref: string,
  draftText: string | undefined,
  draftFile: string | undefined
): Effect.Effect<
  { readonly key: string; readonly type: string; readonly ttl: number; readonly created: true },
  CliFailure,
  ConfigStore | ConnectionManager | RedisInspector | CliInputService
> =>
  Effect.gen(function* () {
    const target = yield* targetFor(ref, "redis keys create")
    yield* guardWritable(ctx, target, "redis keys create")
    const content = yield* chooseText(draftText, draftFile, "--draft", "--draft-file")
    const parsed = parseRedisKeyDraft(content)
    if (!parsed.ok) return yield* Effect.fail(new CliFailure({ code: "usage", message: parsed.error }))
    const draft = parsed.draft
    yield* runRedis(target, (handle, inspector) => inspector.createKey(handle, draft), "redis keys create")
    return { key: draft.key, type: draft.type, ttl: draft.ttl, created: true }
  })

export const keysTtl = (
  ctx: CliContext,
  ref: string,
  key: string,
  rawTtl: string
): Effect.Effect<
  { readonly key: string; readonly ttl: number },
  CliFailure,
  ConfigStore | ConnectionManager | RedisInspector
> =>
  Effect.gen(function* () {
    const target = yield* targetFor(ref, "redis keys ttl")
    yield* guardWritable(ctx, target, "redis keys ttl")
    const parsed = parseRedisTtl(rawTtl)
    if (!parsed.ok) return yield* Effect.fail(new CliFailure({ code: "usage", message: parsed.error }))
    const ttl = parsed.ttl
    yield* runRedis(target, (handle, inspector) => inspector.setTtl(handle, key, ttl), "redis keys ttl")
    return { key, ttl }
  })

export const keysRename = (
  ctx: CliContext,
  ref: string,
  key: string,
  newKey: string
): Effect.Effect<
  { readonly key: string; readonly renamedTo: string },
  CliFailure,
  ConfigStore | ConnectionManager | RedisInspector
> =>
  Effect.gen(function* () {
    const target = yield* targetFor(ref, "redis keys rename")
    yield* guardWritable(ctx, target, "redis keys rename")
    yield* runRedis(target, (handle, inspector) => inspector.renameKey(handle, key, newKey), "redis keys rename")
    return { key, renamedTo: newKey }
  })

export const keysDelete = (
  ctx: CliContext,
  ref: string,
  keys: ReadonlyArray<string>,
  yes: boolean
): Effect.Effect<
  { readonly deleted: number },
  CliFailure,
  ConfigStore | ConnectionManager | RedisInspector
> =>
  Effect.gen(function* () {
    const target = yield* targetFor(ref, "redis keys delete")
    yield* guardWritable(ctx, target, "redis keys delete")
    yield* requireYes(yes, "delete Redis keys")
    yield* runRedis(target, (handle, inspector) => inspector.deleteKeys(handle, keys), "redis keys delete")
    return { deleted: keys.length }
  })

const coerceRedisInteger = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isInteger(value) ? value : null
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!/^-?\d+$/.test(trimmed)) return null
    const parsed = Number(trimmed)
    return Number.isInteger(parsed) ? parsed : null
  }
  return null
}

const redisScalarText = (value: unknown): string | null => {
  if (typeof value === "string") return value
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  if (typeof value === "boolean") return String(value)
  return null
}

const parseRedisUpdateRow = (
  shape: RedisRowShape,
  type: string,
  raw: Record<string, unknown>
): ArgResult<Record<string, unknown>> => {
  const names = new Set(shape.columns.map(column => column.name))
  for (const name of Object.keys(raw)) {
    if (!names.has(name)) {
      return fail("usage", `--row column "${name}" is not a column for Redis type "${type}"`)
    }
  }
  const missing = shape.columns.map(column => column.name).filter(name => !(name in raw))
  if (missing.length > 0) {
    return fail("usage", `--row is missing column(s): ${missing.join(", ")}`)
  }

  const row: Record<string, unknown> = {}
  for (const column of shape.columns) {
    const value = raw[column.name]
    if (column.type === "integer") {
      const parsed = coerceRedisInteger(value)
      if (parsed === null) return fail("usage", `--row column "${column.name}" expects an integer`)
      row[column.name] = parsed
      continue
    }
    const text = redisScalarText(value)
    if (text === null) {
      return fail("usage", `--row column "${column.name}" expects a string or number`)
    }
    if (type === "zset" && column.name === "score" && !isRedisScore(text)) {
      return fail("usage", `"score" expects a number`)
    }
    row[column.name] = text
  }
  return ok(row)
}

const parseRedisUpdates = (
  shape: RedisRowShape,
  type: string,
  raw: Record<string, unknown>
): ArgResult<Array<RedisRowUpdate>> => {
  const byName = new Map(shape.columns.map(column => [column.name, column]))
  const updates: Array<RedisRowUpdate> = []
  for (const [name, rawValue] of Object.entries(raw)) {
    const column = byName.get(name)
    if (!column) return fail("usage", `--set column "${name}" is not a column for Redis type "${type}"`)
    if (shape.primaryKey.includes(name)) {
      return fail("usage", `--set cannot change primary-key column "${name}"`)
    }
    const text = redisScalarText(rawValue)
    if (text === null) return fail("usage", `--set column "${name}" expects a string or number`)
    if (type === "zset" && name === "score" && !isRedisScore(text)) {
      return fail("usage", `"score" expects a number`)
    }
    updates.push({ column: name, param: text })
  }
  return ok(updates)
}

export const rowsUpdate = (
  ctx: CliContext,
  ref: string,
  key: string,
  rowRaw: string | undefined,
  setRaw: string | undefined
): Effect.Effect<
  { readonly key: string; readonly updates: ReadonlyArray<{ readonly column: string; readonly value: string }> },
  CliFailure,
  ConfigStore | ConnectionManager | RedisInspector
> =>
  Effect.gen(function* () {
    const target = yield* targetFor(ref, "redis rows update")
    yield* guardWritable(ctx, target, "redis rows update")
    if (rowRaw === undefined || setRaw === undefined) {
      return yield* Effect.fail(
        new CliFailure({ code: "usage", message: "--row and --set are required" })
      )
    }
    const parsedRow = parseJsonObject(rowRaw, "--row")
    if (!parsedRow.ok) return yield* Effect.fail(parsedRow.failure)
    const parsedSet = parseJsonObject(setRaw, "--set")
    if (!parsedSet.ok) return yield* Effect.fail(parsedSet.failure)
    if (Object.keys(parsedSet.value).length === 0) {
      return yield* Effect.fail(new CliFailure({ code: "no_changes", message: "no changes to apply" }))
    }

    return yield* runRedis(
      target,
      (handle, inspector) =>
        Effect.gen(function* () {
          const info = yield* inspector.describeKey(handle, key)
          const shape = redisRowShape(info.type)
          if (shape === null) {
            return yield* Effect.fail(
              new CliFailure({
                code: "unsupported",
                message: `editing Redis type "${info.type}" is not supported`,
              })
            )
          }
          const row = parseRedisUpdateRow(shape, info.type, parsedRow.value)
          if (!row.ok) return yield* Effect.fail(row.failure)
          const updates = parseRedisUpdates(shape, info.type, parsedSet.value)
          if (!updates.ok) return yield* Effect.fail(updates.failure)
          if (updates.value.length === 0) {
            return yield* Effect.fail(new CliFailure({ code: "no_changes", message: "no changes to apply" }))
          }
          yield* inspector.updateRow(handle, info, row.value, updates.value)
          return {
            key,
            updates: updates.value.map(update => ({ column: update.column, value: update.param })),
          }
        }),
      "redis rows update"
    )
  })

const deleteIdentityColumns = (type: string): ReadonlyArray<string> => {
  switch (type) {
    case "hash":
      return ["field"]
    case "list":
      return ["index"]
    case "set":
      return ["member"]
    case "zset":
      return ["member"]
    default:
      return []
  }
}

const parseRedisDeleteRows = (
  type: string,
  shape: RedisRowShape,
  rawRows: ReadonlyArray<unknown>
): ArgResult<Array<Record<string, unknown>>> => {
  const byName = new Map(shape.columns.map(column => [column.name, column]))
  const required = deleteIdentityColumns(type)
  const rows: Array<Record<string, unknown>> = []
  for (const item of rawRows) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return fail("usage", "--rows entries must be JSON objects")
    }
    const raw = item as Record<string, unknown>
    const row: Record<string, unknown> = {}
    for (const [name, rawValue] of Object.entries(raw)) {
      const column = byName.get(name)
      if (!column) return fail("usage", `--rows column "${name}" is not a column for Redis type "${type}"`)
      if (column.type === "integer") {
        const parsed = coerceRedisInteger(rawValue)
        if (parsed === null) return fail("usage", `--rows column "${name}" expects an integer`)
        row[name] = parsed
        continue
      }
      const text = redisScalarText(rawValue)
      if (text === null) return fail("usage", `--rows column "${name}" expects a string or number`)
      if (type === "zset" && name === "score" && !isRedisScore(text)) {
        return fail("usage", `"score" expects a number`)
      }
      row[name] = text
    }
    const missing = required.filter(name => !(name in row))
    if (missing.length > 0) {
      return fail("usage", `--rows entry is missing required column(s): ${missing.join(", ")}`)
    }
    rows.push(row)
  }
  return ok(rows)
}

export const rowsDelete = (
  ctx: CliContext,
  ref: string,
  key: string,
  rowsRaw: string | undefined,
  yes: boolean
): Effect.Effect<
  { readonly key: string; readonly deleted: number },
  CliFailure,
  ConfigStore | ConnectionManager | RedisInspector
> =>
  Effect.gen(function* () {
    const target = yield* targetFor(ref, "redis rows delete")
    yield* guardWritable(ctx, target, "redis rows delete")
    yield* requireYes(yes, "delete Redis rows")
    if (rowsRaw === undefined) {
      return yield* Effect.fail(new CliFailure({ code: "usage", message: "--rows is required" }))
    }
    const parsedRows = parseJsonArray(rowsRaw, "--rows")
    if (!parsedRows.ok) return yield* Effect.fail(parsedRows.failure)
    return yield* runRedis(
      target,
      (handle, inspector) =>
        Effect.gen(function* () {
          const info = yield* inspector.describeKey(handle, key)
          const shape = redisRowShape(info.type)
          if (shape === null) {
            return yield* Effect.fail(
              new CliFailure({
                code: "unsupported",
                message: `deleting rows from Redis type "${info.type}" is not supported`,
              })
            )
          }
          const rows = parseRedisDeleteRows(info.type, shape, parsedRows.value)
          if (!rows.ok) return yield* Effect.fail(rows.failure)
          yield* inspector.deleteRows(handle, info, rows.value)
          return { key, deleted: rows.value.length }
        }),
      "redis rows delete"
    )
  })

export const quoteRedisToken = (token: string): string => {
  const needsQuote = token === "" || /[\s"'\\]/.test(token)
  if (!needsQuote) return token
  return `"${token.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
}

export const buildRedisCommandLine = (tokens: ReadonlyArray<string>): string =>
  tokens.map(quoteRedisToken).join(" ")

export const parseRedisTokens = (
  tokens: ReadonlyArray<string>
): Result.Result<ParsedRedisCommand, string> => parseRedisCommand(buildRedisCommandLine(tokens))

export const command = (
  ctx: CliContext,
  ref: string,
  tokens: ReadonlyArray<string>
): Effect.Effect<
  { readonly command: string; readonly reply: unknown },
  CliFailure,
  ConfigStore | ConnectionManager | RedisInspector
> =>
  Effect.gen(function* () {
    const target = yield* targetFor(ref, "redis command")
    const parsed = parseRedisTokens(tokens)
    if (Result.isFailure(parsed)) {
      return yield* Effect.fail(new CliFailure({ code: "usage", message: parsed.failure }))
    }
    const parsedCommand = parsed.success
    yield* assertRedisCommandReadOnly(
      { session: ctx.readOnly, connection: target.connection.readOnly === true },
      parsedCommand
    )
    const reply = yield* runRedis(
      target,
      (handle, inspector) => inspector.runCommand(handle, buildRedisCommandLine(tokens)),
      isRedisReadOnlyCommand(parsedCommand.name) ? undefined : "redis command"
    )
    return { command: parsedCommand.display, reply: jsonSafe(reply) }
  })
