import { Effect } from "effect"
import { routeArgv } from "@/cli/route"

/* Headless commands are routed before any TUI/OpenTUI module is imported, so
   a command never mounts a renderer. */
const routed = routeArgv(process.argv.slice(2))
if (routed.mode === "error") {
  console.error(`dient: ${routed.message}`)
  process.exit(2)
}
if (routed.mode === "command") {
  const { runCli } = await import("@/cli/run")
  const code = await Effect.runPromise(runCli(routed.argv, { configPath: routed.configPath }))
  process.exit(code)
}

const { helpText, parseCli } = await import("@/cli")
const { APP_VERSION } = await import("@/version")
const { createCliRenderer } = await import("@opentui/core")
const { enableEnhancedKeyboard } = await import("@/terminal-keyboard")
const { createRoot } = await import("@opentui/react")
const { default: App } = await import("@/app")
const { Theme } = await import("@/theme")
const { resolveAppServices } = await import("@/runtime")
const { seedConnectionFromUri } = await import("@/connection/seed")

/* Terminal flags are handled before a renderer exists: `--help` and
   `--version` are meant for scripts and package managers, and must not try to
   take over the terminal. No-args and unknown options keep the legacy path. */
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
enableEnhancedKeyboard(renderer)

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