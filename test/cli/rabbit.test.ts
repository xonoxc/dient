import { describe, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { QueryError } from "@/drivers/types"
import type { RabbitMessage, RabbitQueue } from "@/rabbitmq/driver"
import { freshConfigFile } from "../support/services-fixture"
import { parseEnvelope, runCliForTest } from "../support/cli-fixture"
import {
  makeFakeRabbit,
  seedRabbitConnection,
  seedSqliteConnection,
  type FakeRabbit,
  type SeededRabbit,
} from "../support/cli-rabbit-fixture"

const queue: RabbitQueue = {
  name: "jobs",
  vhost: "/",
  durable: true,
  state: "running",
  messages: 3,
  messages_ready: 2,
  messages_unacknowledged: 1,
  consumers: 1,
}

const message: RabbitMessage = {
  payload: "hello",
  payload_bytes: 5,
  payload_encoding: "string",
  exchange: "events",
  routing_key: "jobs",
  properties: { content_type: "text/plain" },
}

const setup = async (): Promise<{ configPath: string; rabbit: SeededRabbit; sqlite: SeededRabbit }> => {
  const configPath = freshConfigFile()
  const rabbit = await seedRabbitConnection(configPath)
  const sqlite = await seedSqliteConnection(configPath)
  return { configPath, rabbit, sqlite }
}

const run = (
  fake: FakeRabbit,
  configPath: string,
  argv: ReadonlyArray<string>,
  options: { readonly stdin?: string } = {}
) =>
  runCliForTest(argv, {
    configPath,
    overrides: { rabbitMqDriver: fake.layer },
    stdin: options.stdin,
  })

const methods = (fake: FakeRabbit): ReadonlyArray<string> => fake.calls.map(call => call.method)

const callOf = (fake: FakeRabbit, method: string): RabbitCall => {
  const found = fake.calls.find(call => call.method === method)
  if (found === undefined) throw new Error(`expected a ${method} call; got ${methods(fake).join(", ")}`)
  return found
}

interface RabbitCall {
  readonly method: string
  readonly args: ReadonlyArray<unknown>
}

describe("rabbit list commands", () => {
  test("queues list returns the queues and disconnects", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit({ queues: [queue] })

    const result = await run(fake, configPath, ["rabbit", "queues", "list", rabbit.connection.id])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { queues: [queue] } })
    expect(methods(fake)).toEqual(["connect", "listQueues", "disconnect"])
    expect(callOf(fake, "listQueues").args[0]).toMatchObject({ id: "rabbit-handle", engine: "rabbitmq" })
  })

  test("exchanges list returns the exchanges", async () => {
    const { configPath, rabbit } = await setup()
    const exchange = { name: "events", vhost: "/", type: "topic", durable: true }
    const fake = makeFakeRabbit({ exchanges: [exchange] })

    const result = await run(fake, configPath, ["rabbit", "exchanges", "list", rabbit.connection.id])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { exchanges: [exchange] } })
    expect(methods(fake)).toEqual(["connect", "listExchanges", "disconnect"])
  })

  test("bindings list returns the bindings", async () => {
    const { configPath, rabbit } = await setup()
    const binding = {
      source: "events",
      destination: "jobs",
      destination_type: "queue" as const,
      routing_key: "jobs",
      properties_key: "jobs",
    }
    const fake = makeFakeRabbit({ bindings: [binding] })

    const result = await run(fake, configPath, ["rabbit", "bindings", "list", rabbit.connection.id])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { bindings: [binding] } })
    expect(methods(fake)).toEqual(["connect", "listBindings", "disconnect"])
  })

  test("consumers list returns the consumers", async () => {
    const { configPath, rabbit } = await setup()
    const consumer = {
      consumer_tag: "worker-1",
      queue: { name: "jobs", vhost: "/" },
      prefetch_count: 10,
      active: true,
    }
    const fake = makeFakeRabbit({ consumers: [consumer] })

    const result = await run(fake, configPath, ["rabbit", "consumers", "list", rabbit.connection.id])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { consumers: [consumer] } })
    expect(methods(fake)).toEqual(["connect", "listConsumers", "disconnect"])
  })
})

