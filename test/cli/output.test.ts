import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { emitFailure, emitSuccess } from "@/cli/output"
import { makeContext } from "@/cli/context"
import { CliFailure } from "@/cli/errors"
import { recordingReporter } from "../support/cli-fixture"

const ctxFor = (human = false, pretty = false) => {
  const reporter = recordingReporter()
  return {
    reporter,
    ctx: makeContext(
      { config: "/tmp/c/config.db", readonly: false, pretty, human },
      reporter
    ),
  }
}

describe("output envelopes", () => {
  test("success is one compact JSON line", async () => {
    const { ctx, reporter } = ctxFor()
    await Effect.runPromise(emitSuccess(ctx, { ok: true, nested: { a: 1 } }))
    expect(reporter.out).toBe('{"ok":true,"data":{"ok":true,"nested":{"a":1}}}\n')
    expect(reporter.err).toBe("")
  })

  test("pretty printing stays one valid document", async () => {
    const { ctx, reporter } = ctxFor(false, true)
    await Effect.runPromise(emitSuccess(ctx, { a: 1 }))
    const parsed = JSON.parse(reporter.out)
    expect(parsed).toEqual({ ok: true, data: { a: 1 } })
    expect(reporter.out).toContain("\n  ")
  })

  test("failure envelope includes code, message and hint", async () => {
    const { ctx, reporter } = ctxFor()
    await Effect.runPromise(
      emitFailure(ctx, new CliFailure({ code: "not_found", message: "nope", hint: "try list" }))
    )
    expect(reporter.out).toBe(
      '{"ok":false,"error":{"code":"not_found","message":"nope","hint":"try list"}}\n'
    )
    expect(reporter.err).toBe("")
  })

  test("human errors go to stderr and leave stdout empty", async () => {
    const { ctx, reporter } = ctxFor(true)
    await Effect.runPromise(emitFailure(ctx, new CliFailure({ code: "query", message: "bad sql" })))
    expect(reporter.out).toBe("")
    expect(reporter.err).toBe("dient: bad sql\n")
  })

  test("human hint is printed on a second line", async () => {
    const { ctx, reporter } = ctxFor(true)
    await Effect.runPromise(emitFailure(ctx, new CliFailure({ code: "usage", message: "bad", hint: "fix it" })))
    expect(reporter.err).toBe("dient: bad\ndient: hint: fix it\n")
  })

  test("human lists render an aligned table", async () => {
    const { ctx, reporter } = ctxFor(true)
    await Effect.runPromise(emitSuccess(ctx, [{ id: 1, name: "alice" }, { id: 2, name: "bob" }]))
    const lines = reporter.out.split("\n")
    expect(lines[0]).toBe("| id | name  |")
    expect(lines[1]).toBe("| -- | ----- |")
    expect(lines[2]).toBe("| 1  | alice |")
    expect(lines[3]).toBe("| 2  | bob   |")
  })

  test("human strings are raw and objects are pretty JSON", async () => {
    const { ctx, reporter } = ctxFor(true)
    await Effect.runPromise(emitSuccess(ctx, "hello"))
    expect(reporter.out).toBe("hello\n")
    const second = ctxFor(true)
    await Effect.runPromise(emitSuccess(second.ctx, { version: "1.2.3" }))
    expect(JSON.parse(second.reporter.out)).toEqual({ version: "1.2.3" })
    expect(second.reporter.out).toContain("\n")
  })
})