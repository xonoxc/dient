/**
 * Per-connection SQL console drafts.
 *
 * A short in-memory cache makes close/reopen instant, while the config setting
 * persists the draft across app restarts and screen switches. Drafts are plain
 * SQL text; writes are debounced by the explorer and flushed when the console
 * closes or runs a query.
 */
import { Effect } from "effect"
import type { ConfigStoreService } from "@/config"

/* Cache is scoped to the config store instance so two workspaces (or tests)
   that happen to reuse a connection id never see each other's drafts. */
const draftsByStore = new WeakMap<ConfigStoreService, Map<string, string>>()

const draftsFor = (store: ConfigStoreService): Map<string, string> => {
  let drafts = draftsByStore.get(store)
  if (drafts === undefined) {
    drafts = new Map<string, string>()
    draftsByStore.set(store, drafts)
  }
  return drafts
}

export const consoleDraftKey = (connectionId: string): string => `console.draft.${connectionId}`

export const cachedConsoleDraft = (store: ConfigStoreService, connectionId: string): string | undefined =>
  draftsFor(store).get(connectionId)

export const cacheConsoleDraft = (store: ConfigStoreService, connectionId: string, text: string): void => {
  draftsFor(store).set(connectionId, text)
}

export const loadConsoleDraft = (
  store: ConfigStoreService,
  connectionId: string
): Effect.Effect<string> =>
  store.getSetting(consoleDraftKey(connectionId)).pipe(
    Effect.map(value => value ?? ""),
    Effect.catchCause(() => Effect.succeed(""))
  )

export const saveConsoleDraft = (
  store: ConfigStoreService,
  connectionId: string,
  text: string
): Effect.Effect<void> =>
  store.setSetting(consoleDraftKey(connectionId), text).pipe(
    Effect.catchCause(() => Effect.void)
  )
