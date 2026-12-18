/**
 * The assembled root command, held in a mutable slot so leaf handlers can reach
 * the root's shared flags (`yield* rootCommand`) without a circular import.
 */
import type { Effect } from "effect"
import type { GlobalFlags } from "./global-flags"

export type RootCommand = Effect.Effect<GlobalFlags, never, never>

export let rootCommand: RootCommand

export const setRootCommand = (command: RootCommand): void => {
  rootCommand = command
}