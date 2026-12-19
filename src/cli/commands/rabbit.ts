import { Argument, Command, Flag } from "effect/cli"
import { Option } from "effect"
import { leaf } from "./shared"
import * as ops from "../ops/rabbit"

const ref = Argument.String("ref")
const queue = Argument.String("queue")
const name = Argument.String("name")
const yes = Flag.optional(Flag.Boolean("yes"))
const count = Flag.optional(Flag.Int("count").pipe(Flag.withDescription("Messages to peek (1-100, default 20)")))
const args = Flag.optional(Flag.String("args").pipe(Flag.withDescription("JSON object of arguments")))
const durable = Flag.Boolean("durable").pipe(
  Flag.withDefault(true),
  Flag.withDescription("Declare as durable (default true; use --no-durable to disable)")
)
const autoDelete = Flag.Boolean("auto-delete").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Delete the exchange when unused")
)
const routingKey = Flag.optional(Flag.String("routing-key").pipe(Flag.withDescription("Routing key")))

const stringOf = (value: Option.Option<string>): string | undefined =>
  Option.isSome(value) ? value.value : undefined

const isYes = (value: Option.Option<boolean>): boolean => Option.isSome(value) && value.value

const queuesGroup = Command.make("queues").pipe(
  Command.withDescription("Inspect and manage queues"),
  Command.withSubcommands([
    leaf("list", { ref }, (ctx, config) => ops.listQueues(ctx, config.ref)),
    leaf("peek", { ref, queue, count }, (ctx, config) =>
      ops.peek(
        ctx,
        config.ref,
        config.queue,
        Option.isSome(config.count) ? String(config.count.value) : undefined
      )
    ),
    leaf("take", { ref, queue, yes }, (ctx, config) =>
      ops.take(ctx, config.ref, config.queue, isYes(config.yes))
    ),
    leaf(
      "move",
      {
        ref,
        from: Flag.String("from").pipe(Flag.withDescription("Source queue")),
        to: Flag.String("to").pipe(Flag.withDescription("Destination queue")),
        yes,
      },
      (ctx, config) => ops.move(ctx, config.ref, config.from, config.to, isYes(config.yes))
    ),
    leaf("declare", { ref, name, durable, args }, (ctx, config) =>
      ops.declareQueue(ctx, config.ref, config.name, config.durable, stringOf(config.args))
    ),
    leaf("delete", { ref, name, yes }, (ctx, config) =>
      ops.deleteQueue(ctx, config.ref, config.name, isYes(config.yes))
    ),
    leaf("purge", { ref, name, yes }, (ctx, config) =>
      ops.purgeQueue(ctx, config.ref, config.name, isYes(config.yes))
    ),
  ])
)

const exchangesGroup = Command.make("exchanges").pipe(
  Command.withDescription("Inspect and manage exchanges"),
  Command.withSubcommands([
    leaf("list", { ref }, (ctx, config) => ops.listExchanges(ctx, config.ref)),
    leaf(
      "declare",
      {
        ref,
        name,
        type: Flag.String("type").pipe(Flag.withDescription("direct | fanout | topic | headers")),
        durable,
        "auto-delete": autoDelete,
      },
      (ctx, config) =>
        ops.declareExchange(ctx, config.ref, config.name, config.type, config.durable, config["auto-delete"])
    ),
    leaf("delete", { ref, name, yes }, (ctx, config) =>
      ops.deleteExchange(ctx, config.ref, config.name, isYes(config.yes))
    ),
  ])
)

const bindingsGroup = Command.make("bindings").pipe(
  Command.withDescription("Inspect, create, and remove queue bindings"),
  Command.withSubcommands([
    leaf("list", { ref }, (ctx, config) => ops.listBindings(ctx, config.ref)),
    leaf(
      "bind",
      {
        ref,
        exchange: Flag.String("exchange").pipe(Flag.withDescription("Source exchange")),
        queue: Flag.String("queue").pipe(Flag.withDescription("Destination queue")),
        "routing-key": routingKey,
        args,
      },
      (ctx, config) =>
        ops.bind(
          ctx,
          config.ref,
          config.exchange,
          config.queue,
          stringOf(config["routing-key"]),
          stringOf(config.args)
        )
    ),
    leaf(
      "unbind",
      {
        ref,
        source: Flag.String("source").pipe(Flag.withDescription("Binding source exchange")),
        destination: Flag.String("destination").pipe(Flag.withDescription("Binding destination")),
        "destination-type": Flag.String("destination-type").pipe(
          Flag.withDescription("queue or exchange")
        ),
        "routing-key": Flag.String("routing-key").pipe(Flag.withDescription("Binding routing key")),
        "properties-key": Flag.String("properties-key").pipe(
          Flag.withDescription("Binding properties key from `bindings list`")
        ),
        args,
        yes,
      },
      (ctx, config) =>
        ops.unbind(
          ctx,
          config.ref,
          {
            source: config.source,
            destination: config.destination,
            destinationType: config["destination-type"],
            routingKey: config["routing-key"],
            propertiesKey: config["properties-key"],
            argsRaw: stringOf(config.args),
          },
          isYes(config.yes)
        )
    ),
  ])
)

const consumersGroup = Command.make("consumers").pipe(
  Command.withDescription("Inspect queue consumers"),
  Command.withSubcommands([
    leaf("list", { ref }, (ctx, config) => ops.listConsumers(ctx, config.ref)),
  ])
)

export const rabbitGroup = Command.make("rabbit").pipe(
  Command.withDescription("Inspect and manage RabbitMQ"),
  Command.withSubcommands([
    queuesGroup,
    exchangesGroup,
    bindingsGroup,
    consumersGroup,
    leaf(
      "publish",
      {
        ref,
        exchange: Flag.String("exchange").pipe(Flag.withDescription("Target exchange")),
        "routing-key": Flag.String("routing-key").pipe(Flag.withDescription("Routing key")),
        payload: Flag.optional(
          Flag.String("payload").pipe(
            Flag.withDescription("Message payload (kept verbatim; an explicit empty string is allowed)")
          )
        ),
        file: Flag.optional(
          Flag.String("file").pipe(
            Flag.withDescription("Read the payload verbatim from a file, or - for stdin")
          )
        ),
        properties: Flag.optional(
          Flag.String("properties").pipe(Flag.withDescription("JSON object of message properties"))
        ),
      },
      (ctx, config) =>
        ops.publish(
          ctx,
          config.ref,
          config.exchange,
          config["routing-key"],
          stringOf(config.payload),
          stringOf(config.file),
          stringOf(config.properties)
        )
    ),
  ])
)
