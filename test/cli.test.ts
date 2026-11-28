/**
 * CLI flag parsing: terminal flags, value flags (`--flag=value` and
 * `--flag value`), and the error messages an unknown option produces.
 */
import { describe, expect, test } from "bun:test"
import { configFilePath, DEFAULT_CONFIG, helpText, parseCli } from "@/cli"
import { join } from "node:path"

const options = (argv: string[]) => {
  const result = parseCli(argv)
  if (!result.ok) throw new Error(result.error)
  return result.options
}

describe("parseCli", () => {
  test("no arguments is the default session", () => {
    expect(parseCli([])).toEqual({ ok: true, options: DEFAULT_CONFIG })
  })

  test("version and help are terminal flags", () => {
    expect(options(["--version"])).toEqual({ ...DEFAULT_CONFIG, version: true })
    expect(options(["-v"])).toEqual({ ...DEFAULT_CONFIG, version: true })
    expect(options(["--help"])).toEqual({ ...DEFAULT_CONFIG, help: true })
    expect(options(["-h"])).toEqual({ ...DEFAULT_CONFIG, help: true })
  })

  test("--readonly sets the session guard", () => {
    expect(options(["--readonly"])).toEqual({ ...DEFAULT_CONFIG, readOnly: true })
    expect(options(["--read-only"])).toEqual({ ...DEFAULT_CONFIG, readOnly: true })
  })

  test("--config accepts a directory and resolves config.db inside it", () => {
    expect(options(["--config", "/tmp/dient-config"]).configPath).toBe(join("/tmp/dient-config", "config.db"))
    expect(options(["--config=/tmp/dient-config"]).configPath).toBe(join("/tmp/dient-config", "config.db"))
    expect(options(["-c", "/tmp/dient-config"]).configPath).toBe(join("/tmp/dient-config", "config.db"))
  })

  test("a --config value ending in .db is used as the file", () => {
    expect(configFilePath("/tmp/x.db")).toBe("/tmp/x.db")
    expect(options(["--config", "/tmp/x.db"]).configPath).toBe("/tmp/x.db")
  })

  test("--connect keeps the URI verbatim", () => {
    expect(options(["--connect", "postgres://localhost/app"]).connect).toBe("postgres://localhost/app")
    expect(options(["--connect=redis://localhost:6379"]).connect).toBe("redis://localhost:6379")
  })

  test("flags can be combined", () => {
    expect(options(["--readonly", "--config", "/tmp/c", "--connect", "sqlite:///x"])).toEqual({
      version: false,
      help: false,
      readOnly: true,
      configPath: join("/tmp/c", "config.db"),
      connect: "sqlite:///x",
    })
  })

  test("unknown options fail with the option name", () => {
    expect(parseCli(["--nope"])).toEqual({ ok: false, error: "unknown option: --nope" })
    expect(parseCli(["serve"])).toEqual({ ok: false, error: "unknown option: serve" })
  })

  test("value flags without a value fail", () => {
    expect(parseCli(["--config"])).toEqual({ ok: false, error: "--config needs a value" })
    expect(parseCli(["--config="])).toEqual({ ok: false, error: "--config needs a value" })
    expect(parseCli(["--connect", "--readonly"])).toEqual({ ok: false, error: "--connect needs a value" })
  })
})

describe("helpText", () => {
  test("lists every flag and the running version", () => {
    const text = helpText("1.2.3")
    expect(text).toContain("dient 1.2.3")
    for (const flag of ["--help", "--version", "--config", "--readonly", "--connect"]) {
      expect(text).toContain(flag)
    }
  })
})
