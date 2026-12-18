/**
 * stdin access as a service so `--file -` and batch can be tested in-process.
 * In production the reader drains process.stdin; tests inject text.
 */
import { Context, Effect, Layer } from "effect"

export interface CliInputService {
  readonly readStdin: Effect.Effect<string>
}

export class CliInput extends Context.Service<CliInputService, CliInputService>()("CliInput") {}

const readStdin = (): Effect.Effect<string> =>
  Effect.promise(
    () =>
      new Promise<string>(resolve => {
        let data = ""
        const stdin = process.stdin
        stdin.setEncoding("utf8")
        stdin.on("data", (chunk: string) => {
          data += chunk
        })
        stdin.on("end", () => resolve(data))
        stdin.on("error", () => resolve(""))
      })
  )

export const stdinLayer = (stdin?: string): Layer.Layer<CliInputService> =>
  Layer.succeed(CliInput, {
    readStdin: stdin !== undefined ? Effect.succeed(stdin) : readStdin(),
  })