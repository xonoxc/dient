/**
 * RabbitMQ operations. Every leaf resolves a connection ref, enforces the
 * rabbitmq engine precondition, and opens the management handle through
 * `withActiveConnection` so the driver session is always closed. Mutations run
 * the session and connection read-only guards (plus `--yes` where required)
 * before any driver call.
 */
import { Effect } from "effect"
import { ConfigStore } from "@/config"
import { readFileSync } from "node:fs"
import { RabbitMqDriver, type RabbitBinding, type RabbitMqDriverService } from "@/rabbitmq/driver"
import type { ActiveConnection } from "@/drivers/types"
import type { CliContext } from "../context"
import { CliFailure } from "../errors"
import { parseJsonObject, parseLimit } from "../args"
import { CliInput, type CliInputService } from "../input"
import { assertConnectionWritable, resolveConnectionRef, withActiveConnection } from "../resolve"
import { requireWritable, requireYes } from "./util"
import { recordActivity } from "./activity"

type ExchangeType = "direct" | "fanout" | "topic" | "headers"

const EXCHANGE_TYPES: ReadonlyArray<ExchangeType> = ["direct", "fanout", "topic", "headers"]

interface Guard {
  readonly mutating: boolean
  readonly action: string
  /** Present for destructive commands; undefined means no confirmation. */
  readonly yes?: boolean
}

const mutate = (action: string, yes?: boolean): Guard => ({ mutating: true, action, yes })

/** Session-wide guard plus confirmation; runs before argument parsing in
 *  commands that validate flags before opening a connection. */
const guardMutation = (ctx: CliContext, guard: Guard) =>
  guard.mutating
    ? Effect.gen(function* () {
        yield* requireWritable(ctx.readOnly, guard.action)
        if (guard.yes !== undefined) yield* requireYes(guard.yes, guard.action)
      })
    : Effect.void

const withRabbit = <A, E>(
  ctx: CliContext,
  ref: string,
  command: string,
  guard: Guard,
  use: (handle: ActiveConnection, driver: RabbitMqDriverService) => Effect.Effect<A, E>
) =>
  Effect.gen(function* () {
    yield* guardMutation(ctx, guard)
    const target = yield* resolveConnectionRef(ref)
    if (target.database.engine !== "rabbitmq") {
      return yield* Effect.fail(
        new CliFailure({
          code: "unsupported",
          message: `${command} is not supported on a ${target.database.engine} connection`,
        })
      )
    }
    if (guard.mutating) yield* assertConnectionWritable(ctx, target.connection, guard.action)
    const driver = yield* RabbitMqDriver
    const store = yield* ConfigStore
    return yield* withActiveConnection(target.connection.id)(handle =>
      use(handle, driver).pipe(
        Effect.tap(() =>
          guard.mutating
            ? recordActivity(store, {
                kind: "rabbit",
                action: command,
                connectionId: target.connection.id,
                databaseId: target.database.id,
              })
            : Effect.void
        )
      )
    )
  })

const limit = (raw: string | undefined, fallback: number, max: number, option: string) => {
  const parsed = parseLimit(raw, fallback, max, option)
  return parsed.ok ? Effect.succeed(parsed.value) : Effect.fail(parsed.failure)
}

const optionalJsonObject = (
  raw: string | undefined,
  option: string
): Effect.Effect<Record<string, unknown> | undefined, CliFailure> => {
  if (raw === undefined) return Effect.succeed(undefined)
  const parsed = parseJsonObject(raw, option)
  return parsed.ok ? Effect.succeed(parsed.value) : Effect.fail(parsed.failure)
}

const exchangeType = (raw: string): Effect.Effect<ExchangeType, CliFailure> =>
  EXCHANGE_TYPES.includes(raw as ExchangeType)
    ? Effect.succeed(raw as ExchangeType)
    : Effect.fail(
        new CliFailure({
          code: "usage",
          message: `--type must be one of: ${EXCHANGE_TYPES.join(", ")}`,
        })
      )