describe("rabbit queues peek", () => {
  test("defaults to 20 messages", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit({ messages: [message] })

    const result = await run(fake, configPath, ["rabbit", "queues", "peek", rabbit.connection.id, "jobs"])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { queue: "jobs", messages: [message] } })
    expect(callOf(fake, "peekMessages").args.slice(1)).toEqual(["jobs", 20])
  })

  test("accepts a custom count and returns an empty list", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit({ messages: [] })

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "peek",
      rabbit.connection.id,
      "jobs",
      "--count",
      "3",
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { queue: "jobs", messages: [] } })
    expect(callOf(fake, "peekMessages").args.slice(1)).toEqual(["jobs", 3])
  })

  test("rejects out-of-range counts as usage", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "peek",
      rabbit.connection.id,
      "jobs",
      "--count",
      "0",
    ])

    expect(result.exitCode).toBe(2)
    expect(parseEnvelope(result.stdout).error?.code).toBe("usage")
    expect(fake.calls).toEqual([])
  })
})

describe("rabbit queues take", () => {
  test("returns the message when --yes is supplied", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit({ taken: message })

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "take",
      rabbit.connection.id,
      "jobs",
      "--yes",
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { queue: "jobs", message } })
    expect(methods(fake)).toEqual(["connect", "takeMessage", "disconnect"])
    expect(callOf(fake, "takeMessage").args.slice(1)).toEqual(["jobs"])
  })

  test("returns null as a success when the queue is empty", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit({ taken: null })

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "take",
      rabbit.connection.id,
      "jobs",
      "--yes",
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { queue: "jobs", message: null } })
  })

  test("requires --yes before touching the driver", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, ["rabbit", "queues", "take", rabbit.connection.id, "jobs"])

    expect(result.exitCode).toBe(2)
    expect(parseEnvelope(result.stdout).error?.code).toBe("confirmation_required")
    expect(fake.calls).toEqual([])
  })

  test("refuses on a read-only session before touching the driver", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "--readonly",
      "rabbit",
      "queues",
      "take",
      rabbit.connection.id,
      "jobs",
      "--yes",
    ])

    expect(result.exitCode).toBe(4)
    expect(parseEnvelope(result.stdout).error?.code).toBe("read_only")
    expect(fake.calls).toEqual([])
  })

  test("refuses on a read-only connection before touching the driver", async () => {
    const configPath = freshConfigFile()
    const rabbit = await seedRabbitConnection(configPath, { readOnly: true })
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "take",
      rabbit.connection.id,
      "jobs",
      "--yes",
    ])

    expect(result.exitCode).toBe(4)
    expect(parseEnvelope(result.stdout).error?.code).toBe("read_only")
    expect(fake.calls).toEqual([])
  })
})

describe("rabbit queues move", () => {
  test("requires both queue flags", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "move",
      rabbit.connection.id,
      "--from",
      "source",
      "--yes",
    ])

    expect(result.exitCode).toBe(2)
    expect(parseEnvelope(result.stdout).error?.code).toBe("usage")
    expect(fake.calls).toEqual([])
  })

  test("requires --yes", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "move",
      rabbit.connection.id,
      "--from",
      "source",
      "--to",
      "target",
    ])

    expect(result.exitCode).toBe(2)
    expect(parseEnvelope(result.stdout).error?.code).toBe("confirmation_required")
    expect(fake.calls).toEqual([])
  })

  test("moves one message and includes it in the result", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit({ moved: { moved: true, message } })

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "move",
      rabbit.connection.id,
      "--from",
      "source",
      "--to",
      "target",
      "--yes",
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({
      ok: true,
      data: { from: "source", to: "target", moved: true, message },
    })
    expect(callOf(fake, "moveMessage").args.slice(1)).toEqual(["source", "target"])
  })

  test("reports moved false without a message key", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit({ moved: { moved: false } })

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "move",
      rabbit.connection.id,
      "--from",
      "source",
      "--to",
      "target",
      "--yes",
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({
      ok: true,
      data: { from: "source", to: "target", moved: false },
    })
  })

  test("refuses on a read-only session", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "--readonly",
      "rabbit",
      "queues",
      "move",
      rabbit.connection.id,
      "--from",
      "source",
      "--to",
      "target",
      "--yes",
    ])

    expect(result.exitCode).toBe(4)
    expect(parseEnvelope(result.stdout).error?.code).toBe("read_only")
    expect(fake.calls).toEqual([])
  })
})

