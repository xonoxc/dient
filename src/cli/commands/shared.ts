/**
 * Leaf command factory: parses flags/args, builds the CLI context from the
 * root's shared flags, runs the operation, and emits the envelope.
 */
import { Command } from "effect/cli"
import { Effect } from "effect"
import { makeContext, type CliContext } from "../context"
import { Reporter, type ReporterService } from "../reporter"
import { emitSuccess } from "../output"
import { rootCommand } from "../root-state"
import { CliFailure } from "../errors"
import type { GlobalFlags } from "../global-flags"

export interface LeafRun<A, E, R> {
  (ctx: CliContext, config: any): Effect.Effect<A, E | CliFailure, R>
}

export const leaf = <A, E, R>(
  name: string,
  flags: Record<string, any>,
  run: LeafRun<A, E, R>
): Command.Command<string, any, {}, E | CliFailure, R | Reporter> =>
  Command.make(name, flags, (config: any) =>
    Effect.gen(function* () {
      const parent: GlobalFlags = yield* rootCommand
      const reporter: ReporterService = yield* Reporter
      const ctx = makeContext(parent, reporter)
      const data = yield* run(ctx, config)
      yield* emitSuccess(ctx, data)
    })
  )