/**
 * Shared wire protocol between the running TUI and the headless CLI.
 *
 * The TUI publishes a full snapshot (minus secrets) into `app_sessions` and
 * polls `app_commands`; the CLI reads the snapshot, lists action metadata, and
 * enqueues an action with JSON arguments. Keeping the action contract in one
 * module lets both sides agree without importing React or screen code.
 */

export type AppActionArgType = "string" | "number" | "boolean" | "json" | "string[]"

export interface AppActionArgSpec {
  readonly type: AppActionArgType
  readonly required?: boolean
  readonly description?: string
  readonly enum?: ReadonlyArray<string>
}

export interface AppActionArgs {
  readonly [key: string]: unknown
}

export interface AppActionSpec {
  readonly name: string
  readonly summary: string
  readonly mutating?: boolean
  readonly requiresConfirmation?: boolean
  readonly args?: Readonly<Record<string, AppActionArgSpec>>
  readonly run: (args: AppActionArgs) => unknown | Promise<unknown>
}

export interface AppActionMetadata {
  readonly name: string
  readonly controller: string
  readonly summary: string
  readonly mutating: boolean
  readonly requiresConfirmation: boolean
  readonly args: Readonly<Record<string, AppActionArgSpec>>
}

export const actionMetadata = (
  controller: string,
  action: AppActionSpec
): AppActionMetadata => ({
  name: action.name,
  controller,
  summary: action.summary,
  mutating: action.mutating === true,
  requiresConfirmation: action.requiresConfirmation === true,
  args: action.args ?? {},
})

/** How often a live TUI publishes a heartbeat when the snapshot is unchanged. */
export const APP_SESSION_HEARTBEAT_MS = 1000
/** How often the TUI polls for pending commands and notices snapshot changes. */
export const APP_COMMAND_POLL_MS = 80
/** A session with no heartbeat for this long is treated as gone by the CLI. */
export const APP_SESSION_STALE_MS = 15_000
/** Brief settle after an action so the next snapshot includes its render. */
export const APP_ACTION_ACK_DELAY_MS = 50

export const makeAppSessionId = (): string => {
  try {
    return crypto.randomUUID()
  } catch {
    return `session-${Date.now()}-${Math.random().toString(36).slice(2)}`
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

const SECRET_KEYS = new Set([
  "password",
  "passphrase",
  "secret",
  "clientsecret",
  "apikey",
  "accesstoken",
  "refreshtoken",
])

const maskUriPasswords = (value: string): string =>
  value.replace(
    /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s@]*?:)([^@/\s]*)(@)/g,
    (_match, prefix: string, _secret: string, suffix: string) => `${prefix}***${suffix}`
  )

const redactValue = (value: unknown, key: string | undefined, path: Set<object>): unknown => {
  if (key !== undefined && SECRET_KEYS.has(key.toLowerCase())) {
    if (value === undefined || value === null || value === "") return value ?? null
    return "***"
  }
  if (typeof value === "string") return maskUriPasswords(value)
  if (typeof value === "bigint") return value.toString()
  if (typeof value === "function" || typeof value === "symbol") return undefined
  if (value === null || typeof value !== "object") return value
  if (value instanceof Date) return value.toISOString()
  if (path.has(value)) return "[Circular]"
  path.add(value)
  try {
    if (Array.isArray(value)) return value.map(item => redactValue(item, undefined, path))
    const result: Record<string, unknown> = {}
    for (const [entryKey, entryValue] of Object.entries(value)) {
      if (entryValue === undefined) continue
      const cleaned = redactValue(entryValue, entryKey, path)
      if (cleaned !== undefined) result[entryKey] = cleaned
    }
    return result
  } finally {
    path.delete(value)
  }
}

/** Recursively strip connection passwords and URI credentials from state,
 *  while making the result safe for JSON serialization (cycles, bigints). */
export const redactAppValue = (value: unknown, key?: string): unknown =>
  redactValue(value, key, new Set<object>())

export const composeAppSnapshot = (input: {
  readonly sessionId: string
  readonly pid: number
  readonly controllers: Readonly<Record<string, Record<string, unknown>>>
  readonly actions: ReadonlyArray<AppActionMetadata>
}): Record<string, unknown> => {
  const shell = input.controllers.shell ?? null
  const screen =
    shell !== null && typeof shell.screen === "string" ? shell.screen : null
  const raw: Record<string, unknown> = {
    sessionId: input.sessionId,
    pid: input.pid,
    screen,
    shell,
    explorer: input.controllers.explorer ?? null,
    rabbitmq: input.controllers.rabbitmq ?? null,
    settings: input.controllers.settings ?? null,
    actions: input.actions,
  }
  /* Preserve any future controller surface without flattening its contents. */
  for (const [id, snapshot] of Object.entries(input.controllers)) {
    if (id === "shell" || id === "explorer" || id === "rabbitmq" || id === "settings") continue
    raw[id] = snapshot
  }
  return redactAppValue(raw) as Record<string, unknown>
}
