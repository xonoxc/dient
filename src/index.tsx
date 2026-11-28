import { createCliRenderer } from "@opentui/core"
import { createRoot } from "@opentui/react"
import { Effect } from "effect"
import App from "@/app"
import { Theme } from "@/theme"
import { resolveAppServices } from "@/runtime"
import { APP_VERSION } from "@/version"
import { helpText, parseCli } from "@/cli"
import { seedConnectionFromUri } from "@/connection/seed"

/* Terminal flags are handled before a renderer exists: `--help` and
   `--version` are meant for scripts and package managers, and must not try to
   take over the terminal. */
const cli = parseCli(process.argv.slice(2))
if (!cli.ok) {
  console.error(`dient: ${cli.error}`)
  process.exit(1)
}
if (cli.options.help) {
  process.stdout.write(helpText(APP_VERSION))
  process.exit(0)
}
if (cli.options.version) {
  process.stdout.write(`dient ${APP_VERSION}\n`)
  process.exit(0)
}

const renderer = await createCliRenderer()

const theme = await Effect.runPromise(
  Effect.gen(function* () {
    return yield* Theme
  }).pipe(Effect.provide(Theme.layerDetect(renderer)))
)

/*
 * Build every service inside a scope that lives for the whole process. The
 * program never completes (`Effect.never`), so the ConfigStore's SQLite client
 * and any driver pools stay open until the terminal session ends. React hooks
 * call the extracted service objects directly, outside the Effect scope.
 */
await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const services = yield* resolveAppServices(cli.options.configPath)

      /* `--connect` seeds a config entry and points the session restore at it;
         the explorer opens it on its first frame. A bad URI aborts before the
         UI mounts so the failure is a plain terminal line. */
      if (cli.options.connect) {
        yield* seedConnectionFromUri(services.configStore, cli.options.connect).pipe(
          Effect.catch(error =>
            Effect.sync(() => {
              console.error(`dient: ${error.message}`)
              process.exit(1)
            })
          )
        )
      }

      yield* Effect.sync(() =>
        createRoot(renderer).render(
          <App services={services} theme={theme} readOnly={cli.options.readOnly} />
        )
      )
      yield* Effect.never
    })
  )
)
