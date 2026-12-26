/**
 * App shell. Composes every provider, routes between the explorer and settings
 * screens, and renders the shared chrome: status bar (bottom), command line
 * (bottom, above the status bar), toasts, confirmation modal, and the help
 * overlay. Global keys that belong to the shell (`:` opens a command, `?`
 * opens help) live here; screen-specific keys live in the screens.
 */
import { useKeyboard, usePaste, useRenderer, useTerminalDimensions } from "@opentui/react"
import { decodePasteBytes } from "@opentui/core"
import { useCallback, useEffect, useMemo, useState } from "react"
import { Effect, Option } from "effect"
import { useTheme } from "@/theme-context"
import {
  THEME_PALETTE_TIMEOUT_MS,
  inferThemeMode,
  makeTheme,
  resolveThemeMode,
  samePalette,
  type TerminalPalette,
  type ThemeMode,
  type ThemeService,
} from "@/theme"
import { ThemeProvider } from "@/theme-context"
import {
  CommandLineProvider,
  CommandBusProvider,
  DialogProvider,
  RouterProvider,
  ServicesProvider,
  SessionProvider,
  SidebarMemoryProvider,
  ToastProvider,
  ReadOnlyProvider,
  useCommandBus,
  useCommandLine,
  TextInputProvider,
  ConfigRevisionProvider,
  useTextInput,
  useDialog,
  useRouter,
  useServices,
  useSessionStatus,
  useToasts,
  useReadOnly,
  type AppCommand,
  type AppServices,
} from "@/app-context"
import { ExplorerScreen } from "@/explorer/explorer-screen"
import { SettingsScreen } from "@/settings/settings-screen"
import { StatusBar } from "@/status-bar"
import { ToastView } from "@/ui/toast"
import { ModalView } from "@/ui/modal"
import { HelpScreen } from "@/ui/help-screen"
import { UpdateCommands } from "@/update/update-commands"
import { UpdateProvider, useUpdateUi } from "@/update/update-provider"
import { AppControlProvider, useAppController } from "@/app-control/context"
import type { AppActionSpec } from "@/app-control/protocol"
import { APP_VERSION } from "@/version"
import { normalModeKey, resolveTypedChar } from "@/ui/text-entry"
import { windowTail } from "@/ui/text-window"
import { lastClipboardText, readSystemClipboard } from "@/ui/clipboard"

/**
 * How often a multiplexer session re-probes the terminal palette. tmux keeps a
 * pane alive across client detach/attach, but a same-size reattach sends no
 * resize and may not forward focus, so polling is the only reliable signal that
 * the client (and therefore its palette) changed.
 */
const MULTIPLEXER_PALETTE_POLL_MS = 2_000

/** `exit` is injected so a test can observe a quit instead of ending the test
    runner with it; production uses `process.exit`. */
