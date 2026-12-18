/**
 * The single sink for command output. Commands never write to process.stdout
 * directly, which keeps JSON envelopes clean and makes every mode testable
 * with a recording reporter.
 */
import { Context, Effect, Layer } from "effect"

export interface ReporterService {
  readonly stdout: (text: string) => Effect.Effect<void>
  readonly stderr: (text: string) => Effect.Effect<void>
}

export class Reporter extends Context.Service<Reporter, ReporterService>()("Reporter") {}

export const reporterLayer = (service: ReporterService): Layer.Layer<Reporter> => Layer.succeed(Reporter, service)

export const processReporter: ReporterService = {
  stdout: text => Effect.sync(() => process.stdout.write(text)),
  stderr: text => Effect.sync(() => process.stderr.write(text)),
}