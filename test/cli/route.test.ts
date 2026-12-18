import { describe, expect, test } from "bun:test"
import { routeArgv } from "@/cli/route"

describe("routeArgv", () => {
  test("no args or terminal flags is the TUI path", () => {
    expect(routeArgv([])).toEqual({ mode: "tui", argv: [] })
    expect(routeArgv(["--help"]).mode).toBe("tui")
    expect(routeArgv(["-h"]).mode).toBe("tui")
    expect(routeArgv(["--version"]).mode).toBe("tui")
    expect(routeArgv(["-v"]).mode).toBe("tui")
  })

  test("config-only argv stays TUI", () => {
    expect(routeArgv(["--config", "/tmp/c"]).mode).toBe("tui")
    expect(routeArgv(["-c", "/tmp/c"]).mode).toBe("tui")
    expect(routeArgv(["--readonly"]).mode).toBe("tui")
  })

  test("connect alone stays TUI", () => {
    const route = routeArgv(["--connect", "postgres://u:p@h/db"])
    expect(route.mode).toBe("tui")
  })

  test("known groups route to commands with argv unchanged", () => {
    const route = routeArgv(["projects", "list"])
    expect(route.mode).toBe("command")
    if (route.mode !== "command") return
    expect(route.argv).toEqual(["projects", "list"])
    expect(route.configPath).toBeUndefined()
  })

  test("config before the group resolves to config.db inside the directory", () => {
    const route = routeArgv(["--config", "/tmp/c", "projects", "list"])
    expect(route.mode).toBe("command")
    if (route.mode !== "command") return
    expect(route.configPath).toBe("/tmp/c/config.db")
  })

  test("config=value after the group also resolves", () => {
    const route = routeArgv(["projects", "list", "--config=/tmp/x.db"])
    expect(route.mode).toBe("command")
    if (route.mode !== "command") return
    expect(route.configPath).toBe("/tmp/x.db")
  })

  test("legacy --read-only is normalized only in the global prefix", () => {
    const route = routeArgv(["--read-only", "query", "x", "--sql", "select 1"])
    expect(route.mode).toBe("command")
    if (route.mode !== "command") return
    expect(route.argv).toEqual(["--readonly", "query", "x", "--sql", "select 1"])
  })

  test("unknown first token stays TUI so the legacy parser can error", () => {
    expect(routeArgv(["foo"]).mode).toBe("tui")
    expect(routeArgv(["--config", "/tmp/c", "foo"]).mode).toBe("tui")
  })

  test("--connect with a command group is a usage error without leaking the URI", () => {
    const route = routeArgv(["--connect", "postgres://u:supersecret@h/db", "projects", "list"])
    expect(route.mode).toBe("error")
    if (route.mode !== "error") return
    expect(route.message).toContain("connections add")
    expect(route.message).not.toContain("supersecret")
  })

  test("missing config value does not crash routing", () => {
    expect(routeArgv(["--config"]).mode).toBe("tui")
    expect(routeArgv(["projects", "--config"]).mode).toBe("command")
  })
})