import { Effect } from "effect"
import { ConfigStore, type ConfigError, type QueryHistoryEntry } from "@/config"
import { CliFailure } from "../errors"
import type { CliContext } from "../context"
import { resolveConnectionRef } from "../resolve"
import { requireWritable, requireYes } from "./util"

export interface HistoryListResult {
  readonly connectionId: string
  readonly entries: ReadonlyArray<QueryHistoryEntry>
}

export const list = (
  ctx: CliContext,
  ref: string,
  limit: number
): Effect.Effect<HistoryListResult, ConfigError | CliFailure, ConfigStore> =>
  Effect.gen(function* () {
    const target = yield* resolveConnectionRef(ref)
    const store = yield* ConfigStore
    const entries = yield* store.listQueryHistory(target.connection.id, limit)
    return { connectionId: target.connection.id, entries }
  })

export const clear = (
  ctx: CliContext,
  ref: string,
  yes: boolean
): Effect.Effect<{ connectionId: string; cleared: boolean }, ConfigError | CliFailure, ConfigStore> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "history clear")
    yield* requireYes(yes, "clear query history")
    const target = yield* resolveConnectionRef(ref)
    const store = yield* ConfigStore
    yield* store.clearQueryHistory(target.connection.id)
    return { connectionId: target.connection.id, cleared: true }
  })