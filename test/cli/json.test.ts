import { describe, expect, test } from "bun:test"
import { jsonSafe } from "@/cli/json"

describe("jsonSafe", () => {
  test("passes through plain JSON unchanged", () => {
    const value = { a: 1, b: "two", c: true, d: null, e: [1, 2, { f: 3 }] }
    expect(jsonSafe(value)).toEqual(value)
  })

  test("bigint becomes a decimal string", () => {
    expect(jsonSafe(123n)).toBe("123")
    expect(jsonSafe({ n: 10n })).toEqual({ n: "10" })
  })

  test("Date becomes ISO", () => {
    expect(jsonSafe(new Date("2020-01-02T03:04:05.000Z"))).toBe("2020-01-02T03:04:05.000Z")
  })

  test("Uint8Array/Buffer become base64 with a type tag", () => {
    expect(jsonSafe(new Uint8Array([1, 2, 3]))).toEqual({ $type: "bytes", base64: "AQID" })
    expect(jsonSafe(Buffer.from("hi"))).toEqual({ $type: "bytes", base64: "aGk=" })
  })

  test("NaN/Infinity become strings", () => {
    expect(jsonSafe(NaN)).toBe("NaN")
    expect(jsonSafe(Infinity)).toBe("Infinity")
    expect(jsonSafe(-Infinity)).toBe("-Infinity")
  })

  test("undefined is omitted from objects and null in arrays", () => {
    expect(jsonSafe({ a: undefined, b: 1 })).toEqual({ b: 1 })
    expect(jsonSafe([1, undefined, 3])).toEqual([1, null, 3])
  })

  test("cycles are marked instead of throwing", () => {
    const cyclic: any = { a: 1 }
    cyclic.self = cyclic
    expect(jsonSafe(cyclic)).toEqual({ a: 1, self: "[Circular]" })
  })

  test("non-plain objects use toJSON then String", () => {
    class Box {
      toJSON() {
        return { boxed: true }
      }
    }
    expect(jsonSafe(new Box())).toEqual({ boxed: true })
    expect(jsonSafe(new (class Foo {})())).toBe("[object Object]")
  })

  test("never throws on odd values", () => {
    expect(() => jsonSafe({ fn: () => 1, sym: Symbol("x") })).not.toThrow()
    expect(jsonSafe({ fn: () => 1 })).toEqual({ fn: "() => 1" })
  })
})