const destinationType = (raw: string): Effect.Effect<"queue" | "exchange", CliFailure> =>
  raw === "queue" || raw === "exchange"
    ? Effect.succeed(raw)
    : Effect.fail(
        new CliFailure({ code: "usage", message: "--destination-type must be queue or exchange" })
      )

const readPayload = (
  payload: string | undefined,
  file: string | undefined
): Effect.Effect<string, CliFailure, CliInputService> =>
  Effect.gen(function* () {
    if (payload !== undefined && file !== undefined) {
      return yield* Effect.fail(
        new CliFailure({ code: "usage", message: "pass either --payload or --file, not both" })
      )
    }
    if (payload === undefined && file === undefined) {
      return yield* Effect.fail(new CliFailure({ code: "usage", message: "pass --payload or --file" }))
    }
    if (payload !== undefined) return payload
    if (file === "-") return yield* (yield* CliInput).readStdin
    const path = file!
    return yield* Effect.try({
      try: () => readFileSync(path, "utf8"),
      catch: (error: unknown) =>
        new CliFailure({
          code: "io",
          message: `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
        }),
    })
  })

export const listQueues = (ctx: CliContext, ref: string) =>
  withRabbit(ctx, ref, "rabbit queues list", { mutating: false, action: "list queues" }, (_handle, driver) =>
    driver.listQueues(_handle).pipe(Effect.map(queues => ({ queues })))
  )

export const listExchanges = (ctx: CliContext, ref: string) =>
  withRabbit(ctx, ref, "rabbit exchanges list", { mutating: false, action: "list exchanges" }, (_handle, driver) =>
    driver.listExchanges(_handle).pipe(Effect.map(exchanges => ({ exchanges })))
  )

export const listBindings = (ctx: CliContext, ref: string) =>
  withRabbit(ctx, ref, "rabbit bindings list", { mutating: false, action: "list bindings" }, (_handle, driver) =>
    driver.listBindings(_handle).pipe(Effect.map(bindings => ({ bindings })))
  )

export const listConsumers = (ctx: CliContext, ref: string) =>
  withRabbit(ctx, ref, "rabbit consumers list", { mutating: false, action: "list consumers" }, (_handle, driver) =>
    driver.listConsumers(_handle).pipe(Effect.map(consumers => ({ consumers })))
  )

export const peek = (ctx: CliContext, ref: string, queue: string, countRaw: string | undefined) =>
  Effect.gen(function* () {
    const count = yield* limit(countRaw, 20, 100, "--count")
    return yield* withRabbit(
      ctx,
      ref,
      "rabbit queues peek",
      { mutating: false, action: "peek at messages" },
      (handle, driver) =>
        driver.peekMessages(handle, queue, count).pipe(Effect.map(messages => ({ queue, messages })))
    )
  })

export const take = (ctx: CliContext, ref: string, queue: string, yes: boolean) =>
  withRabbit(ctx, ref, "rabbit queues take", mutate("take a message", yes), (handle, driver) =>
    driver.takeMessage(handle, queue).pipe(Effect.map(message => ({ queue, message })))
  )

export const move = (ctx: CliContext, ref: string, from: string, to: string, yes: boolean) =>
  withRabbit(ctx, ref, "rabbit queues move", mutate("move a message", yes), (handle, driver) =>
    driver.moveMessage(handle, from, to).pipe(
      Effect.map(result => ({
        from,
        to,
        moved: result.moved,
        ...(result.message === undefined ? {} : { message: result.message }),
      }))
    )
  )

export const declareQueue = (
  ctx: CliContext,
  ref: string,
  name: string,
  durable: boolean,
  argsRaw: string | undefined
) =>
  Effect.gen(function* () {
    const guard = mutate("declare a queue")
    yield* guardMutation(ctx, guard)
    const args = yield* optionalJsonObject(argsRaw, "--args")
    return yield* withRabbit(
      ctx,
      ref,
      "rabbit queues declare",
      guard,
      (handle, driver) =>
        driver
          .declareQueue(handle, name, args === undefined ? { durable } : { durable, arguments: args })
          .pipe(Effect.as({ declared: "queue" as const, name, durable }))
    )
  })

export const deleteQueue = (ctx: CliContext, ref: string, name: string, yes: boolean) =>
  withRabbit(ctx, ref, "rabbit queues delete", mutate("delete a queue", yes), (handle, driver) =>
    driver.deleteQueue(handle, name).pipe(Effect.as({ deleted: "queue" as const, name }))
  )

export const purgeQueue = (ctx: CliContext, ref: string, name: string, yes: boolean) =>
  withRabbit(ctx, ref, "rabbit queues purge", mutate("purge a queue", yes), (handle, driver) =>
    driver.purgeQueue(handle, name).pipe(Effect.as({ purged: "queue" as const, name }))
  )

export const declareExchange = (
  ctx: CliContext,
  ref: string,
  name: string,
  typeRaw: string,
  durable: boolean,
  autoDelete: boolean
) =>
  Effect.gen(function* () {
    const guard = mutate("declare an exchange")
    yield* guardMutation(ctx, guard)
    const type = yield* exchangeType(typeRaw)
    return yield* withRabbit(
      ctx,
      ref,
      "rabbit exchanges declare",
      guard,
      (handle, driver) =>
        driver
          .declareExchange(handle, name, type, { durable, autoDelete })
          .pipe(Effect.as({ declared: "exchange" as const, name, type, durable, autoDelete }))
    )
  })

export const deleteExchange = (ctx: CliContext, ref: string, name: string, yes: boolean) =>
  withRabbit(ctx, ref, "rabbit exchanges delete", mutate("delete an exchange", yes), (handle, driver) =>
    driver.deleteExchange(handle, name).pipe(Effect.as({ deleted: "exchange" as const, name }))
  )

export const bind = (
  ctx: CliContext,
  ref: string,
  exchange: string,
  queue: string,
  routingKey: string | undefined,
  argsRaw: string | undefined
) =>
  Effect.gen(function* () {
    const guard = mutate("bind a queue")
    yield* guardMutation(ctx, guard)
    const args = yield* optionalJsonObject(argsRaw, "--args")
    const key = routingKey ?? ""
    return yield* withRabbit(
      ctx,
      ref,
      "rabbit bindings bind",
      guard,
      (handle, driver) =>
        driver
          .bindQueue(handle, exchange, queue, key, args)
          .pipe(Effect.as({ bound: true, exchange, queue, routingKey: key }))
    )
  })

export const unbind = (
  ctx: CliContext,
  ref: string,
  input: {
    readonly source: string
    readonly destination: string
    readonly destinationType: string
    readonly routingKey: string
    readonly propertiesKey: string
    readonly argsRaw: string | undefined
  },
  yes: boolean
) =>
  Effect.gen(function* () {
    const guard = mutate("unbind a binding", yes)
    yield* guardMutation(ctx, guard)
    const destinationTypeValue = yield* destinationType(input.destinationType)
    const args = yield* optionalJsonObject(input.argsRaw, "--args")
    const binding: RabbitBinding = {
      source: input.source,
      destination: input.destination,
      destination_type: destinationTypeValue,
      routing_key: input.routingKey,
      properties_key: input.propertiesKey,
      ...(args === undefined ? {} : { arguments: args }),
    }
    return yield* withRabbit(
      ctx,
      ref,
      "rabbit bindings unbind",
      guard,
      (handle, driver) => driver.unbindQueue(handle, binding).pipe(Effect.as({ unbound: true }))
    )
  })

export const publish = (
  ctx: CliContext,
  ref: string,
  exchange: string,
  routingKey: string,
  payload: string | undefined,
  file: string | undefined,
  propertiesRaw: string | undefined
) =>
  Effect.gen(function* () {
    const guard = mutate("publish a message")
    yield* guardMutation(ctx, guard)
    const properties = yield* optionalJsonObject(propertiesRaw, "--properties")
    const text = yield* readPayload(payload, file)
    return yield* withRabbit(
      ctx,
      ref,
      "rabbit publish",
      guard,
      (handle, driver) =>
        driver.publish(handle, exchange, routingKey, text, properties).pipe(Effect.map(routed => ({ routed })))
    )
  })
