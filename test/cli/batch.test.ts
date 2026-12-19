import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { APP_VERSION } from "@/version"
import { parseEnvelope, runCliForTest } from "../support/cli-fixture"
import { freshConfigFile, freshSqliteDataFile, resolveTestServices, seedProject } from "../support/services-fixture"

const line = (argv: ReadonlyArray<string>): string => JSON.stringify({ argv })

const ndjson = (lines: ReadonlyArray<string>): string => lines.join("\n") + "\n"

const jsonLines = (stdout: string): Array<any> => {
  expect(stdout.endsWith("\n")).toBe(true)
  return stdout
    .trimEnd()
    .split("\n")
    .map(text => JSON.parse(text))
}

const seedSqliteConnection = async (configPath: string): Promise<string> => {
  const { store } = await resolveTestServices(configPath)
  const seeded = await seedProject(store, {
    name: "demo",
    database: "main",
    engine: "sqlite",
    filename: freshSqliteDataFile(),
  })
  return seeded.connection.id
}

describe("batch", () => {
  test("runs mixed success and failure with per-line envelopes and first-failure exit code", async () => {
    const result = await runCliForTest(["batch"], {
      configPath: freshConfigFile(),
      stdin: ndjson([
        line(["version"]),
        line(["projects", "show", "missing"]),
        line(["projects", "list"]),
        line(["projects", "list", "--bogus"]),
      ]),
    })

    expect(result.exitCode).toBe(3)
    expect(result.stderr).toBe("")
    const envelopes = jsonLines(result.stdout)
    expect(envelopes).toHaveLength(4)
    expect(envelopes[0]).toEqual({ ok: true, data: { version: APP_VERSION } })
    expect(envelopes[1].ok).toBe(false)
    expect(envelopes[1].error.code).toBe("not_found")
    expect(envelopes[2]).toEqual({ ok: true, data: { projects: [] } })
    expect(envelopes[3].ok).toBe(false)
    expect(envelopes[3].error.code).toBe("usage")
  })

  test("stops after the first failure with --stop-on-error", async () => {
    const result = await runCliForTest(["batch", "--stop-on-error"], {
      configPath: freshConfigFile(),
      stdin: ndjson([
        line(["version"]),
        line(["projects", "show", "missing"]),
        line(["version"]),
      ]),
    })

    expect(result.exitCode).toBe(3)
    const envelopes = jsonLines(result.stdout)
    expect(envelopes).toHaveLength(2)
    expect(envelopes[0]).toEqual({ ok: true, data: { version: APP_VERSION } })
    expect(envelopes[1].ok).toBe(false)
    expect(envelopes[1].error.code).toBe("not_found")
  })

  test("shares config store state between lines (create project then list)", async () => {
    const result = await runCliForTest(["batch"], {
      configPath: freshConfigFile(),
      stdin: ndjson([
        line(["projects", "create", "--name", "demo"]),
        line(["projects", "list"]),
      ]),
    })

    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("")
    const envelopes = jsonLines(result.stdout)
    expect(envelopes).toHaveLength(2)
    expect(envelopes[0].ok).toBe(true)
    expect(envelopes[0].data.project.name).toBe("demo")
    expect(envelopes[1].ok).toBe(true)
    expect(envelopes[1].data.projects).toEqual([expect.objectContaining({ name: "demo" })])
  })

  test("reports invalid JSON as a per-line usage error and continues", async () => {
    const result = await runCliForTest(["batch"], {
      configPath: freshConfigFile(),
      stdin: ["{not json", line(["version"])].join("\n") + "\n",
    })

    expect(result.exitCode).toBe(2)
    const envelopes = jsonLines(result.stdout)
    expect(envelopes).toHaveLength(2)
    expect(envelopes[0].ok).toBe(false)
    expect(envelopes[0].error.code).toBe("usage")
    expect(envelopes[0].error.message).toContain("invalid JSON")
    expect(envelopes[1]).toEqual({ ok: true, data: { version: APP_VERSION } })
  })

  test("reports wrong shape lines as usage errors and continues", async () => {
    const result = await runCliForTest(["batch"], {
      configPath: freshConfigFile(),
      stdin: ndjson([
        JSON.stringify({ argv: "version" }),
        JSON.stringify({ argv: [1] }),
        JSON.stringify(["version"]),
        line(["version"]),
      ]),
    })

    expect(result.exitCode).toBe(2)
    const envelopes = jsonLines(result.stdout)
    expect(envelopes).toHaveLength(4)
    for (const index of [0, 1, 2]) {
      expect(envelopes[index].ok).toBe(false)
      expect(envelopes[index].error.code).toBe("usage")
    }
    expect(envelopes[3]).toEqual({ ok: true, data: { version: APP_VERSION } })
  })

  test("treats non-command, nested batch, and invalid inner usage as per-line usage errors", async () => {
    const result = await runCliForTest(["batch"], {
      configPath: freshConfigFile(),
      stdin: ndjson([
        line(["bogus"]),
        line(["batch"]),
        line(["projects", "list", "--bogus"]),
      ]),
    })

    expect(result.exitCode).toBe(2)
    const envelopes = jsonLines(result.stdout)
    expect(envelopes).toHaveLength(3)
    for (const envelope of envelopes) {
      expect(envelope.ok).toBe(false)
      expect(envelope.error.code).toBe("usage")
    }
    expect(envelopes[1].error.message).toContain("nested batch")
    expect(envelopes[2].error.message).toContain("bogus")
  })

  test("inherits outer --readonly and blocks mutating lines", async () => {
    const result = await runCliForTest(["--readonly", "batch"], {
      configPath: freshConfigFile(),
      stdin: ndjson([
        line(["projects", "create", "--name", "blocked"]),
        line(["projects", "list"]),
      ]),
    })

    expect(result.exitCode).toBe(4)
    const envelopes = jsonLines(result.stdout)
    expect(envelopes).toHaveLength(2)
    expect(envelopes[0].ok).toBe(false)
    expect(envelopes[0].error.code).toBe("read_only")
    expect(envelopes[1]).toEqual({ ok: true, data: { projects: [] } })
  })

  test("rejects raw export output but allows export --out <file>", async () => {
    const configPath = freshConfigFile()
    const connectionId = await seedSqliteConnection(configPath)
    const outFile = join(mkdtempSync(join(tmpdir(), "dient-batch-out-")), "users.csv")

    const result = await runCliForTest(["batch"], {
      configPath,
      stdin: ndjson([
        line(["export", connectionId, "users", "--format", "csv"]),
        line(["export", connectionId, "users", "--format", "csv", "--out", "-"]),
        line(["export", connectionId, "users", "--format", "csv", "--out", outFile]),
      ]),
    })

    expect(result.exitCode).toBe(2)
    const envelopes = jsonLines(result.stdout)
    expect(envelopes).toHaveLength(3)
    for (const index of [0, 1]) {
      expect(envelopes[index].ok).toBe(false)
      expect(envelopes[index].error.code).toBe("usage")
      expect(envelopes[index].error.message).toBe(
        "raw output is not supported inside batch; use --out <file>"
      )
    }
    expect(envelopes[2].ok).toBe(true)
    expect(envelopes[2].data.path).toBe(outFile)
    expect(envelopes[2].data.rows).toBe(3)
    expect(readFileSync(outFile, "utf8")).toContain("alice")
  })

  test("rejects --human and --help inside batch", async () => {
    const result = await runCliForTest(["batch"], {
      configPath: freshConfigFile(),
      stdin: ndjson([
        line(["version", "--human"]),
        line(["projects", "--help"]),
        line(["projects", "-h"]),
      ]),
    })

    expect(result.exitCode).toBe(2)
    expect(result.stdout).not.toContain("Usage:")
    const envelopes = jsonLines(result.stdout)
    expect(envelopes).toHaveLength(3)
    for (const envelope of envelopes) {
      expect(envelope.ok).toBe(false)
      expect(envelope.error.code).toBe("usage")
      expect(envelope.error.message).toBe(
        "raw output is not supported inside batch; use --out <file>"
      )
    }
  })

  test("prints compact JSON lines even with outer --pretty or --human, and when inner has --pretty", async () => {
    for (const argv of [["batch", "--pretty"], ["batch", "--human"]]) {
      const result = await runCliForTest(argv, {
        configPath: freshConfigFile(),
        stdin: ndjson([line(["version"]), line(["version", "--pretty"])]),
      })
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toBe(
        `${JSON.stringify({ ok: true, data: { version: APP_VERSION } })}\n`.repeat(2)
      )
    }
  })

  test("reads NDJSON from --file path, stdin with -, and omitted file", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "dient-batch-")), "commands.ndjson")
    writeFileSync(file, ndjson([line(["version"]), line(["projects", "list"])]), "utf8")

    const fromFile = await runCliForTest(["batch", "--file", file], { configPath: freshConfigFile() })
    expect(fromFile.exitCode).toBe(0)
    expect(jsonLines(fromFile.stdout)).toHaveLength(2)

    const fromDash = await runCliForTest(["batch", "--file", "-"], {
      configPath: freshConfigFile(),
      stdin: line(["version"]) + "\n",
    })
    expect(fromDash.exitCode).toBe(0)
    expect(jsonLines(fromDash.stdout)).toEqual([{ ok: true, data: { version: APP_VERSION } }])

    const fromStdin = await runCliForTest(["batch"], {
      configPath: freshConfigFile(),
      stdin: line(["version"]) + "\n",
    })
    expect(fromStdin.exitCode).toBe(0)
    expect(jsonLines(fromStdin.stdout)).toEqual([{ ok: true, data: { version: APP_VERSION } }])
  })

  test("empty input is a usage failure with exit 2", async () => {
    const empty = await runCliForTest(["batch"], {
      configPath: freshConfigFile(),
      stdin: "",
    })
    expect(empty.exitCode).toBe(2)
    expect(empty.stderr).toBe("")
    const emptyEnvelope = parseEnvelope(empty.stdout)
    expect(emptyEnvelope.ok).toBe(false)
    expect(emptyEnvelope.error?.code).toBe("usage")

    const blank = await runCliForTest(["batch", "--file", "-"], {
      configPath: freshConfigFile(),
      stdin: "  \n\n\t\n",
    })
    expect(blank.exitCode).toBe(2)
    const blankEnvelope = parseEnvelope(blank.stdout)
    expect(blankEnvelope.ok).toBe(false)
    expect(blankEnvelope.error?.code).toBe("usage")
  })
})
