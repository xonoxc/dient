import { describe, expect, test } from "bun:test"
import { Result } from "effect"
import { parseRedisCommand } from "@/redis/command"
import { MAX_EDIT_BYTES } from "@/redis/redis-inspector"
import { parseEnvelope, runCliForTest, type CliRunResult } from "../support/cli-fixture"
import { freshConfigFile } from "../support/services-fixture"
import {
  describeHandler,
  makeFakeRedisDriver,
  seedCliConnection,
  type FakeRedisDriver,
  type RedisHandler,
} from "../support/cli-redis-fixture"

const setup = async (options: Parameters<typeof seedCliConnection>[1] = {}) => {
  const configPath = freshConfigFile()
  const seeded = await seedCliConnection(configPath, options)
  return { configPath, ref: seeded.connectionId, seeded }
}

const run = (
  configPath: string,
  fake: FakeRedisDriver,
  argv: ReadonlyArray<string>,
  options: { readonly stdin?: string } = {}
) =>
  runCliForTest(argv, {
    configPath,
    overrides: { redisDriver: fake.layer },
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
  })

const dataOf = (result: CliRunResult): any => {
  const envelope = parseEnvelope(result.stdout)
  expect(envelope.ok).toBe(true)
  return envelope.data
}

const errorOf = (result: CliRunResult): { code: string; message: string; hint?: string } => {
  const envelope = parseEnvelope(result.stdout)
  expect(envelope.ok).toBe(false)
  return envelope.error as { code: string; message: string; hint?: string }
}

const commandsOf = (fake: FakeRedisDriver) => fake.commands.map(entry => [entry.command, [...entry.args]])

const expectFailure = (result: CliRunResult, code: string, exitCode: number) => {
  expect(result.exitCode).toBe(exitCode)
  const error = errorOf(result)
  expect(error.code).toBe(code)
  return error
}