describe("rabbit queues declare", () => {
  test("defaults to durable with no arguments", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, ["rabbit", "queues", "declare", rabbit.connection.id, "new-queue"])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({
      ok: true,
      data: { declared: "queue", name: "new-queue", durable: true },
    })
    expect(callOf(fake, "declareQueue").args.slice(1)).toEqual(["new-queue", { durable: true }])
  })

  test("supports --no-durable and --args", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "declare",
      rabbit.connection.id,
      "new-queue",
      "--no-durable",
      "--args",
      '{"x-max-length":10}',
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({
      ok: true,
      data: { declared: "queue", name: "new-queue", durable: false },
    })
    expect(callOf(fake, "declareQueue").args.slice(1)).toEqual([
      "new-queue",
      { durable: false, arguments: { "x-max-length": 10 } },
    ])
  })

  test("rejects invalid --args JSON before touching the driver", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "declare",
      rabbit.connection.id,
      "new-queue",
      "--args",
      "{",
    ])

    expect(result.exitCode).toBe(2)
    expect(parseEnvelope(result.stdout).error?.code).toBe("usage")
    expect(parseEnvelope(result.stdout).error?.message).toContain("--args")
    expect(fake.calls).toEqual([])
  })

  test("rejects non-object --args before touching the driver", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "declare",
      rabbit.connection.id,
      "new-queue",
      "--args",
      "[]",
    ])

    expect(result.exitCode).toBe(2)
    expect(parseEnvelope(result.stdout).error?.code).toBe("usage")
    expect(fake.calls).toEqual([])
  })

  test("refuses on a read-only session", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "--readonly",
      "rabbit",
      "queues",
      "declare",
      rabbit.connection.id,
      "new-queue",
    ])

    expect(result.exitCode).toBe(4)
    expect(parseEnvelope(result.stdout).error?.code).toBe("read_only")
    expect(fake.calls).toEqual([])
  })
})

describe("rabbit exchanges declare", () => {
  test("defaults to durable and not auto-delete", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "exchanges",
      "declare",
      rabbit.connection.id,
      "events",
      "--type",
      "fanout",
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({
      ok: true,
      data: { declared: "exchange", name: "events", type: "fanout", durable: true, autoDelete: false },
    })
    expect(callOf(fake, "declareExchange").args.slice(1)).toEqual([
      "events",
      "fanout",
      { durable: true, autoDelete: false },
    ])
  })

  test("supports --no-durable and --auto-delete", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "exchanges",
      "declare",
      rabbit.connection.id,
      "events",
      "--type",
      "topic",
      "--no-durable",
      "--auto-delete",
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({
      ok: true,
      data: { declared: "exchange", name: "events", type: "topic", durable: false, autoDelete: true },
    })
    expect(callOf(fake, "declareExchange").args.slice(1)).toEqual([
      "events",
      "topic",
      { durable: false, autoDelete: true },
    ])
  })

  test("rejects an invalid exchange type", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "exchanges",
      "declare",
      rabbit.connection.id,
      "events",
      "--type",
      "custom",
    ])

    expect(result.exitCode).toBe(2)
    expect(parseEnvelope(result.stdout).error?.code).toBe("usage")
    expect(fake.calls).toEqual([])
  })

  test("refuses on a read-only session", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "--readonly",
      "rabbit",
      "exchanges",
      "declare",
      rabbit.connection.id,
      "events",
      "--type",
      "direct",
    ])

    expect(result.exitCode).toBe(4)
    expect(parseEnvelope(result.stdout).error?.code).toBe("read_only")
    expect(fake.calls).toEqual([])
  })
})

