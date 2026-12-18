import { Effect } from "effect"
import { runCli, type RunCliOptions } from "@/cli/run"
import type { ReporterService } from "@/cli/reporter"

export interface RecordingReporter extends ReporterService {
  readonly stdoutChunks: ReadonlyArray<string>
  readonly stderrChunks: ReadonlyArray<string>
  readonly out: string
  readonly err: string
}

export const recordingReporter = (): RecordingReporter => {
  const stdoutChunks: Array<string> = []
  const stderrChunks: Array<string> = []
  return {
    stdout: text => Effect.sync(() => stdoutChunks.push(text)),
    stderr: text => Effect.sync(() => stderrChunks.push(text)),
    stdoutChunks,
    stderrChunks,
    get out() {
      return stdoutChunks.join("")
    },
    get err() {
      return stderrChunks.join("")
    },
  }
}

export interface CliRunResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly reporter: RecordingReporter
}

export const runCliForTest = async (
  argv: ReadonlyArray<string>,
  options: Omit<RunCliOptions, "reporter"> & { readonly reporter?: RecordingReporter } = {}
): Promise<CliRunResult> => {
  const reporter = options.reporter ?? recordingReporter()
  const exitCode = await Effect.runPromise(runCli(argv, { ...options, reporter }))
  return { exitCode, stdout: reporter.out, stderr: reporter.err, reporter }
}

export const parseEnvelope = (stdout: string) => JSON.parse(stdout) as {
  ok: boolean
  data?: unknown
  error?: { code: string; message: string; hint?: string }
}