export default function App({
  theme,
  services,
  readOnly = false,
  exit = code => process.exit(code),
}: {
  theme: ThemeService
  services: AppServices
  /** `--readonly`: block writes for the whole session. */
  readonly readOnly?: boolean
  readonly exit?: (code: number) => void
}) {
  /* The terminal-detected theme is the starting point; a stored `theme.mode`
     overrides it and `:theme` can change it live. Detected and stored state are
     separate so a palette refresh keeps the user's mode choice. */
  const [detectedTheme, setDetectedTheme] = useState(theme)
  const [storedMode, setStoredMode] = useState<string | undefined>(undefined)
  const activeTheme = useMemo(
    () => makeTheme(resolveThemeMode(storedMode, detectedTheme.mode), detectedTheme.palette),
    [detectedTheme, storedMode]
  )
  const setThemeMode = useCallback((mode: "auto" | ThemeMode) => {
    setStoredMode(mode)
  }, [])
  useEffect(() => {
    Effect.runFork(
      Effect.gen(function* () {
        const stored = yield* services.configStore.getSetting("theme.mode")
        setStoredMode(stored)
      }).pipe(Effect.catch(() => Effect.void))
    )
  }, [services.configStore])

  /*
   * A terminal (or a multiplexer client reattaching) can expose a different
   * palette after the app has already painted. OpenTUI emits `palette` when it
   * notices, but a same-size tmux reattach produces no resize and focus
   * reporting is not always enabled, so multiplexer sessions also re-probe on a
   * slow timer. The theme only rebuilds when the palette actually changed.
   */
  const renderer = useRenderer()
  useEffect(() => {
    const applyPalette = (colors: {
      palette: ReadonlyArray<string | null>
      defaultForeground: string | null
      defaultBackground: string | null
    }) => {
      setDetectedTheme(previous => {
        const previousPalette = previous.palette
        /* A partial probe should not drop slots we already know about; merge
           nulls with the previous palette instead of falling back to ANSI. */
        const next: TerminalPalette = {
          palette:
            colors.palette.length > 0
              ? colors.palette.map((value, index) => value ?? previousPalette?.palette?.[index] ?? null)
              : previousPalette?.palette,
          defaultForeground: colors.defaultForeground ?? previousPalette?.defaultForeground,
          defaultBackground: colors.defaultBackground ?? previousPalette?.defaultBackground,
        }
        const mode = inferThemeMode(next.defaultBackground) ?? previous.mode
        if (previous.mode === mode && samePalette(previous.palette, next)) return previous
        return makeTheme(mode, next)
      })
    }
    const applyMode = (mode: ThemeMode) => {
      setDetectedTheme(previous => (previous.mode === mode ? previous : makeTheme(mode, previous.palette)))
    }
    const refresh = () => {
      if (renderer.isDestroyed || renderer.currentControlState === "explicit_suspended") return
      renderer.clearPaletteCache()
      void renderer
        .getPalette({ size: 16, timeout: THEME_PALETTE_TIMEOUT_MS })
        .then(applyPalette)
        .catch(() => {})
    }
    /* Resize/focus can arrive in bursts while a window is dragged. Coalesce
       them into one probe instead of querying the terminal for every event. */
    let scheduled: ReturnType<typeof setTimeout> | null = null
    const scheduleRefresh = () => {
      if (scheduled !== null) return
      scheduled = setTimeout(() => {
        scheduled = null
        refresh()
      }, 250)
    }
    let poll: ReturnType<typeof setInterval> | null = null
    const startPolling = () => {
      const multiplexer = renderer.capabilities?.multiplexer
      const multiplexed =
        multiplexer === "tmux" || multiplexer === "zellij" || multiplexer === "screen" || multiplexer === "unknown"
      if (poll !== null || !multiplexed) return
      poll = setInterval(refresh, MULTIPLEXER_PALETTE_POLL_MS)
    }
    const onCapabilities = () => {
      scheduleRefresh()
      startPolling()
    }

    renderer.on("palette", applyPalette)
    renderer.on("theme_mode", applyMode)
    renderer.on("resize", scheduleRefresh)
    renderer.on("focus", scheduleRefresh)
    renderer.on("capabilities", onCapabilities)
    startPolling()

    return () => {
      if (scheduled !== null) clearTimeout(scheduled)
      if (poll !== null) clearInterval(poll)
      renderer.off("palette", applyPalette)
      renderer.off("theme_mode", applyMode)
      renderer.off("resize", scheduleRefresh)
      renderer.off("focus", scheduleRefresh)
      renderer.off("capabilities", onCapabilities)
    }
  }, [renderer])

  return (
    <ThemeProvider theme={activeTheme}>
      <ServicesProvider services={services}>
        <ReadOnlyProvider readOnly={readOnly}>
          <RouterProvider exit={exit}>
            <ToastProvider>
              <DialogProvider>
                <SessionProvider>
                  <CommandBusProvider>
                    <CommandLineProvider>
                      <ConfigRevisionProvider>
                        <SidebarMemoryProvider>
                          <TextInputProvider>
                            <UpdateProvider>
                              <AppControlProvider>
                                <Shell onTheme={setThemeMode} />
                              </AppControlProvider>
                            </UpdateProvider>
                          </TextInputProvider>
                        </SidebarMemoryProvider>
                      </ConfigRevisionProvider>
                    </CommandLineProvider>
                  </CommandBusProvider>
                </SessionProvider>
              </DialogProvider>
            </ToastProvider>
          </RouterProvider>
        </ReadOnlyProvider>
      </ServicesProvider>
    </ThemeProvider>
  )
}

interface ShellCommand {
  readonly id: string
  readonly help: string
  readonly match: (text: string) => boolean
  readonly run: (text: string) => void
}