describe("rabbit destructive commands", () => {
  test("queues delete requires --yes", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, ["rabbit", "queues", "delete", rabbit.connection.id, "jobs"])

    expect(result.exitCode).toBe(2)
    expect(parseEnvelope(result.stdout).error?.code).toBe("confirmation_required")
    expect(fake.calls).toEqual([])
  })

  test("queues delete deletes with --yes", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "delete",
      rabbit.connection.id,
      "jobs",
      "--yes",
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { deleted: "queue", name: "jobs" } })
    expect(callOf(fake, "deleteQueue").args.slice(1)).toEqual(["jobs"])
  })

  test("queues purge requires --yes and purges with it", async () => {
    const { configPath, rabbit } = await setup()
    const withoutYes = makeFakeRabbit()
    const denied = await run(withoutYes, configPath, ["rabbit", "queues", "purge", rabbit.connection.id, "jobs"])
    expect(denied.exitCode).toBe(2)
    expect(parseEnvelope(denied.stdout).error?.code).toBe("confirmation_required")
    expect(withoutYes.calls).toEqual([])

    const fake = makeFakeRabbit()
    const result = await run(fake, configPath, [
      "rabbit",
      "queues",
      "purge",
      rabbit.connection.id,
      "jobs",
      "--yes",
    ])
    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { purged: "queue", name: "jobs" } })
    expect(callOf(fake, "purgeQueue").args.slice(1)).toEqual(["jobs"])
  })

  test("exchanges delete requires --yes and deletes with it", async () => {
    const { configPath, rabbit } = await setup()
    const withoutYes = makeFakeRabbit()
    const denied = await run(withoutYes, configPath, [
      "rabbit",
      "exchanges",
      "delete",
      rabbit.connection.id,
      "events",
    ])
    expect(denied.exitCode).toBe(2)
    expect(parseEnvelope(denied.stdout).error?.code).toBe("confirmation_required")
    expect(withoutYes.calls).toEqual([])

    const fake = makeFakeRabbit()
    const result = await run(fake, configPath, [
      "rabbit",
      "exchanges",
      "delete",
      rabbit.connection.id,
      "events",
      "--yes",
    ])
    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { deleted: "exchange", name: "events" } })
    expect(callOf(fake, "deleteExchange").args.slice(1)).toEqual(["events"])
  })

  test("refuses delete/purge on a read-only session", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "--readonly",
      "rabbit",
      "queues",
      "delete",
      rabbit.connection.id,
      "jobs",
      "--yes",
    ])

    expect(result.exitCode).toBe(4)
    expect(parseEnvelope(result.stdout).error?.code).toBe("read_only")
    expect(fake.calls).toEqual([])
  })
})

