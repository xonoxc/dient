/**
 * Shared mutation guards for ops: the session-wide read-only guard and the
 * explicit --yes requirement for destructive commands.
 */
import { Effect } from "effect"
import { CliFailure } from "../errors"

export const requireYes = (yes: boolean, action: string): Effect.Effect<void, CliFailure> =>
  yes
    ? Effect.void
    : Effect.fail(
        new CliFailure({
          code: "confirmation_required",
          message: `refusing to ${action} without --yes`,
          hint: "re-run with --yes to confirm",
        })
      )

export const requireWritable = (
  readOnly: boolean,
  action: string
): Effect.Effect<void, CliFailure> =>
  readOnly
    ? Effect.fail(new CliFailure({ code: "read_only", message: `read-only session — ${action} is disabled` }))
    : Effect.void