function Shell({ onTheme }: { readonly onTheme: (mode: "auto" | ThemeMode) => void }) {
  const theme = useTheme()
  const c = theme.colors
  const router = useRouter()
  const dialog = useDialog()
  const commandLine = useCommandLine()
  const textInput = useTextInput()
  const status = useSessionStatus().status
  const globalReadOnly = useReadOnly()
  const bus = useCommandBus()
  const toasts = useToasts()
  const { configStore } = useServices()
  const update = useUpdateUi()

  const commands: ReadonlyArray<ShellCommand> = [
    {
      id: "setting-refresh",
      help: ":w — flush pending changes",
      match: text => /^(w|write|save)$/.test(text.trim()),
      run: () => toasts.push("info", "no pending changes to save"),
    },
    {
      id: "settings",
      help: ":settings — open settings",
      match: text => text.trim() === "settings",
      run: () => router.setScreen("settings"),
    },
    {
      id: "explorer",
      help: ":explorer — back to browsing",
      match: text => text.trim() === "explorer",
      run: () => router.setScreen("explorer"),
    },
    {
      id: "theme",
      help: ":theme dark|light|auto — override the terminal theme",
      match: text => /^theme\s+(dark|light|auto)$/.test(text.trim()),
      run: text => {
        const mode = text.trim().split(/\s+/)[1] as "dark" | "light" | "auto"
        onTheme(mode)
        Effect.runFork(configStore.setSetting("theme.mode", mode).pipe(Effect.catch(() => Effect.void)))
        toasts.push("info", `theme: ${mode}`)
      },
    },
    {
      id: "help",
      help: ":help — keybindings",
      match: text => text.trim() === "help",
      run: () => router.openHelp(),
    },
    {
      id: "quit",
      help: ":q — quit (from settings, back to explorer)",
      match: text => /^(q|quit)$/.test(text.trim()),
      run: () => {
        if (router.screen === "settings") router.setScreen("explorer")
        else router.exit(0)
      },
    },
  ]

  /* Unknown commands get a helpful toast instead of silent nothing. */
  /* Context-sensitive (explorer) commands run/match before the global shell
     ones, so the palette strip leads with `:e <table>` / `:connect` / `:refresh`
     — the commands users most need discoverability for. No matcher collides. */
  const allCommands = [...bus.commands, ...commands]
  const fallback: AppCommand = {
    id: "unknown",
    help: "",
    match: () => false,
    run: text => void text,
  }
  const matchedCommand = (text: string): AppCommand => allCommands.find(command => command.match(text)) ?? fallback

  /* The command line is a single-line text field: pasted text stays on one
     line and is appended at the cursor-end like typing it. */
  const pasteToCommandLine = (text: string): void => {
    const clean = text
      .replace(/\0/g, "")
      .replace(/[\r\n]+/g, "")
      .trim()
    if (clean !== "") commandLine.replaceText(commandLine.text + clean)
  }
  const pasteSystemClipboardToCommandLine = (): void => {
    Effect.runFork(
      readSystemClipboard.pipe(
        Effect.tap(text =>
          Effect.sync(() => {
            if (!commandLine.open) return
            if (Option.isSome(text)) pasteToCommandLine(text.value)
            else {
              const remembered = lastClipboardText()
              if (remembered !== null) pasteToCommandLine(remembered)
              else toasts.push("info", "clipboard is empty or unavailable")
            }
          })
        ),
        Effect.catch(() =>
          Effect.sync(() => {
            if (!commandLine.open) return
            const remembered = lastClipboardText()
            if (remembered !== null) pasteToCommandLine(remembered)
            else toasts.push("warning", "could not read system clipboard")
          })
        )
      )
    )
  }
  usePaste(event => {
    if (!commandLine.open) return
    event.preventDefault()
    pasteToCommandLine(decodePasteBytes(event.bytes))
  })

  /* The command line is owned by the shell, so its key handling lives here on
     an always-mounted hook. A per-line component could only register after `:`
     mounts it, silently dropping the rest of the typed chord. */
  useKeyboard(e => {
    const key = normalModeKey(e)

    /* INSERT mode is resolved first, before any NORMAL binding is consulted.
       `route` is exactly-once per key event, so whichever subscriber runs first
       delivers the key to the text owner and the others stand down. The command
       line is a text surface too, but the shell owns it, so it is checked
       alongside the registered owner. */
    if (textInput.route(e)) return

    if (commandLine.open) {
      if (key === "escape" || key === "Escape" || key === "\u001b") {
        commandLine.closeLine()
        return
      }
      /* Tab completes the command name to the longest common prefix across
         every registered command (e.g. ":sett" → ":settings "). */
      if (key === "tab") {
        const typed = commandLine.text.trim().replace(/^:/, "")
        const keywords = allCommands
          .map(command => command.help.match(/^:(\S+)/)?.[1] ?? "")
          .filter(keyword => keyword.startsWith(typed))
        if (keywords.length > 0 && typed.length > 0) {
          let completed = keywords[0]!
          for (const keyword of keywords.slice(1)) {
            let i = 0
            while (i < completed.length && i < keyword.length && completed[i] === keyword[i]) i++
            completed = completed.slice(0, i)
          }
          if (completed.length > typed.length) commandLine.replaceText(`${completed} `)
        }
        return
      }
      if (key === "return" || key === "enter" || key === "\r") {
        const text = commandLine.text.trim()
        if (!text) {
          commandLine.closeLine()
          return
        }
        const matched = matchedCommand(text)
        matched.run(text)
        if (matched.id === "unknown") toasts.push("error", `unknown command: ${text}`)
        commandLine.closeLine()
        return
      }
      if (e.ctrl === true && (key === "v" || key === "V")) {
        pasteSystemClipboardToCommandLine()
        return
      }
      if (key === "backspace") {
        commandLine.backspace()
        return
      }
      const char = resolveTypedChar(e)
      if (char !== null) {
        commandLine.typeChar(char)
        return
      }
      return
    }

    if (dialog.dialog || router.helpOpen) return
    if (key === "?") {
      router.openHelp()
    } else if (key === ":") {
      commandLine.openLine()
    }
  })

  const shellActions: ReadonlyArray<AppActionSpec> = [
    {
      name: "shell.navigate",
      summary: "Switch between the explorer and settings screens",
      args: { screen: { type: "string", required: true, enum: ["explorer", "settings"] } },
      run: args => {
        if (args.screen !== "explorer" && args.screen !== "settings") {
          throw new Error('screen must be "explorer" or "settings"')
        }
        router.setScreen(args.screen)
        return { screen: args.screen }
      },
    },
    {
      name: "shell.help.open",
      summary: "Open the keybindings help overlay",
      run: () => {
        router.openHelp()
        return { helpOpen: true }
      },
    },
    {
      name: "shell.help.close",
      summary: "Close the keybindings help overlay",
      run: () => {
        router.closeHelp()
        return { helpOpen: false }
      },
    },
    {
      name: "shell.help.toggle",
      summary: "Toggle the keybindings help overlay",
      run: () => {
        if (router.helpOpen) router.closeHelp()
        else router.openHelp()
        return { helpOpen: !router.helpOpen }
      },
    },
    {
      name: "shell.commandline.open",
      summary: "Open the `:` command line, optionally prefilled",
      args: { text: { type: "string", description: "Optional command text without the leading colon" } },
      run: args => {
        commandLine.openLine()
        if (typeof args.text === "string" && args.text !== "") commandLine.replaceText(args.text)
        return { open: true, text: commandLine.text }
      },
    },
    {
      name: "shell.commandline.set",
      summary: "Set the command line text, opening it if needed",
      args: { text: { type: "string", required: true } },
      run: args => {
        if (!commandLine.open) commandLine.openLine()
        const text = String(args.text ?? "")
        commandLine.replaceText(text)
        return { open: commandLine.open, text: commandLine.text }
      },
    },
    {
      name: "shell.commandline.close",
      summary: "Close the command line",
      run: () => {
        commandLine.closeLine()
        return { open: false }
      },
    },
    {
      name: "shell.commandline.run",
      summary: "Run a `:` command with the same matching and effects as pressing Enter",
      args: { text: { type: "string", required: true, description: "Command text, with or without leading colon" } },
      run: args => {
        const raw = String(args.text ?? "").trim()
        const text = raw.replace(/^:/, "").trim()
        if (text === "") throw new Error("command text is required")
        const matched = matchedCommand(text)
        if (matched.id === "unknown") {
          toasts.push("error", `unknown command: ${text}`)
          commandLine.closeLine()
          throw new Error(`unknown command: ${text}`)
        }
        matched.run(text)
        commandLine.closeLine()
        return { command: matched.id, text }
      },
    },
    {
      name: "shell.theme.set",
      summary: "Set the theme mode override (dark, light, or auto)",
      mutating: true,
      args: { mode: { type: "string", required: true, enum: ["dark", "light", "auto"] } },
      run: args => {
        const mode = String(args.mode ?? "")
        if (mode !== "dark" && mode !== "light" && mode !== "auto") {
          throw new Error('mode must be "dark", "light", or "auto"')
        }
        onTheme(mode)
        Effect.runFork(configStore.setSetting("theme.mode", mode).pipe(Effect.catch(() => Effect.void)))
        toasts.push("info", `theme: ${mode}`)
        return { mode }
      },
    },
    {
      name: "shell.dialog.answer",
      summary: "Answer the currently open confirmation dialog",
      mutating: true,
      requiresConfirmation: true,
      args: { ok: { type: "boolean", required: true } },
      run: args => {
        const current = dialog.dialog
        if (!current) throw new Error("no confirmation dialog is open")
        const ok = args.ok === true
        current.resolve(ok)
        return { answered: true, ok }
      },
    },
    {
      name: "shell.toast.dismiss",
      summary: "Dismiss one toast by id",
      args: { id: { type: "number", required: true } },
      run: args => {
        const id = Number(args.id)
        if (!Number.isFinite(id)) throw new Error("id must be a number")
        toasts.dismiss(id)
        return { dismissed: id }
      },
    },
    {
      name: "shell.update.upgrade",
      summary: "Install the available update now",
      mutating: true,
      requiresConfirmation: true,
      run: () => {
        update.upgradeNow()
        return { started: true }
      },
    },
    {
      name: "shell.update.ignore",
      summary: "Ignore the currently available release",
      mutating: true,
      run: () => {
        update.ignoreRelease()
        return { ignored: true }
      },
    },
    {
      name: "shell.quit",
      summary: "Exit the application",
      mutating: true,
      requiresConfirmation: true,
      run: () => {
        router.exit(0)
        return { exiting: true }
      },
    },
  ]

  useAppController("shell", {
    snapshot: {
      screen: router.screen,
      helpOpen: router.helpOpen,
      commandLine: { open: commandLine.open, text: commandLine.text },
      dialog: dialog.dialog
        ? {
            open: true,
            title: dialog.dialog.options.title,
            body: dialog.dialog.options.body,
            okLabel: dialog.dialog.options.okLabel ?? null,
            danger: dialog.dialog.options.danger === true,
          }
        : null,
      toasts: toasts.toasts,
      textInputActive: textInput.active,
      theme: { mode: theme.mode },
      status: {
        ...status,
        readOnly: status.readOnly === true || globalReadOnly,
      },
      update: {
        phase: update.phase,
        available: update.phase === "available",
        tag: update.release?.tag ?? null,
      },
      commands: allCommands.map(command => ({ id: command.id, help: command.help })),
      readOnly: globalReadOnly,
      version: APP_VERSION,
    },
    actions: shellActions,
  })

  const screen = router.screen === "settings" ? <SettingsScreen /> : <ExplorerScreen />

  return (
    <box flexGrow={1} flexDirection="column" backgroundColor={c.bg}>
      <box flexGrow={1} flexDirection="column" paddingX={1} paddingY={1}>
        <box flexGrow={1} flexDirection="row">
          {screen}
        </box>
        <CommandBar commands={allCommands} />
        <ToastView />
        <UpdateCommands />
        <StatusBar
          mode={status.mode}
          version={APP_VERSION}
          engine={status.engine}
          connection={status.connection}
          database={status.database}
          table={status.table}
          rows={status.rows}
          total={status.total}
          selected={status.selected}
          rowStart={status.rowStart}
          lastQueryMs={status.lastQueryMs}
          hints={status.hints}
          readOnly={status.readOnly || globalReadOnly}
        />
      </box>
      <ModalView />
      <HelpScreen />
    </box>
  )
}

