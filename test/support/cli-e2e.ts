/**
 * Spawn helpers for CLI end-to-end tests.
 *
 * Every test runs the source entrypoint (`bun src/index.tsx`) so it exercises
 * the real routing, Effect layer, and process exit code without rebuilding the
 * compiled binary. Each spawn gets ignored or finite stdin so a command can
 * never block waiting on the test runner's terminal, and a hard timeout so a
 * stuck process fails loudly instead of hanging the suite.
 */
import { Database } from "bun:sqlite"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const repoRoot = join(import.meta.dir, "..", "..")

export interface SpawnCliOptions {
  readonly input?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly cwd?: string
  readonly timeoutMs?: number
}

export interface SpawnCliResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

/** A throwaway directory under the OS temp dir. */
export const freshTempDir = (prefix = "dient-e2e-"): string => mkdtempSync(join(tmpdir(), prefix))

/** Spawn `bun src/index.tsx <args>` and capture stdout/stderr/exit code separately. */
export const spawnCli = async (
  args: ReadonlyArray<string>,
  options: SpawnCliOptions = {}
): Promise<SpawnCliResult> => {
  const timeoutMs = options.timeoutMs ?? 30_000
  const mergedEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries({ ...process.env, ...(options.env ?? {}) })) {
    if (value !== undefined) mergedEnv[key] = value
  }

  const child = Bun.spawn({
    cmd: [process.execPath, join(repoRoot, "src/index.tsx"), ...args],
    cwd: options.cwd ?? repoRoot,
    env: mergedEnv,
    stdin: options.input === undefined ? "ignore" : new TextEncoder().encode(options.input),
    stdout: "pipe",
    stderr: "pipe",
  })

  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill()
  }, timeoutMs)

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    if (timedOut) throw new Error(`dient CLI timed out after ${timeoutMs}ms: ${args.join(" ")}`)
    return { exitCode, stdout, stderr }
  } finally {
    clearTimeout(timer)
  }
}

/** SQLite data file with a PK table, an empty table, and a no-PK table. */
export const makeSqliteFixture = (path: string): void => {
  const db = new Database(path)
  try {
    db.run("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT)")
    db.run("INSERT INTO users (id, name, email) VALUES (1, 'alice', 'alice@example.com'), (2, 'bob', NULL)")
    db.run("CREATE TABLE empty (id INTEGER PRIMARY KEY, name TEXT)")
    db.run("CREATE TABLE nopk (a TEXT, b TEXT)")
    db.run("INSERT INTO nopk (a, b) VALUES ('x', 'y')")
  } finally {
    db.close()
  }
}