describe("rabbit bindings", () => {
  test("binds a queue with routing key and arguments", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "bindings",
      "bind",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--queue",
      "jobs",
      "--routing-key",
      "jobs.created",
      "--args",
      '{"x-match":"all"}',
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({
      ok: true,
      data: { bound: true, exchange: "events", queue: "jobs", routingKey: "jobs.created" },
    })
    expect(callOf(fake, "bindQueue").args.slice(1)).toEqual([
      "events",
      "jobs",
      "jobs.created",
      { "x-match": "all" },
    ])
  })

  test("defaults the routing key to an empty string", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "bindings",
      "bind",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--queue",
      "jobs",
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({
      ok: true,
      data: { bound: true, exchange: "events", queue: "jobs", routingKey: "" },
    })
    expect(callOf(fake, "bindQueue").args.slice(1)).toEqual(["events", "jobs", "", undefined])
  })

  test("unbinds using an explicit RabbitBinding", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "bindings",
      "unbind",
      rabbit.connection.id,
      "--source",
      "events",
      "--destination",
      "jobs",
      "--destination-type",
      "queue",
      "--routing-key",
      "jobs",
      "--properties-key",
      "jobs",
      "--args",
      '{"x-match":"all"}',
      "--yes",
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { unbound: true } })
    expect(callOf(fake, "unbindQueue").args[1]).toEqual({
      source: "events",
      destination: "jobs",
      destination_type: "queue",
      routing_key: "jobs",
      properties_key: "jobs",
      arguments: { "x-match": "all" },
    })
  })

  test("rejects an invalid destination type", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "bindings",
      "unbind",
      rabbit.connection.id,
      "--source",
      "events",
      "--destination",
      "jobs",
      "--destination-type",
      "topic",
      "--routing-key",
      "jobs",
      "--properties-key",
      "jobs",
      "--yes",
    ])

    expect(result.exitCode).toBe(2)
    expect(parseEnvelope(result.stdout).error?.code).toBe("usage")
    expect(fake.calls).toEqual([])
  })

  test("unbind requires --yes", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "bindings",
      "unbind",
      rabbit.connection.id,
      "--source",
      "events",
      "--destination",
      "jobs",
      "--destination-type",
      "queue",
      "--routing-key",
      "jobs",
      "--properties-key",
      "jobs",
    ])

    expect(result.exitCode).toBe(2)
    expect(parseEnvelope(result.stdout).error?.code).toBe("confirmation_required")
    expect(fake.calls).toEqual([])
  })

  test("refuses bind and unbind on a read-only session", async () => {
    const { configPath, rabbit } = await setup()
    const bindFake = makeFakeRabbit()
    const bindResult = await run(bindFake, configPath, [
      "--readonly",
      "rabbit",
      "bindings",
      "bind",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--queue",
      "jobs",
    ])
    expect(bindResult.exitCode).toBe(4)
    expect(parseEnvelope(bindResult.stdout).error?.code).toBe("read_only")
    expect(bindFake.calls).toEqual([])

    const unbindFake = makeFakeRabbit()
    const unbindResult = await run(unbindFake, configPath, [
      "--readonly",
      "rabbit",
      "bindings",
      "unbind",
      rabbit.connection.id,
      "--source",
      "events",
      "--destination",
      "jobs",
      "--destination-type",
      "queue",
      "--routing-key",
      "jobs",
      "--properties-key",
      "jobs",
      "--yes",
    ])
    expect(unbindResult.exitCode).toBe(4)
    expect(parseEnvelope(unbindResult.stdout).error?.code).toBe("read_only")
    expect(unbindFake.calls).toEqual([])
  })
})

