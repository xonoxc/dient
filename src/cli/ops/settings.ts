import { Effect } from "effect"
import { ConfigStore } from "@/config"
import type { ConfigError } from "@/config"
import { CliFailure } from "../errors"
import type { CliContext } from "../context"
import { requireWritable } from "./util"

export interface SettingsEntry {
  readonly key: string
  readonly value: string
}

export const list = (_ctx: CliContext): Effect.Effect<{ settings: ReadonlyArray<SettingsEntry> }, ConfigError, ConfigStore> =>
  ConfigStore.pipe(
    Effect.flatMap(store => store.listSettings().pipe(Effect.map(settings => ({ settings }))))
  )

export const get = (ctx: CliContext, key: string): Effect.Effect<
  { key: string; found: boolean; value: string | null },
  ConfigError | CliFailure,
  ConfigStore
> =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const value = yield* store.getSetting(key)
    return { key, found: value !== undefined, value: value ?? null }
  })

export const set = (ctx: CliContext, key: string, value: string): Effect.Effect<{ key: string; value: string }, CliFailure | ConfigError, ConfigStore> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "setting set")
    const store = yield* ConfigStore
    yield* store.setSetting(key, value)
    return { key, value }
  })

export const unset = (ctx: CliContext, key: string): Effect.Effect<{ key: string; deleted: boolean }, CliFailure | ConfigError, ConfigStore> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "setting unset")
    const store = yield* ConfigStore
    yield* store.deleteSetting(key)
    return { key, deleted: true }
  })