describe("redis CLI", () => {
  describe("engine and lifecycle", () => {
    test("rejects SQL connections as unsupported and never connects", async () => {
      const { configPath, ref } = await setup({ engine: "sqlite" })
      const fake = makeFakeRedisDriver(() => {
        throw new Error("should not call the Redis driver")
      })
      const result = await run(configPath, fake, ["redis", "keys", "list", ref])
      const error = expectFailure(result, "unsupported", 2)
      expect(error.message).toContain("sqlite")
      expect(fake.commands).toHaveLength(0)
      expect(fake.connects).toHaveLength(0)
    })

    test("connects once and disconnects after a successful command", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(describeHandler("hash", { length: 2, ttl: 60 }))
      const result = await run(configPath, fake, ["redis", "keys", "describe", ref, "user:1"])
      expect(result.exitCode).toBe(0)
      expect(fake.connects).toHaveLength(1)
      expect(fake.disconnects).toHaveLength(1)
      expect(fake.isActive()).toBe(false)
    })

    test("disconnects even when a Redis command fails", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver((command, args) => {
        if (command === "RENAMENX") return 0
        throw new Error(`unexpected ${command} ${args.join(" ")}`)
      })
      const result = await run(configPath, fake, ["redis", "keys", "rename", ref, "old", "taken"])
      expectFailure(result, "query", 6)
      expect(fake.connects).toHaveLength(1)
      expect(fake.disconnects).toHaveLength(1)
    })
  })

  describe("redis keys list", () => {
    test("scans keys with default cursor and count, mapping type/ttl/total", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver((command, args) => {
        if (command === "SCAN") return ["0", ["greeting", "user:1"]]
        if (command === "DBSIZE") return 2
        if (command === "TYPE") return args[0] === "greeting" ? "string" : "hash"
        if (command === "TTL") return args[0] === "greeting" ? -1 : 60
        throw new Error(`unexpected ${command}`)
      })
      const result = await run(configPath, fake, ["redis", "keys", "list", ref])
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({
        rows: [
          { key: "greeting", type: "string", ttl: -1 },
          { key: "user:1", type: "hash", ttl: 60 },
        ],
        total: 2,
        nextToken: null,
      })
      expect(fake.commands[0]).toEqual({ command: "SCAN", args: ["0", "COUNT", "100"] })
    })

    test("forwards --match, --count, and --token to SCAN", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver((command, args) => {
        if (command === "SCAN") return ["42", ["user:1"]]
        if (command === "DBSIZE") return 7
        if (command === "TYPE") return "hash"
        if (command === "TTL") return 15
        throw new Error(`unexpected ${command}`)
      })
      const result = await run(configPath, fake, [
        "redis",
        "keys",
        "list",
        ref,
        "--match",
        "user:*",
        "--count",
        "3",
        "--token",
        "9",
      ])
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({
        rows: [{ key: "user:1", type: "hash", ttl: 15 }],
        total: 7,
        nextToken: "42",
      })
      expect(fake.commands[0]).toEqual({
        command: "SCAN",
        args: ["9", "COUNT", "3", "MATCH", "user:*"],
      })
    })

    test("validates --count bounds before connecting", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(() => {
        throw new Error("should not call Redis")
      })
      for (const count of ["0", "5001"]) {
        const result = await run(configPath, fake, ["redis", "keys", "list", ref, "--count", count])
        const error = expectFailure(result, "usage", 2)
        expect(error.message).toContain("--count")
      }
      expect(fake.connects).toHaveLength(0)
      expect(fake.commands).toHaveLength(0)
    })
  })

  describe("redis keys describe and value", () => {
    test("describe returns key metadata from the inspector", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(
        describeHandler("hash", { ttl: 60, size: 64, encoding: "listpack", length: 2 })
      )
      const result = await run(configPath, fake, ["redis", "keys", "describe", ref, "user:1"])
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({
        info: { key: "user:1", type: "hash", ttl: 60, size: 64, encoding: "listpack", length: 2 },
      })
      expect(fake.commands.map(entry => entry.command)).toEqual(["TYPE", "TTL", "MEMORY", "OBJECT", "HLEN"])
    })

    test("value returns the string page shape", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(
        describeHandler("string", {
          ttl: 60,
          size: 5,
          encoding: "embstr",
          length: 5,
          rest: command => {
            if (command === "GETRANGE") return "hello"
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const result = await run(configPath, fake, ["redis", "keys", "value", ref, "greeting"])
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({
        info: { key: "greeting", type: "string", ttl: 60, size: 5, encoding: "embstr", length: 5 },
        columns: [{ name: "value" }],
        rows: [{ value: "hello" }],
        total: 1,
        nextToken: null,
        text: "hello",
      })
    })

    test("value returns the hash page shape and forwards count", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(
        describeHandler("hash", {
          length: 2,
          rest: (command, args) => {
            if (command === "HSCAN") return ["0", ["name", "alice", "age", "30"]]
            throw new Error(`unexpected ${command} ${args.join(" ")}`)
          },
        })
      )
      const result = await run(configPath, fake, ["redis", "keys", "value", ref, "user:1", "--count", "20"])
      expect(result.exitCode).toBe(0)
      const data = dataOf(result)
      expect(data.columns).toEqual([{ name: "field" }, { name: "value" }])
      expect(data.rows).toEqual([
        { field: "name", value: "alice" },
        { field: "age", value: "30" },
      ])
      expect(data.total).toBe(2)
      expect(data.nextToken).toBeNull()
      expect(fake.commands.find(entry => entry.command === "HSCAN")?.args).toEqual([
        "user:1",
        "0",
        "COUNT",
        "20",
      ])
    })

    test("value returns list, set, and zset page shapes", async () => {
      const { configPath, ref } = await setup()

      const listFake = makeFakeRedisDriver(
        describeHandler("list", {
          length: 5,
          rest: command => {
            if (command === "LRANGE") return ["two", "three"]
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const listResult = await run(configPath, listFake, [
        "redis",
        "keys",
        "value",
        ref,
        "jobs",
        "--token",
        "2",
        "--count",
        "2",
      ])
      expect(listResult.exitCode).toBe(0)
      expect(dataOf(listResult)).toMatchObject({
        columns: [{ name: "index" }, { name: "value" }],
        rows: [
          { index: 2, value: "two" },
          { index: 3, value: "three" },
        ],
        total: 5,
        nextToken: "4",
      })
      expect(listFake.commands.find(entry => entry.command === "LRANGE")?.args).toEqual(["jobs", "2", "3"])

      const setFake = makeFakeRedisDriver(
        describeHandler("set", {
          length: 2,
          rest: command => {
            if (command === "SSCAN") return ["0", ["red", "blue"]]
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const setResult = await run(configPath, setFake, ["redis", "keys", "value", ref, "tags"])
      expect(setResult.exitCode).toBe(0)
      expect(dataOf(setResult)).toMatchObject({
        columns: [{ name: "member" }],
        rows: [{ member: "red" }, { member: "blue" }],
        total: 2,
        nextToken: null,
      })

      const zsetFake = makeFakeRedisDriver(
        describeHandler("zset", {
          length: 2,
          rest: command => {
            if (command === "ZRANGE") {
              return [
                ["bob", 50],
                ["alice", 100],
              ]
            }
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const zsetResult = await run(configPath, zsetFake, ["redis", "keys", "value", ref, "board"])
      expect(zsetResult.exitCode).toBe(0)
      expect(dataOf(zsetResult)).toMatchObject({
        columns: [{ name: "rank" }, { name: "score" }, { name: "member" }],
        rows: [
          { rank: 1, score: "50", member: "bob" },
          { rank: 2, score: "100", member: "alice" },
        ],
        total: 2,
        nextToken: null,
      })
    })

    test("value returns stream and RedisJSON page shapes", async () => {
      const { configPath, ref } = await setup()

      const streamFake = makeFakeRedisDriver(
        describeHandler("stream", {
          length: 2,
          rest: (command, args) => {
            if (command === "XRANGE") {
              expect(args).toEqual(["events", "-", "+", "COUNT", "2"])
              return [
                ["1-0", ["type", "login"]],
                ["2-0", ["type", "logout"]],
              ]
            }
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const streamResult = await run(configPath, streamFake, [
        "redis",
        "keys",
        "value",
        ref,
        "events",
        "--count",
        "1",
      ])
      expect(streamResult.exitCode).toBe(0)
      expect(dataOf(streamResult)).toMatchObject({
        columns: [{ name: "id" }, { name: "fields" }],
        rows: [{ id: "1-0", fields: "type=login" }],
        entries: [{ id: "1-0", fields: [["type", "login"]] }],
        total: 2,
        nextToken: "1-0",
      })

      const jsonFake = makeFakeRedisDriver(
        describeHandler("ReJSON-RL", {
          size: 20,
          encoding: "raw",
          rest: command => {
            if (command === "JSON.GET") return '{"user":"alice","active":true}'
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const jsonResult = await run(configPath, jsonFake, ["redis", "keys", "value", ref, "doc"])
      expect(jsonResult.exitCode).toBe(0)
      const text = '{\n  "user": "alice",\n  "active": true\n}'
      expect(dataOf(jsonResult)).toMatchObject({
        columns: [{ name: "json" }],
        rows: [{ json: text }],
        text,
        total: 1,
      })
    })
  })

  describe("redis keys read", () => {
    test("returns info and full text for editable values", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(
        describeHandler("string", {
          length: 11,
          rest: (command, args) => {
            if (command === "GET") {
              expect(args).toEqual(["greeting"])
              return "hello world"
            }
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const result = await run(configPath, fake, ["redis", "keys", "read", ref, "greeting"])
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({
        key: "greeting",
        info: { key: "greeting", type: "string", ttl: -1, size: 64, encoding: "listpack", length: 11 },
        text: "hello world",
      })
    })

    test("surfaces MAX_EDIT_BYTES as a query error without fetching the value", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(
        describeHandler("string", {
          length: MAX_EDIT_BYTES + 1,
          rest: command => {
            if (command === "GET") throw new Error("should not GET a too-large value")
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const result = await run(configPath, fake, ["redis", "keys", "read", ref, "big"])
      const error = expectFailure(result, "query", 6)
      expect(error.message).toContain("too large to edit")
      expect(fake.commands.some(entry => entry.command === "GET")).toBe(false)
    })
  })

  describe("redis keys set", () => {
    test("string set emits SET key value KEEPTTL", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(
        describeHandler("string", {
          length: 5,
          rest: command => {
            if (command === "SET") return "OK"
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const result = await run(configPath, fake, [
        "redis",
        "keys",
        "set",
        ref,
        "greeting",
        "--value",
        "hello",
      ])
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({ key: "greeting", saved: true })
      expect(fake.mutations()).toEqual([{ command: "SET", args: ["greeting", "hello", "KEEPTTL"] }])
    })

    test("JSON set validates locally and emits JSON.SET key $ text", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(
        describeHandler("ReJSON-RL", {
          rest: command => {
            if (command === "JSON.SET") return "OK"
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const result = await run(configPath, fake, [
        "redis",
        "keys",
        "set",
        ref,
        "doc",
        "--value",
        '{"user":"alice"}',
      ])
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({ key: "doc", saved: true })
      expect(fake.mutations()).toEqual([
        { command: "JSON.SET", args: ["doc", "$", '{"user":"alice"}'] },
      ])
    })

    test("invalid JSON is refused before writing", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(describeHandler("ReJSON-RL"))
      const result = await run(configPath, fake, [
        "redis",
        "keys",
        "set",
        ref,
        "doc",
        "--value",
        "{",
      ])
      const error = expectFailure(result, "query", 6)
      expect(error.message).toContain("invalid JSON")
      expect(fake.mutations()).toHaveLength(0)
    })

    test("non-editable types fail as query errors", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(describeHandler("hash", { length: 1 }))
      const result = await run(configPath, fake, [
        "redis",
        "keys",
        "set",
        ref,
        "user:1",
        "--value",
        "x",
      ])
      const error = expectFailure(result, "query", 6)
      expect(error.message).toContain("not supported")
      expect(fake.mutations()).toHaveLength(0)
    })

    test("--file - reads stdin verbatim", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(
        describeHandler("string", {
          length: 1,
          rest: command => {
            if (command === "SET") return "OK"
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const result = await run(
        configPath,
        fake,
        ["redis", "keys", "set", ref, "greeting", "--file", "-"],
        { stdin: "from stdin\n" }
      )
      expect(result.exitCode).toBe(0)
      expect(fake.mutations()).toEqual([
        { command: "SET", args: ["greeting", "from stdin\n", "KEEPTTL"] },
      ])
    })

    test("rejects --value and --file together, or neither", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(describeHandler("string"))
      const both = await run(configPath, fake, [
        "redis",
        "keys",
        "set",
        ref,
        "greeting",
        "--value",
        "x",
        "--file",
        "-",
      ])
      expectFailure(both, "usage", 2)
      const neither = await run(configPath, fake, ["redis", "keys", "set", ref, "greeting"])
      expectFailure(neither, "usage", 2)
      expect(fake.connects).toHaveLength(0)
    })
  })

  describe("redis keys create", () => {
    const handler: RedisHandler = command => {
      if (command === "EXISTS") return 0
      if (command === "SET") return "OK"
      if (["HSET", "RPUSH", "SADD", "ZADD", "EXPIRE"].includes(command)) return 1
      throw new Error(`unexpected ${command}`)
    }

    test("creates string/hash/list/set/zset drafts with exact commands and ttl handling", async () => {
      const { configPath, ref } = await setup()
      const cases: Array<{
        draft: Record<string, unknown>
        expected: Array<[string, string[]]>
      }> = [
        {
          draft: { key: "greeting", type: "string", value: "hello", ttl: 60 },
          expected: [
            ["EXISTS", ["greeting"]],
            ["SET", ["greeting", "hello"]],
            ["EXPIRE", ["greeting", "60"]],
          ],
        },
        {
          draft: { key: "u:1", type: "hash", entries: { name: "alice", age: 30 } },
          expected: [
            ["EXISTS", ["u:1"]],
            ["HSET", ["u:1", "name", "alice", "age", "30"]],
          ],
        },
        {
          draft: { key: "jobs", type: "list", entries: ["one", "two"] },
          expected: [
            ["EXISTS", ["jobs"]],
            ["RPUSH", ["jobs", "one", "two"]],
          ],
        },
        {
          draft: { key: "tags", type: "set", entries: ["red", "blue"] },
          expected: [
            ["EXISTS", ["tags"]],
            ["SADD", ["tags", "red", "blue"]],
          ],
        },
        {
          draft: { key: "board", type: "zset", entries: { alice: 10, bob: "2.5" } },
          expected: [
            ["EXISTS", ["board"]],
            ["ZADD", ["board", "10", "alice", "2.5", "bob"]],
          ],
        },
      ]

      for (const entry of cases) {
        const fake = makeFakeRedisDriver(handler)
        const result = await run(configPath, fake, [
          "redis",
          "keys",
          "create",
          ref,
          "--draft",
          JSON.stringify(entry.draft),
        ])
        expect(result.exitCode).toBe(0)
        expect(dataOf(result)).toEqual({
          key: entry.draft.key,
          type: entry.draft.type,
          ttl: entry.draft.ttl ?? -1,
          created: true,
        })
        expect(commandsOf(fake)).toEqual(entry.expected)
      }
    })

    test("--draft-file - reads the draft from stdin", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(handler)
      const draft = JSON.stringify({ key: "greeting", type: "string", value: "hello" })
      const result = await run(
        configPath,
        fake,
        ["redis", "keys", "create", ref, "--draft-file", "-"],
        { stdin: draft }
      )
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({ key: "greeting", type: "string", ttl: -1, created: true })
    })

    test("invalid drafts are usage errors before any Redis call", async () => {
      const { configPath, ref } = await setup()
      const drafts = [
        "not json",
        JSON.stringify({ key: "", type: "string", value: "x" }),
        JSON.stringify({ key: "k", type: "wat" }),
        JSON.stringify({ key: "k", type: "string", value: "x", ttl: 0 }),
        JSON.stringify({ key: "k", type: "hash", entries: [] }),
        JSON.stringify({ key: "k", type: "zset", entries: { a: "high" } }),
      ]
      for (const draft of drafts) {
        const fake = makeFakeRedisDriver(() => {
          throw new Error("should not call Redis")
        })
        const result = await run(configPath, fake, [
          "redis",
          "keys",
          "create",
          ref,
          "--draft",
          draft,
        ])
        expectFailure(result, "usage", 2)
        expect(fake.commands).toHaveLength(0)
        expect(fake.connects).toHaveLength(0)
      }
    })

    test("existing key errors surface as query exit 6", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(command => {
        if (command === "EXISTS") return 1
        throw new Error(`unexpected ${command}`)
      })
      const result = await run(configPath, fake, [
        "redis",
        "keys",
        "create",
        ref,
        "--draft",
        JSON.stringify({ key: "greeting", type: "string", value: "hello" }),
      ])
      const error = expectFailure(result, "query", 6)
      expect(error.message).toContain("already exists")
      expect(fake.commands).toEqual([{ command: "EXISTS", args: ["greeting"] }])
    })

    test("rejects --draft and --draft-file together, or neither", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(handler)
      const both = await run(configPath, fake, [
        "redis",
        "keys",
        "create",
        ref,
        "--draft",
        "{}",
        "--draft-file",
        "-",
      ])
      expectFailure(both, "usage", 2)
      const neither = await run(configPath, fake, ["redis", "keys", "create", ref])
      expectFailure(neither, "usage", 2)
    })
  })

  describe("redis keys ttl and rename", () => {
    test("persist aliases clear expiry and positive integers expire", async () => {
      const { configPath, ref } = await setup()
      const cases: ReadonlyArray<readonly [string, number, string]> = [
        ["persist", -1, "PERSIST"],
        ["none", -1, "PERSIST"],
        ["-1", -1, "PERSIST"],
        ["no expiry", -1, "PERSIST"],
        ["90", 90, "EXPIRE"],
      ]
      for (const [ttlArg, ttl, command] of cases) {
        const fake = makeFakeRedisDriver(redisCommand => {
          if (redisCommand === "EXISTS") return 1
          if (redisCommand === "PERSIST" || redisCommand === "EXPIRE") return 1
          throw new Error(`unexpected ${redisCommand}`)
        })
        const result = await run(configPath, fake, ["redis", "keys", "ttl", ref, "greeting", ttlArg])
        expect(result.exitCode).toBe(0)
        expect(dataOf(result)).toEqual({ key: "greeting", ttl })
        expect(commandsOf(fake)).toEqual([
          ["EXISTS", ["greeting"]],
          [command, command === "EXPIRE" ? ["greeting", "90"] : ["greeting"]],
        ])
      }
    })

    test("rejects 0 and malformed ttl values before connecting", async () => {
      const { configPath, ref } = await setup()
      for (const ttl of ["0", "abc", "-2", "1.5"]) {
        const fake = makeFakeRedisDriver(() => {
          throw new Error("should not call Redis")
        })
        const result = await run(configPath, fake, ["redis", "keys", "ttl", ref, "greeting", ttl])
        expectFailure(result, "usage", 2)
        expect(fake.commands).toHaveLength(0)
        expect(fake.connects).toHaveLength(0)
      }
    })

    test("renames with RENAMENX and reports collisions as query errors", async () => {
      const { configPath, ref } = await setup()
      const okFake = makeFakeRedisDriver(command => {
        if (command === "RENAMENX") return 1
        throw new Error(`unexpected ${command}`)
      })
      const okResult = await run(configPath, okFake, ["redis", "keys", "rename", ref, "old", "new"])
      expect(okResult.exitCode).toBe(0)
      expect(dataOf(okResult)).toEqual({ key: "old", renamedTo: "new" })
      expect(commandsOf(okFake)).toEqual([["RENAMENX", ["old", "new"]]])

      const collisionFake = makeFakeRedisDriver(command => {
        if (command === "RENAMENX") return 0
        throw new Error(`unexpected ${command}`)
      })
      const collision = await run(configPath, collisionFake, [
        "redis",
        "keys",
        "rename",
        ref,
        "old",
        "taken",
      ])
      const error = expectFailure(collision, "query", 6)
      expect(error.message).toContain("could not rename")
    })
  })

  describe("redis keys delete", () => {
    test("deletes multiple keys with one deduped DEL", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(command => {
        if (command === "DEL") return 2
        throw new Error(`unexpected ${command}`)
      })
      const result = await run(configPath, fake, [
        "redis",
        "keys",
        "delete",
        ref,
        "alpha",
        "bravo",
        "alpha",
        "--yes",
      ])
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({ deleted: 3 })
      expect(commandsOf(fake)).toEqual([["DEL", ["alpha", "bravo"]]])
    })

    test("requires --yes before connecting", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(() => {
        throw new Error("should not call Redis")
      })
      const result = await run(configPath, fake, ["redis", "keys", "delete", ref, "alpha"])
      const error = expectFailure(result, "confirmation_required", 2)
      expect(error.message).toContain("--yes")
      expect(fake.commands).toHaveLength(0)
      expect(fake.connects).toHaveLength(0)
    })
  })

  describe("redis rows update", () => {
    test("edits a hash value and renames a hash field", async () => {
      const { configPath, ref } = await setup()
      const valueFake = makeFakeRedisDriver(
        describeHandler("hash", {
          length: 1,
          rest: command => {
            if (command === "HSET") return 1
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const valueResult = await run(configPath, valueFake, [
        "redis",
        "rows",
        "update",
        ref,
        "user:1",
        "--row",
        JSON.stringify({ field: "name", value: "alice" }),
        "--set",
        JSON.stringify({ value: "Alicia" }),
      ])
      expect(valueResult.exitCode).toBe(0)
      expect(dataOf(valueResult)).toEqual({
        key: "user:1",
        updates: [{ column: "value", value: "Alicia" }],
      })
      expect(valueFake.mutations()).toEqual([{ command: "HSET", args: ["user:1", "name", "Alicia"] }])

      const renameFake = makeFakeRedisDriver(
        describeHandler("hash", {
          length: 1,
          rest: command => {
            if (command === "HDEL" || command === "HSET") return 1
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const renameResult = await run(configPath, renameFake, [
        "redis",
        "rows",
        "update",
        ref,
        "user:1",
        "--row",
        JSON.stringify({ field: "name", value: "alice" }),
        "--set",
        JSON.stringify({ field: "display_name" }),
      ])
      expect(renameResult.exitCode).toBe(0)
      expect(dataOf(renameResult)).toEqual({
        key: "user:1",
        updates: [{ column: "field", value: "display_name" }],
      })
      expect(renameFake.mutations()).toEqual([
        { command: "HDEL", args: ["user:1", "name"] },
        { command: "HSET", args: ["user:1", "display_name", "alice"] },
      ])
    })

    test("updates list values, set members, and zset score/member", async () => {
      const { configPath, ref } = await setup()

      const listFake = makeFakeRedisDriver(
        describeHandler("list", {
          length: 2,
          rest: command => {
            if (command === "LSET") return "OK"
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const listResult = await run(configPath, listFake, [
        "redis",
        "rows",
        "update",
        ref,
        "jobs",
        "--row",
        JSON.stringify({ index: "1", value: "two" }),
        "--set",
        JSON.stringify({ value: "TWO" }),
      ])
      expect(listResult.exitCode).toBe(0)
      expect(dataOf(listResult)).toEqual({
        key: "jobs",
        updates: [{ column: "value", value: "TWO" }],
      })
      expect(listFake.mutations()).toEqual([{ command: "LSET", args: ["jobs", 1, "TWO"] }])

      const setFake = makeFakeRedisDriver(
        describeHandler("set", {
          length: 1,
          rest: command => {
            if (command === "SREM" || command === "SADD") return 1
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const setResult = await run(configPath, setFake, [
        "redis",
        "rows",
        "update",
        ref,
        "tags",
        "--row",
        JSON.stringify({ member: "red" }),
        "--set",
        JSON.stringify({ member: "crimson" }),
      ])
      expect(setResult.exitCode).toBe(0)
      expect(dataOf(setResult)).toEqual({
        key: "tags",
        updates: [{ column: "member", value: "crimson" }],
      })
      expect(setFake.mutations()).toEqual([
        { command: "SREM", args: ["tags", "red"] },
        { command: "SADD", args: ["tags", "crimson"] },
      ])

      const zsetFake = makeFakeRedisDriver(
        describeHandler("zset", {
          length: 2,
          rest: command => {
            if (command === "ZADD" || command === "ZREM") return 1
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const zsetResult = await run(configPath, zsetFake, [
        "redis",
        "rows",
        "update",
        ref,
        "board",
        "--row",
        JSON.stringify({ rank: 1, score: "10", member: "alice" }),
        "--set",
        JSON.stringify({ score: "25", member: "bob" }),
      ])
      expect(zsetResult.exitCode).toBe(0)
      expect(dataOf(zsetResult)).toEqual({
        key: "board",
        updates: [
          { column: "score", value: "25" },
          { column: "member", value: "bob" },
        ],
      })
      expect(zsetFake.mutations()).toEqual([
        { command: "ZADD", args: ["board", "25", "bob"] },
        { command: "ZREM", args: ["board", "alice"] },
      ])
    })

    test("validates rows and sets before mutating", async () => {
      const { configPath, ref } = await setup()
      const runCase = async (
        type: string,
        row: unknown,
        set: unknown
      ) => {
        const fake = makeFakeRedisDriver(describeHandler(type, { length: 2 }))
        const result = await run(configPath, fake, [
          "redis",
          "rows",
          "update",
          ref,
          "k",
          "--row",
          typeof row === "string" ? row : JSON.stringify(row),
          "--set",
          typeof set === "string" ? set : JSON.stringify(set),
        ])
        return { result, fake }
      }

      const badListIndex = await runCase("list", { index: 1, value: "one" }, { index: 2 })
      expectFailure(badListIndex.result, "usage", 2)
      expect(badListIndex.fake.mutations()).toHaveLength(0)

      const badZsetRank = await runCase("zset", { rank: 1, score: "10", member: "a" }, { rank: 2 })
      expectFailure(badZsetRank.result, "usage", 2)
      expect(badZsetRank.fake.mutations()).toHaveLength(0)

      const badScore = await runCase("zset", { rank: 1, score: "10", member: "a" }, { score: "high" })
      const scoreError = expectFailure(badScore.result, "usage", 2)
      expect(scoreError.message).toContain("score")
      expect(badScore.fake.mutations()).toHaveLength(0)

      const badRowScore = await runCase("zset", { rank: 1, score: "high", member: "a" }, { score: "2" })
      expectFailure(badRowScore.result, "usage", 2)
      expect(badRowScore.fake.mutations()).toHaveLength(0)

      const unknownColumn = await runCase("hash", { field: "name", value: "alice" }, { wat: "x" })
      const unknownError = expectFailure(unknownColumn.result, "usage", 2)
      expect(unknownError.message).toContain("wat")
      expect(unknownColumn.fake.mutations()).toHaveLength(0)

      const unknownRowColumn = await runCase(
        "hash",
        { field: "name", value: "alice", extra: "x" },
        { value: "bob" }
      )
      expectFailure(unknownRowColumn.result, "usage", 2)
      expect(unknownRowColumn.fake.mutations()).toHaveLength(0)

      const missingRowColumn = await runCase("hash", { field: "name" }, { value: "bob" })
      expectFailure(missingRowColumn.result, "usage", 2)
      expect(missingRowColumn.fake.mutations()).toHaveLength(0)

      const badJson = await runCase("hash", "{", { value: "bob" })
      expectFailure(badJson.result, "usage", 2)
      expect(badJson.fake.connects).toHaveLength(0)
    })

    test("unsupported types and empty change sets fail without mutating", async () => {
      const { configPath, ref } = await setup()
      const stringFake = makeFakeRedisDriver(describeHandler("string", { length: 5 }))
      const unsupported = await run(configPath, stringFake, [
        "redis",
        "rows",
        "update",
        ref,
        "greeting",
        "--row",
        JSON.stringify({ field: "f", value: "v" }),
        "--set",
        JSON.stringify({ value: "x" }),
      ])
      const unsupportedError = expectFailure(unsupported, "unsupported", 2)
      expect(unsupportedError.message).toContain("string")
      expect(stringFake.mutations()).toHaveLength(0)

      const emptyFake = makeFakeRedisDriver(describeHandler("hash", { length: 1 }))
      const empty = await run(configPath, emptyFake, [
        "redis",
        "rows",
        "update",
        ref,
        "user:1",
        "--row",
        JSON.stringify({ field: "name", value: "alice" }),
        "--set",
        "{}",
      ])
      expectFailure(empty, "no_changes", 2)
      expect(emptyFake.connects).toHaveLength(0)
    })

    test("requires --row and --set flags", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(() => {
        throw new Error("should not call Redis")
      })
      const result = await run(configPath, fake, ["redis", "rows", "update", ref, "user:1"])
      expectFailure(result, "usage", 2)
      expect(fake.connects).toHaveLength(0)
    })
  })

  describe("redis rows delete", () => {
    test("deletes hash fields, set members, and zset members", async () => {
      const { configPath, ref } = await setup()

      const hashFake = makeFakeRedisDriver(
        describeHandler("hash", {
          length: 2,
          rest: command => {
            if (command === "HDEL") return 2
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const hashResult = await run(configPath, hashFake, [
        "redis",
        "rows",
        "delete",
        ref,
        "user:1",
        "--rows",
        JSON.stringify([{ field: "name" }, { field: "age" }]),
        "--yes",
      ])
      expect(hashResult.exitCode).toBe(0)
      expect(dataOf(hashResult)).toEqual({ key: "user:1", deleted: 2 })
      expect(hashFake.mutations()).toEqual([{ command: "HDEL", args: ["user:1", "name", "age"] }])

      const setFake = makeFakeRedisDriver(
        describeHandler("set", {
          length: 2,
          rest: command => {
            if (command === "SREM") return 2
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const setResult = await run(configPath, setFake, [
        "redis",
        "rows",
        "delete",
        ref,
        "tags",
        "--rows",
        JSON.stringify([{ member: "red" }, { member: "blue" }]),
        "--yes",
      ])
      expect(setResult.exitCode).toBe(0)
      expect(dataOf(setResult)).toEqual({ key: "tags", deleted: 2 })
      expect(setFake.mutations()).toEqual([{ command: "SREM", args: ["tags", "red", "blue"] }])

      const zsetFake = makeFakeRedisDriver(
        describeHandler("zset", {
          length: 2,
          rest: command => {
            if (command === "ZREM") return 2
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const zsetResult = await run(configPath, zsetFake, [
        "redis",
        "rows",
        "delete",
        ref,
        "board",
        "--rows",
        JSON.stringify([{ member: "alice" }, { member: "bob" }]),
        "--yes",
      ])
      expect(zsetResult.exitCode).toBe(0)
      expect(dataOf(zsetResult)).toEqual({ key: "board", deleted: 2 })
      expect(zsetFake.mutations()).toEqual([{ command: "ZREM", args: ["board", "alice", "bob"] }])
    })

    test("deletes list rows with LREM from highest index downward", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(
        describeHandler("list", {
          length: 3,
          rest: command => {
            if (command === "LREM") return 1
            throw new Error(`unexpected ${command}`)
          },
        })
      )
      const result = await run(configPath, fake, [
        "redis",
        "rows",
        "delete",
        ref,
        "jobs",
        "--rows",
        JSON.stringify([
          { index: 0, value: "one" },
          { index: 2, value: "three" },
        ]),
        "--yes",
      ])
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({ key: "jobs", deleted: 2 })
      expect(fake.mutations()).toEqual([
        { command: "LREM", args: ["jobs", "0", "three"] },
        { command: "LREM", args: ["jobs", "0", "one"] },
      ])
    })

    test("requires --yes before connecting", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(() => {
        throw new Error("should not call Redis")
      })
      const result = await run(configPath, fake, [
        "redis",
        "rows",
        "delete",
        ref,
        "user:1",
        "--rows",
        JSON.stringify([{ field: "name" }]),
      ])
      const error = expectFailure(result, "confirmation_required", 2)
      expect(error.message).toContain("--yes")
      expect(fake.connects).toHaveLength(0)
      expect(fake.commands).toHaveLength(0)
    })

    test("validates JSON, shape, identity columns, and type", async () => {
      const { configPath, ref } = await setup()

      const badJsonFake = makeFakeRedisDriver(describeHandler("hash"))
      const badJson = await run(configPath, badJsonFake, [
        "redis",
        "rows",
        "delete",
        ref,
        "user:1",
        "--rows",
        "not json",
        "--yes",
      ])
      expectFailure(badJson, "usage", 2)
      expect(badJsonFake.connects).toHaveLength(0)

      const missingIdFake = makeFakeRedisDriver(describeHandler("hash"))
      const missingId = await run(configPath, missingIdFake, [
        "redis",
        "rows",
        "delete",
        ref,
        "user:1",
        "--rows",
        JSON.stringify([{ value: "alice" }]),
        "--yes",
      ])
      expectFailure(missingId, "usage", 2)
      expect(missingIdFake.mutations()).toHaveLength(0)

      const listMissingIndex = await (async () => {
        const fake = makeFakeRedisDriver(describeHandler("list"))
        const result = await run(configPath, fake, [
          "redis",
          "rows",
          "delete",
          ref,
          "jobs",
          "--rows",
          JSON.stringify([{ value: "one" }]),
          "--yes",
        ])
        return { fake, result }
      })()
      expectFailure(listMissingIndex.result, "usage", 2)
      expect(listMissingIndex.fake.mutations()).toHaveLength(0)

      const unknownColumnFake = makeFakeRedisDriver(describeHandler("hash"))
      const unknownColumn = await run(configPath, unknownColumnFake, [
        "redis",
        "rows",
        "delete",
        ref,
        "user:1",
        "--rows",
        JSON.stringify([{ field: "name", wat: "x" }]),
        "--yes",
      ])
      expectFailure(unknownColumn, "usage", 2)
      expect(unknownColumnFake.mutations()).toHaveLength(0)

      const stringFake = makeFakeRedisDriver(describeHandler("string"))
      const unsupported = await run(configPath, stringFake, [
        "redis",
        "rows",
        "delete",
        ref,
        "greeting",
        "--rows",
        JSON.stringify([{ field: "name" }]),
        "--yes",
      ])
      expectFailure(unsupported, "unsupported", 2)
      expect(stringFake.mutations()).toHaveLength(0)
    })
  })

  describe("read-only guards", () => {
    const mutations = (ref: string) => [
      ["redis", "keys", "set", ref, "k", "--value", "v"],
      ["redis", "keys", "create", ref, "--draft", JSON.stringify({ key: "k", type: "string", value: "v" })],
      ["redis", "keys", "ttl", ref, "k", "60"],
      ["redis", "keys", "rename", ref, "a", "b"],
      ["redis", "keys", "delete", ref, "a", "--yes"],
      [
        "redis",
        "rows",
        "update",
        ref,
        "k",
        "--row",
        JSON.stringify({ field: "f", value: "v" }),
        "--set",
        JSON.stringify({ value: "x" }),
      ],
      [
        "redis",
        "rows",
        "delete",
        ref,
        "k",
        "--rows",
        JSON.stringify([{ field: "f" }]),
        "--yes",
      ],
      ["redis", "command", ref, "SET", "k", "v"],
    ]

    test("session --readonly blocks every mutating command before any Redis call", async () => {
      const { configPath, ref } = await setup()
      for (const argv of mutations(ref)) {
        const fake = makeFakeRedisDriver(() => {
          throw new Error("should not call Redis")
        })
        const result = await run(configPath, fake, ["--readonly", ...argv])
        const error = expectFailure(result, "read_only", 4)
        expect(error.message).toContain("read-only session")
        expect(fake.commands).toHaveLength(0)
        expect(fake.connects).toHaveLength(0)
      }
    })

    test("connection-level readOnly blocks every mutating command before any Redis call", async () => {
      const { configPath, ref } = await setup({ readOnly: true })
      for (const argv of mutations(ref)) {
        const fake = makeFakeRedisDriver(() => {
          throw new Error("should not call Redis")
        })
        const result = await run(configPath, fake, argv)
        const error = expectFailure(result, "read_only", 4)
        expect(error.message).toContain("read-only connection")
        expect(fake.commands).toHaveLength(0)
        expect(fake.connects).toHaveLength(0)
      }
    })
  })

  describe("redis command", () => {
    test("quoteRedisToken quotes spaces, quotes, backslashes, and empty tokens", async () => {
      const { quoteRedisToken } = await import("@/cli/ops/redis")
      expect(quoteRedisToken("GET")).toBe("GET")
      expect(quoteRedisToken("hello world")).toBe('"hello world"')
      expect(quoteRedisToken('say "hi"')).toBe('"say \\"hi\\""')
      expect(quoteRedisToken("a\\b")).toBe('"a\\\\b"')
      expect(quoteRedisToken("it's")).toBe(`"it's"`)
      expect(quoteRedisToken("")).toBe('""')

      const tokens = ["SET", "greeting", 'hello "world" \\ ok', "it's", ""]
      const line = tokens.map(quoteRedisToken).join(" ")
      const parsed = parseRedisCommand(line)
      expect(Result.isSuccess(parsed)).toBe(true)
      if (Result.isSuccess(parsed)) {
        expect(parsed.success.name).toBe("SET")
        expect(parsed.success.args).toEqual(tokens.slice(1))
      }
    })

    test("dispatches quoted tokens and returns parsed display plus reply", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver((command, args) => {
        if (command === "SET") {
          expect(args).toEqual(["greeting", "hello world"])
          return "OK"
        }
        throw new Error(`unexpected ${command}`)
      })
      const result = await run(configPath, fake, [
        "redis",
        "command",
        ref,
        "SET",
        "greeting",
        "hello world",
      ])
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({ command: "SET greeting hello world", reply: "OK" })
      expect(commandsOf(fake)).toEqual([["SET", ["greeting", "hello world"]]])
    })

    test("passes bigint and other replies through jsonSafe", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(command => {
        if (command === "GET") return 123n
        throw new Error(`unexpected ${command}`)
      })
      const result = await run(configPath, fake, ["redis", "command", ref, "get", "big"])
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({ command: "get big", reply: "123" })
    })

    test("missing command tokens is a usage error", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(() => {
        throw new Error("should not call Redis")
      })
      const result = await run(configPath, fake, ["redis", "command", ref])
      expectFailure(result, "usage", 2)
      expect(fake.connects).toHaveLength(0)
    })

    test("read-only session allows GET/SCAN/INFO/JSON.GET and blocks mutations", async () => {
      const { configPath, ref } = await setup()
      const replies: Record<string, unknown> = {
        GET: "hello",
        SCAN: ["0", []],
        INFO: "redis_version:7.0.0",
        "JSON.GET": '{"a":1}',
      }
      const allowed = async (tokens: ReadonlyArray<string>) => {
        const fake = makeFakeRedisDriver(command => {
          if (command in replies) return replies[command]
          throw new Error(`unexpected ${command}`)
        })
        const result = await run(configPath, fake, ["--readonly", "redis", "command", ref, ...tokens])
        expect(result.exitCode).toBe(0)
        expect(fake.commands).toHaveLength(1)
        expect(fake.disconnects).toHaveLength(1)
      }
      await allowed(["GET", "greeting"])
      await allowed(["get", "greeting"])
      await allowed(["SCAN", "0"])
      await allowed(["INFO"])
      await allowed(["JSON.GET", "doc"])

      for (const tokens of [
        ["DEL", "k"],
        ["SET", "k", "v"],
        ["HSET", "h", "f", "v"],
        ["FLUSHDB"],
        ["json.set", "doc", "$", "{}"],
      ]) {
        const fake = makeFakeRedisDriver(() => {
          throw new Error("should not call Redis")
        })
        const result = await run(configPath, fake, ["--readonly", "redis", "command", ref, ...tokens])
        const error = expectFailure(result, "read_only", 4)
        expect(error.message).toContain("read-only session")
        expect(fake.commands).toHaveLength(0)
        expect(fake.connects).toHaveLength(0)
      }
    })

    test("connection-level readOnly applies the same allowlist", async () => {
      const { configPath, ref } = await setup({ readOnly: true })
      const okFake = makeFakeRedisDriver(command => {
        if (command === "GET") return "hello"
        throw new Error(`unexpected ${command}`)
      })
      const ok = await run(configPath, okFake, ["redis", "command", ref, "GET", "greeting"])
      expect(ok.exitCode).toBe(0)
      expect(dataOf(ok)).toEqual({ command: "GET greeting", reply: "hello" })

      const blockedFake = makeFakeRedisDriver(() => {
        throw new Error("should not call Redis")
      })
      const blocked = await run(configPath, blockedFake, ["redis", "command", ref, "SET", "k", "v"])
      const error = expectFailure(blocked, "read_only", 4)
      expect(error.message).toContain("read-only connection")
      expect(blockedFake.commands).toHaveLength(0)
      expect(blockedFake.connects).toHaveLength(0)
    })

    test("non-read-only sessions allow mutating commands", async () => {
      const { configPath, ref } = await setup()
      const fake = makeFakeRedisDriver(command => {
        if (command === "SET") return "OK"
        throw new Error(`unexpected ${command}`)
      })
      const result = await run(configPath, fake, ["redis", "command", ref, "SET", "k", "v"])
      expect(result.exitCode).toBe(0)
      expect(dataOf(result)).toEqual({ command: "SET k v", reply: "OK" })
      expect(commandsOf(fake)).toEqual([["SET", ["k", "v"]]])
    })
  })
})
