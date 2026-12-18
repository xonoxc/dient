import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { runCliForTest, parseEnvelope } from "../support/cli-fixture"
import { freshConfigFile } from "../support/services-fixture"
import { APP_VERSION } from "@/version"

const config = () => freshConfigFile()

describe("runner", () => {
  test("version emits the exact envelope and exits 0", async () => {
    const result = await runCliForTest(["version"], { configPath: config() })
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { version: APP_VERSION } })
  })

  test("group help prints help text and exits 0 with no envelope", async () => {
    const result = await runCliForTest(["projects", "--help"], { configPath: config() })
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("projects")
    expect(result.stdout).not.toContain('"ok"')
  })

  test("invalid flag is a usage envelope on stdout in JSON mode", async () => {
    const result = await runCliForTest(["version", "--bogus"], { configPath: config() })
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toBe("")
    const envelope = parseEnvelope(result.stdout)
    expect(envelope.ok).toBe(false)
    expect(envelope.error?.code).toBe("usage")
    expect(typeof envelope.error?.message).toBe("string")
  })

  test("invalid flag with --human prints only to stderr", async () => {
    const result = await runCliForTest(["version", "--bogus", "--human"], { configPath: config() })
    expect(result.exitCode).toBe(2)
    expect(result.stdout).toBe("")
    expect(result.stderr).toContain("dient:")
    expect(result.stderr).toContain("bogus")
  })

  test("a group with no subcommand prints help and exits 0", async () => {
    const result = await runCliForTest(["projects"], { configPath: config() })
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("projects")
    expect(result.stdout).not.toContain('"ok"')
  })

  test("--readonly is accepted before the group", async () => {
    const result = await runCliForTest(["--readonly", "version"], { configPath: config() })
    expect(result.exitCode).toBe(0)
    expect(parseEnvelope(result.stdout)).toEqual({ ok: true, data: { version: APP_VERSION } })
  })

  test("legacy --help still prints the terminal help through runCli", async () => {
    const result = await runCliForTest(["--help"], { configPath: config() })
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("Usage: dient [options]")
  })

  test("runCli never calls process.exit (returns the code)", async () => {
    const result = await runCliForTest(["version", "--bogus"], { configPath: config() })
    expect(typeof result.exitCode).toBe("number")
  })
})