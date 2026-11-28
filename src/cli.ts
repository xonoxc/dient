/**
 * Command-line surface.
 *
 * Parsing is a pure function so flags can be tested without launching the TUI.
 * `src/index.tsx` handles the two terminal flags (`--version`, `--help`)
 * before the renderer exists, and passes the rest into the app.
 */
import { join } from "node:path"

export interface CliOptions {
  readonly version: boolean
  readonly help: boolean
  /** Config directory, already resolved to the SQLite file path. */
  readonly configPath?: string
  readonly readOnly: boolean
  /** One-line connection string to open on launch. */
  readonly connect?: string
}

export type CliParseResult =
  | { readonly ok: true; readonly options: CliOptions }
  | { readonly ok: false; readonly error: string }

export const DEFAULT_CONFIG: CliOptions = {
  version: false,
  help: false,
  readOnly: false,
}

const VALUE_FLAGS: Readonly<Record<string, "config" | "connect">> = {
  "--config": "config",
  "-c": "config",
  "--connect": "connect",
}

/**
 * Turn a `--config` value into the DB file. A path ending in `.db` is taken as
 * the file itself; anything else is a directory containing `config.db`.
 */
export const configFilePath = (value: string): string =>
  value.endsWith(".db") ? value : join(value, "config.db")

export const parseCli = (argv: ReadonlyArray<string>): CliParseResult => {
  let version = false
  let help = false
  let readOnly = false
  let configPath: string | undefined
  let connect: string | undefined

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (arg === "--version" || arg === "-v") {
      version = true
      continue
    }
    if (arg === "--help" || arg === "-h") {
      help = true
      continue
    }
    if (arg === "--readonly" || arg === "--read-only") {
      readOnly = true
      continue
    }

    const equals = arg.indexOf("=")
    const flag = equals < 0 ? arg : arg.slice(0, equals)
    const kind = VALUE_FLAGS[flag]
    if (!kind) {
      return { ok: false, error: `unknown option: ${arg}` }
    }

    let value: string | undefined
    if (equals >= 0) {
      value = arg.slice(equals + 1)
      if (value === "") return { ok: false, error: `${flag} needs a value` }
    } else {
      value = argv[index + 1]
      if (value === undefined || value.startsWith("-")) return { ok: false, error: `${flag} needs a value` }
      index += 1
    }

    if (kind === "config") configPath = configFilePath(value)
    else connect = value
  }

  return { ok: true, options: { version, help, readOnly, configPath, connect } }
}

export const helpText = (version: string): string =>
  [
    `dient ${version} — a Vim-first TUI database client`,
    "",
    "Usage: dient [options]",
    "",
    "Options:",
    "  -h, --help             show this help and exit",
    "  -v, --version          print the version and exit",
    "  -c, --config <dir>     config directory (default ~/.dient) or a .db file",
    "      --readonly         open the session read-only (no writes or deletes)",
    "      --connect <uri>    open a connection string on launch",
    "",
    "Examples:",
    "  dient --config ./scratch",
    "  dient --readonly --connect postgres://localhost/app",
  ].join("\n") + "\n"
