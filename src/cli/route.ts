/**
 * Pure argv classification.
 *
 * The TUI path stays exactly as it was: anything that is not a known group
 * (or that carries `--connect`, which is TUI-only) goes back to the legacy
 * parser. Commands get the original argv with the legacy `--read-only` alias
 * normalized to `--readonly` only in the global prefix, before the group.
 */
import { configFilePath } from "@/cli"

export type ArgvRoute =
  | { readonly mode: "tui"; readonly argv: ReadonlyArray<string> }
  | { readonly mode: "command"; readonly argv: ReadonlyArray<string>; readonly configPath?: string }
  | { readonly mode: "error"; readonly message: string }

export const ROOT_GROUPS: ReadonlyArray<string> = [
  "projects",
  "databases",
  "connections",
  "tables",
  "schema",
  "query",
  "rows",
  "export",
  "import",
  "redis",
  "rabbit",
  "settings",
  "history",
  "logs",
  "update",
  "version",
  "commands",
  "batch",
  "app",
]

const GROUP_SET = new Set(ROOT_GROUPS)

const VALUE_FLAGS = new Set(["--config", "-c", "--connect"])
const BOOLEAN_FLAGS = new Set(["--readonly", "--read-only", "--pretty", "--human", "-h", "--help", "-v", "--version"])

const isConfigValueFlag = (token: string): boolean => token === "--config" || token === "-c"

/** `--config x`, `-c x`, `--config=x`, `-c=x`; missing values yield undefined. */
export const extractConfigPath = (argv: ReadonlyArray<string>): string | undefined => {
  let found: string | undefined
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]!
    if (token === "--config" || token === "-c") {
      const value = argv[index + 1]
      if (value !== undefined && !value.startsWith("-")) found = value
      continue
    }
    if (token.startsWith("--config=") || token.startsWith("-c=")) {
      const value = token.slice(token.indexOf("=") + 1)
      if (value !== "") found = value
    }
  }
  return found === undefined ? undefined : configFilePath(found)
}

const normalizePrefix = (tokens: ReadonlyArray<string>, stop: number): ReadonlyArray<string> =>
  tokens.slice(0, stop).map(token => (token === "--read-only" ? "--readonly" : token))

/**
 * Find the first token that is not a known global flag/value. Returns its index
 * and the tokens before it (the global prefix).
 */
const scan = (argv: ReadonlyArray<string>): { readonly index: number; readonly prefix: ReadonlyArray<string> } => {
  let index = 0
  while (index < argv.length) {
    const token = argv[index]!
    if (isConfigValueFlag(token) || token === "--connect") {
      const value = argv[index + 1]
      if (value !== undefined && !value.startsWith("-")) index += 2
      else index += 1
      continue
    }
    if (token.startsWith("--config=") || token.startsWith("-c=") || BOOLEAN_FLAGS.has(token)) {
      index += 1
      continue
    }
    return { index, prefix: argv.slice(0, index) }
  }
  return { index: argv.length, prefix: argv }
}

export const routeArgv = (argv: ReadonlyArray<string>): ArgvRoute => {
  if (argv.length === 0) return { mode: "tui", argv }

  const { index, prefix } = scan(argv)
  if (index === argv.length) return { mode: "tui", argv }

  const candidate = argv[index]!
  if (!GROUP_SET.has(candidate)) return { mode: "tui", argv }

  if (argv.includes("--connect")) {
    return {
      mode: "error",
      message:
        "--connect is only supported for the TUI; use `dient connections add --uri` to store a connection",
    }
  }

  const normalized: Array<string> = [...normalizePrefix(argv, index), ...argv.slice(index)]
  const configPath = extractConfigPath(normalized)
  return configPath === undefined
    ? { mode: "command", argv: normalized }
    : { mode: "command", argv: normalized, configPath }
}