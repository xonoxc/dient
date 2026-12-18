import { Effect, Option } from "effect"
import { APP_VERSION } from "@/version"
import { UpdateChecker } from "@/update/update-checker"
import type { ReleaseInfo } from "@/update/check"
import { UpdateError } from "@/update/errors"
import { CliFailure } from "../errors"
import type { CliContext } from "../context"
import { requireWritable, requireYes } from "./util"

export const check = (
  ctx: CliContext,
  force: boolean
): Effect.Effect<{ currentVersion: string; release: ReleaseInfo | null }, UpdateError, UpdateChecker> =>
  Effect.gen(function* () {
    const checker = yield* UpdateChecker
    const release = yield* (force ? checker.checkLatest : checker.check)
    return {
      currentVersion: checker.currentVersion || APP_VERSION,
      release: Option.isSome(release) ? release.value : null,
    }
  })

export const ignore = (
  ctx: CliContext,
  version: string
): Effect.Effect<{ ignoredVersion: string }, UpdateError | CliFailure, UpdateChecker> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "update ignore")
    const checker = yield* UpdateChecker
    yield* checker.ignore(version)
    return { ignoredVersion: version }
  })

export const install = (
  ctx: CliContext,
  yes: boolean
): Effect.Effect<
  { outcome: string; version?: string; reason?: string; url?: string },
  CliFailure | UpdateError,
  UpdateChecker
> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "update install")
    yield* requireYes(yes, "update install")
    const checker = yield* UpdateChecker
    const release = yield* checker.checkLatest
    if (Option.isNone(release)) {
      return yield* Effect.fail(new CliFailure({ code: "not_found", message: "no update available" }))
    }
    const outcome = yield* checker.install(release.value)
    if (outcome._tag === "Installed") return { outcome: "installed", version: outcome.version }
    return { outcome: "manual", reason: outcome.reason, url: outcome.url }
  })