describe("rabbit publish", () => {
  test("publishes a payload with properties", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit({ routed: true })

    const result = await run(fake, configPath, [
      "rabbit",
      "publish",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--routing-key",
      "jobs.created",
      "--payload",
      "hello",
      "--properties",
      '{"content_type":"text/plain"}',
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { routed: true } })
    expect(callOf(fake, "publish").args.slice(1)).toEqual([
      "events",
      "jobs.created",
      "hello",
      { content_type: "text/plain" },
    ])
  })

  test("omits properties when not provided and reports unrouted", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit({ routed: false })

    const result = await run(fake, configPath, [
      "rabbit",
      "publish",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--routing-key",
      "nowhere",
      "--payload",
      "hello",
    ])

    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { routed: false } })
    expect(callOf(fake, "publish").args.slice(1)).toEqual(["events", "nowhere", "hello", undefined])
  })

  test("reads the payload from a file and stdin", async () => {
    const { configPath, rabbit } = await setup()
    const dir = mkdtempSync(join(tmpdir(), "dient-rabbit-"))
    const file = join(dir, "payload.txt")
    writeFileSync(file, "from file")

    const fileFake = makeFakeRabbit()
    const fromFile = await run(fileFake, configPath, [
      "rabbit",
      "publish",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--routing-key",
      "rk",
      "--file",
      file,
    ])
    expect(fromFile.exitCode).toBe(0)
    expect(callOf(fileFake, "publish").args.slice(1)[2]).toBe("from file")

    const stdinFake = makeFakeRabbit()
    const fromStdin = await run(
      stdinFake,
      configPath,
      ["rabbit", "publish", rabbit.connection.id, "--exchange", "events", "--routing-key", "rk", "--file", "-"],
      { stdin: "from stdin" }
    )
    expect(fromStdin.exitCode).toBe(0)
    expect(callOf(stdinFake, "publish").args.slice(1)[2]).toBe("from stdin")
  })

  test("rejects both or neither payload sources", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const both = await run(fake, configPath, [
      "rabbit",
      "publish",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--routing-key",
      "rk",
      "--payload",
      "hello",
      "--file",
      "-",
    ])
    expect(both.exitCode).toBe(2)
    expect(parseEnvelope(both.stdout).error?.code).toBe("usage")

    const neither = await run(fake, configPath, [
      "rabbit",
      "publish",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--routing-key",
      "rk",
    ])
    expect(neither.exitCode).toBe(2)
    expect(parseEnvelope(neither.stdout).error?.code).toBe("usage")
    expect(fake.calls).toEqual([])
  })

  test("allows an explicit empty payload and empty properties object", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "rabbit",
      "publish",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--routing-key",
      "rk",
      "--payload",
      "",
      "--properties",
      "{}",
    ])

    expect(result.exitCode).toBe(0)
    expect(callOf(fake, "publish").args.slice(1)).toEqual(["events", "rk", "", {}])
  })

  test("rejects invalid or non-object --properties", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const invalid = await run(fake, configPath, [
      "rabbit",
      "publish",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--routing-key",
      "rk",
      "--payload",
      "hello",
      "--properties",
      "{",
    ])
    expect(invalid.exitCode).toBe(2)
    expect(parseEnvelope(invalid.stdout).error?.code).toBe("usage")
    expect(parseEnvelope(invalid.stdout).error?.message).toContain("--properties")

    const array = await run(fake, configPath, [
      "rabbit",
      "publish",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--routing-key",
      "rk",
      "--payload",
      "hello",
      "--properties",
      "[]",
    ])
    expect(array.exitCode).toBe(2)
    expect(parseEnvelope(array.stdout).error?.code).toBe("usage")
    expect(fake.calls).toEqual([])
  })

  test("refuses on a read-only session", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "--readonly",
      "rabbit",
      "publish",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--routing-key",
      "rk",
      "--payload",
      "hello",
    ])

    expect(result.exitCode).toBe(4)
    expect(parseEnvelope(result.stdout).error?.code).toBe("read_only")
    expect(fake.calls).toEqual([])
  })

  test("checks the read-only guard before argument validation", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, [
      "--readonly",
      "rabbit",
      "publish",
      rabbit.connection.id,
      "--exchange",
      "events",
      "--routing-key",
      "rk",
      "--payload",
      "hello",
      "--properties",
      "{",
    ])

    expect(result.exitCode).toBe(4)
    expect(parseEnvelope(result.stdout).error?.code).toBe("read_only")
    expect(fake.calls).toEqual([])
  })
})

describe("rabbit errors", () => {
  test("rejects a non-rabbitmq connection with unsupported", async () => {
    const { configPath, sqlite } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, ["rabbit", "queues", "list", sqlite.connection.id])

    expect(result.exitCode).toBe(2)
    expect(parseEnvelope(result.stdout).error?.code).toBe("unsupported")
    expect(fake.calls).toEqual([])
  })

  test("maps driver QueryError to the query exit code", async () => {
    const { configPath, rabbit } = await setup()
    const fake = makeFakeRabbit({
      failWith: new QueryError({ engine: "rabbitmq", message: "RabbitMQ management API 500: boom" }),
    })

    const result = await run(fake, configPath, ["rabbit", "queues", "list", rabbit.connection.id])

    expect(result.exitCode).toBe(6)
    const envelope = parseEnvelope(result.stdout)
    expect(envelope.ok).toBe(false)
    expect(envelope.error?.code).toBe("query")
    expect(envelope.error?.message).toContain("management API 500")
    expect(methods(fake)).toContain("disconnect")
  })

  test("reports an unknown connection as not_found", async () => {
    const { configPath } = await setup()
    const fake = makeFakeRabbit()

    const result = await run(fake, configPath, ["rabbit", "queues", "list", "missing"])

    expect(result.exitCode).toBe(3)
    expect(parseEnvelope(result.stdout).error?.code).toBe("not_found")
    expect(fake.calls).toEqual([])
  })
})
