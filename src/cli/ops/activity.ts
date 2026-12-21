/**
 * CLI activity feed. Mutating data commands append an entry to the config
 * database so a TUI running in another process can refresh the affected view
 * even when the target database is not the config database.
 */
import { Effect } from "effect"
import type { ConfigStoreService, RecordActivityInput } from "@/config"

/** Best effort: a failed activity write must never change the command result. */
export const recordActivity = (
  store: ConfigStoreService,
  input: RecordActivityInput
): Effect.Effect<void> =>
  store.recordActivity(input).pipe(Effect.catchCause(() => Effect.void))