function CommandBar({ commands }: { commands: ReadonlyArray<ShellCommand> }) {
  const theme = useTheme()
  const c = theme.colors
  const commandLine = useCommandLine()
  const { width } = useTerminalDimensions()

  if (!commandLine.open) return null

  /* The palette is one line; cut the help text deterministically in JS so the
     strip never flips which commands it shows (OpenTUI truncate is width-
     dependent). The bus commands lead (see Shell.allCommands). */
  const paletteText = commands
    .map(x => x.help)
    .join("  ")
    .slice(0, 64)

  /* App `paddingX={1}` plus this bar's own `paddingX={1}` leave `width - 4`
     cells. The palette yields at most half of them so a long command can still
     show its tail next to the cursor. */
  const contentWidth = Math.max(1, width - 4)
  const paletteReserve = Math.min(paletteText.length, Math.floor(contentWidth / 2))
  const commandBudget = Math.max(1, contentWidth - 1 - 1 - paletteReserve - 1)

  return (
    <box
      height={1}
      flexDirection="row"
      alignItems="center"
      paddingX={1}
      backgroundColor={c.bgSurface}
      overflow="hidden"
    >
      <text fg={c.success}>:</text>
      <box flexDirection="row">
        <text fg={c.textBright}>{windowTail(commandLine.text, commandBudget)}</text>
        <text fg={c.accent}>▍</text>
      </box>
      <box flexGrow={1} />
      <text fg={c.textMuted} truncate>
        {paletteText}
      </text>
    </box>
  )
}

export type { AppServices }
