/**
 * The effect/cli presenter. Help and version go to stdout through the Reporter;
 * invalid invocations are captured (never printed here) so runCli can emit one
 * envelope with the right exit code and mode.
 */
import { CliOutput, type CliError } from "effect/cli"
import { Effect, Ref } from "effect"
import type { ReporterService } from "./reporter"

export const makePresenter = (
  reporter: ReporterService,
  errors: Ref.Ref<ReadonlyArray<CliError.NonShowHelpErrors>>
): CliOutput.Presenter => ({
  present: event =>
    Effect.gen(function* () {
      const formatter = yield* CliOutput.Formatter
      switch (event._tag) {
        case "Help":
          yield* reporter.stdout(formatter.formatHelpDoc(event.helpDoc))
          return
        case "Version":
          yield* reporter.stdout(`dient ${event.version}\n`)
          return
        case "InvalidInvocation":
          yield* Ref.update(errors, current => [...current, ...event.errors])
          return
      }
    }),
})

export const presenterLayer = (
  reporter: ReporterService,
  errors: Ref.Ref<ReadonlyArray<CliError.NonShowHelpErrors>>
) => CliOutput.layerPresenter(makePresenter(reporter, errors))