/**
 * Global flags, defined once and attached to the root so they are accepted
 * before and after subcommand names (npm-style).
 */
import { homedir } from "node:os"
import { join } from "node:path"
import { Flag } from "effect/cli"
import { configFilePath } from "@/cli"

export interface GlobalFlags {
  readonly config: string
  readonly readonly: boolean
  readonly pretty: boolean
  readonly human: boolean
}

const defaultConfig = configFilePath(join(homedir(), ".dient"))

export const globalFlags = {
  config: Flag.String("config").pipe(Flag.withAlias("c"), Flag.withDefault(defaultConfig)),
  readonly: Flag.Boolean("readonly").pipe(Flag.withDefault(false)),
  pretty: Flag.Boolean("pretty").pipe(Flag.withDefault(false)),
  human: Flag.Boolean("human").pipe(Flag.withDefault(false)),
} as const

/** Pull the four shared flags out of a parsed command's config. */
export const resolveGlobalFlags = (config: Record<string, unknown>): GlobalFlags => ({
  config: String(config.config ?? defaultConfig),
  readonly: config.readonly === true,
  pretty: config.pretty === true,
  human: config.human === true,
})