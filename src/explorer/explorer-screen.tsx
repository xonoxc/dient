import { useEffect, useMemo, useRef, useState } from "react"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Effect, Result, Option } from "effect"
import { parseJson } from "@/effect/json"
import { useKeyboard, usePaste, useRenderer, useTerminalDimensions } from "@opentui/react"
import { decodePasteBytes, type ScrollBoxRenderable } from "@opentui/core"
import { useTheme } from "@/theme-context"
import {
  useRouter,
  useCommandLine,
  useDialog,
  useSessionStatus,
  useToasts,
  useServices,
  useTextInput,
  type RoutedKey,
} from "@/app-context"
import { Sidebar } from "@/sidebar/sidebar"
import { SIDEBAR_WIDTH } from "@/sidebar/fit-label"
import { DataTable, type CellDecoration } from "@/table/data-table"
import { selectionRange, useVimMode } from "@/vim"
import { PANEL_ORDER, useExplorer, type ActiveExplorer } from "@/explorer/use-explorer"
import { editRowInEditor } from "@/editor/edit-row-in-editor"
import { insertRowInEditor } from "@/editor/row-insert"
import { editTextInEditor, stripEditorNewline } from "@/editor/edit-text-in-editor"
import { yankRows } from "@/editor/row-clipboard"
import {
  EXPORT_FORMATS,
  exportExtension,
  formatExport,
  insertStatement,
  parseCsv,
  type ExportFormat,
} from "@/export/format"
import { consoleDisplayLines } from "@/query/console"
import {
  EMPTY_CONSOLE_EDITOR,
  commitConsoleEditor,
  consoleEditorFromText,
  consoleEditorText,
  pasteConsoleEditorText,
  pressConsoleEditorKey,
  replaceConsoleEditorText,
  type ConsoleEditorState,
} from "@/query/console-editor"
import {
  cacheConsoleDraft,
  cachedConsoleDraft,
  loadConsoleDraft,
  saveConsoleDraft,
} from "@/query/console-draft"
import {
  lastClipboardText,
  readSystemClipboardRaw,
  writeSystemClipboard,
} from "@/ui/clipboard"
import { ModalSurface } from "@/ui/modal-surface"
import { formatCell, type SortState } from "@/table/use-table"
import { useCommand } from "@/app-context"
import { useAppController } from "@/app-control/context"
import { isRecord, type AppActionArgs, type AppActionSpec } from "@/app-control/protocol"
import type { Connection, ConnectionId, ProjectId } from "@/domain"
import { buildFinderIndex, type FinderEntry } from "@/finder/finder"
import { FinderOverlay } from "@/finder/finder-overlay"
import { RowPreview } from "@/explorer/row-preview"
import { TextViewer, textViewerTextWidth, textViewerWidth } from "@/explorer/text-viewer"
import { SchemaViewer, schemaViewerRowCount } from "@/explorer/schema-viewer"
import { useUpdateUi } from "@/update/update-provider"
import { describeError } from "@/errors/describe"
import { defaultLogPath } from "@/log/error-log"
import { CELL_VIEWER_WIDTH, CellViewer, wrapText } from "@/explorer/cell-viewer"
import { fuzzyMatch } from "@/finder/fuzzy"
import { normalModeKey, resolveTypedChar } from "@/ui/text-entry"
import { paneIndexForKey } from "@/ui/pane-keys"
import { windowTail } from "@/ui/text-window"
import { LoadingIndicator } from "@/ui/loading-indicator"
import { AgentActivityBanner } from "@/explorer/agent-activity-banner"
import { RabbitMqWorkspace } from "@/rabbitmq/rabbitmq-workspace"
import { RedisStreamPanel, RedisTextPanel } from "@/redis/redis-views"
import {
  parseRedisKeyDraft,
  parseRedisRow,
  parseRedisTtl,
  redisRowShape,
  serializeRedisRow,
  REDIS_KEY_TEMPLATE,
} from "@/redis/editing"
import {
  formatTtl,
  redisKeyDetail,
  redisLengthLabel,
  redisTypeLabel,
  redisTypeSymbol,
  redisTypeTone,
} from "@/redis/format"
import type { ThemeColors } from "@/theme"

const TABLE_MOVE_KEYS = new Set(["j", "k", "g", "G"])

/* The type column needs a floor: symbol + label is wider than the raw type. */
const REDIS_KEYS_MIN_WIDTHS: Readonly<Record<string, number>> = { type: 9 }

const redisCellDecoration = (
  colors: ThemeColors,
  _row: Readonly<Record<string, unknown>>,
  column: string,
  value: unknown
): CellDecoration | undefined => {
  if (column === "type" && typeof value === "string") {
    return {
      display: `${redisTypeSymbol(value)} ${redisTypeLabel(value)}`,
      fg: colors[redisTypeTone(value)],
    }
  }
  if (column === "ttl") {
    const label = String(value ?? "—")
    return {
      display: label,
      fg: label === "no expiry" ? colors.textMuted : label === "—" ? colors.error : colors.warning,
    }
  }
  return undefined
}

/** Pane numbers are positions in `PANEL_ORDER`, so labels and keys agree. */
const SIDEBAR_PANE = PANEL_ORDER.indexOf("sidebar") + 1
const TABLE_PANE = PANEL_ORDER.indexOf("table") + 1

/** Chrome rows the data pane cannot spend on rows. */
const DATA_PANE_CHROME_ROWS = 7

/* App-operation helpers keep action bodies small and make malformed CLI
   arguments fail loudly instead of silently doing nothing. */
const sanitizeConnection = (connection: Connection | undefined): Record<string, unknown> | null => {
  if (!connection) return null
  const { password: _password, ...rest } = connection
  return rest as Record<string, unknown>
}

const actionString = (args: AppActionArgs, key: string, required = false): string | undefined => {
  const value = args[key]
  if (value === undefined || value === null) {
    if (required) throw new Error(`missing required argument: ${key}`)
    return undefined
  }
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  throw new Error(`argument "${key}" must be a string`)
}

const actionNumber = (args: AppActionArgs, key: string, required = false): number | undefined => {
  const value = args[key]
  if (value === undefined || value === null) {
    if (required) throw new Error(`missing required argument: ${key}`)
    return undefined
  }
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN
  if (!Number.isFinite(number)) throw new Error(`argument "${key}" must be a number`)
  return number
}

const actionBoolean = (args: AppActionArgs, key: string, fallback = false): boolean => {
  const value = args[key]
  if (value === undefined || value === null) return fallback
  if (typeof value === "boolean") return value
  if (value === "true" || value === 1 || value === "1") return true
  if (value === "false" || value === 0 || value === "0") return false
  throw new Error(`argument "${key}" must be a boolean`)
}

const actionJson = (args: AppActionArgs, key: string, required = false): unknown => {
  const value = args[key]
  if (value === undefined || value === null) {
    if (required) throw new Error(`missing required argument: ${key}`)
    return undefined
  }
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    throw new Error(`argument "${key}" must be valid JSON`)
  }
}

const actionRecord = (value: unknown, label: string): Record<string, unknown> => {
  if (!isRecord(value)) throw new Error(`${label} must be an object`)
  return value
}

const actionPanel = (value: string | undefined, fallback?: "sidebar" | "table"): "sidebar" | "table" => {
  if (value === undefined) {
    if (fallback !== undefined) return fallback
    throw new Error(`panel must be "sidebar" or "table"`)
  }
  const normalized = value.trim().toLowerCase()
  if (normalized === "sidebar" || normalized === "1" || normalized === "projects" || normalized === "project") {
    return "sidebar"
  }
  if (normalized === "table" || normalized === "2" || normalized === "data" || normalized === "grid") {
    return "table"
  }
  throw new Error(`panel must be "sidebar" or "table"`)
}

const actionPosition = (value: string | undefined, required = true): "first" | "last" => {
  if (value === undefined) {
    if (required) throw new Error(`position must be "first" or "last"`)
    return "first"
  }
  if (value === "first" || value === "last") return value
  throw new Error(`position must be "first" or "last"`)
}

const actionFormat = (args: AppActionArgs): ExportFormat => {
  const raw = actionString(args, "format", true)!.toLowerCase() as ExportFormat
  if (!EXPORT_FORMATS.includes(raw)) {
    throw new Error(`format must be one of: ${EXPORT_FORMATS.join(", ")}`)
  }
  return raw
}

type MoveAliases = {
  readonly positive: ReadonlyArray<string>
  readonly negative: ReadonlyArray<string>
  readonly defaultSign?: 1 | -1
}

const actionMove = (args: AppActionArgs, aliases: MoveAliases): number => {
  const delta = actionNumber(args, "delta")
  const rawCount = actionNumber(args, "count")
  const count = rawCount === undefined ? 1 : Math.max(1, Math.trunc(rawCount))
  if (delta !== undefined) {
    const value = Math.trunc(delta)
    return value === 0 ? 0 : (value > 0 ? 1 : -1) * Math.abs(value)
  }
  const direction = actionString(args, "direction")?.toLowerCase()
  if (direction === undefined) {
    if (aliases.defaultSign === undefined) throw new Error("provide direction or delta")
    return aliases.defaultSign * count
  }
  if (aliases.positive.includes(direction)) return count
  if (aliases.negative.includes(direction)) return -count
  throw new Error(`unknown direction "${direction}"`)
}

const actionRows = (args: AppActionArgs, key: string): ReadonlyArray<Record<string, unknown>> => {
  const raw = actionJson(args, key)
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.some(item => !isRecord(item))) {
    throw new Error(`argument "${key}" must be an array of row objects`)
  }
  return raw as ReadonlyArray<Record<string, unknown>>
}

const actionIndices = (args: AppActionArgs, key: string): ReadonlyArray<number> | undefined => {
  const raw = actionJson(args, key)
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) throw new Error(`argument "${key}" must be an array of numbers`)
  return raw.map((value, index) => {
    const number = typeof value === "number" ? value : Number(value)
    if (!Number.isFinite(number)) throw new Error(`${key}[${index}] must be a number`)
    return Math.trunc(number)
  })
}


export function ExplorerScreen() {
  const theme = useTheme()
  const c = theme.colors
  const router = useRouter()
  const dialog = useDialog()
  const commandLine = useCommandLine()
  const session = useSessionStatus()
  const toasts = useToasts()
  const explorer = useExplorer()
  const { sidebar, focus, setFocus, active, loading, error, tableName, tableInfo } = explorer
  const { configStore } = useServices()
  const update = useUpdateUi()

  /* A hidden pane must never own focus, so hiding the sidebar moves focus away. */
  const [sidebarVisible, setSidebarVisible] = useState(true)
  const toggleSidebar = (): void => {
    if (sidebarVisible) {
      setSidebarVisible(false)
      if (focus === "sidebar") setFocus("table")
      return
    }
    setSidebarVisible(true)
  }

  useEffect(() => {
    if (!sidebarVisible && focus === "sidebar") setFocus("table")
  }, [sidebarVisible, focus, setFocus])

  const vim = useVimMode(explorer.table.sortedRows.length)
  const vimMode = vim.mode

  /* A flag, not a captured row: the preview follows the cursor and survives saves. */
  const [previewOpen, setPreviewOpen] = useState(false)

  /* `e` on the active cell opens the full-value viewer over whatever is up
     (table or preview). Same flag-not-capture contract as the preview: the
     panel reads the cursor row and column live. The offset resets on open so
     a reopened value always starts at the top. */
  const [viewerOpen, setViewerOpen] = useState(false)
  const [viewerOffset, setViewerOffset] = useState(0)

  /* `D` opens the structured schema viewer; `:redis` uses the plain-text
     viewer for command replies. One generic scroll state keeps both
     scrollable and dismissable without inventing a second modal contract. */
  const [textViewer, setTextViewer] = useState<
    { readonly kind: "text"; readonly title: string; readonly text: string } | { readonly kind: "schema" } | null
  >(null)
  const [textViewerOffset, setTextViewerOffset] = useState(0)

  /* Vim-style delete: `d` is a pending prefix. Pressing `d` again (or any
     non-d key that consumes the prefix) executes the delete. The timeout
     clears the pending state so a slow `d d` chord does not leak into the
     next key. */
  const [pendingDelete, setPendingDelete] = useState(false)
  const pendingDeleteRef = useRef(false)
  const deleteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const armDelete = () => {
    if (deleteTimerRef.current) clearTimeout(deleteTimerRef.current)
    pendingDeleteRef.current = true
    setPendingDelete(true)
    deleteTimerRef.current = setTimeout(() => {
      pendingDeleteRef.current = false
      setPendingDelete(false)
    }, 1000)
  }
  const clearDelete = () => {
    if (deleteTimerRef.current) clearTimeout(deleteTimerRef.current)
    pendingDeleteRef.current = false
    setPendingDelete(false)
  }

  /* Whole-row editing runs in the user's `$EDITOR` over a `column: value` temp
     file, so nothing in the app can swallow a keystroke or drop an edit. Guard
     against re-entering while a session is still open. */
  const renderer = useRenderer()
  const editorBusyRef = useRef(false)

  /* Fill the data pane: the table is virtualized, so showing as many rows as
     the terminal affords makes the two panes read the same height, as in a GUI
     client. Over-reserving here stays invisible until a jump lands off screen:
     the window renders more rows than the pane can show, the scrollbox clips
     the overflow, and `G` scrolls the cursor past the bottom edge instead of
     onto it. The five rows are the page's top padding, the table strip, the
     column header, the command bar, and the status bar; the page's bottom
     padding is absorbed by the flexible content box and costs no row. */
  const { height, width } = useTerminalDimensions()
  const viewportRows = Math.max(1, height - DATA_PANE_CHROME_ROWS)
  /* Redis keys split into three render modes: the shared data table for
     collections and the keyspace, a wrapped text panel for strings/JSON, and a
     timeline for streams. */
  const redisKeyspace = explorer.redisView?.kind === "keys"
  const redisKeyInfo = explorer.redisView?.kind === "key" ? explorer.redisInfo : null
  const redisJsonMode = redisKeyInfo?.type === "ReJSON-RL" || redisKeyInfo?.type === "json"
  const redisTextMode = explorer.redisView?.kind === "key" && (redisKeyInfo?.type === "string" || redisJsonMode)
  const redisStreamMode = explorer.redisView?.kind === "key" && redisKeyInfo?.type === "stream"
  const redisCustomView = redisTextMode || redisStreamMode
  const redisScrollRef = useRef<ScrollBoxRenderable | null>(null)

  const redisScrollMax = (): number => {
    const box = redisScrollRef.current
    return box ? Math.max(0, box.scrollHeight - box.height) : 0
  }
  const scrollRedis = (delta: number) => {
    const box = redisScrollRef.current
    if (!box) return
    box.scrollTop = Math.max(0, Math.min(redisScrollMax(), box.scrollTop + delta))
  }
  const jumpRedis = (position: "first" | "last") => {
    const box = redisScrollRef.current
    if (!box) return
    box.scrollTop = position === "first" ? 0 : redisScrollMax()
  }
  /* The area the grid gets for its columns: terminal width less the app page
     padding, the sidebar, the leading cursor glyph, and row padding.
     The sidebar width is read from the sidebar rather than repeated here — the
     literal was stale (it said 26 while the sidebar is 32), and every cell of
     the difference became permanent horizontal overflow: the rightmost column
     was always cut off and a scrollbar was always on screen. */
  const dataWidth = Math.max(0, width - 2 - (sidebarVisible ? SIDEBAR_WIDTH + 3 : 0) - 3)
  /* Size the card to its content, not the pane: a wide invisible surface with
     a short row inside reads as left-aligned even when the surface is centered. */
  const previewWidth = Math.max(24, Math.min(68, dataWidth - 2))
  const redisDetail =
    explorer.redisView?.kind === "keys"
      ? `db${active?.connection.defaultDatabase || "0"} · ${(explorer.total ?? 0).toLocaleString()} keys`
      : redisKeyInfo
        ? width < 120
          ? `${redisTypeLabel(redisKeyInfo.type)} · ${redisLengthLabel(redisKeyInfo)} · ${formatTtl(redisKeyInfo.ttl)}`
          : redisKeyDetail(redisKeyInfo)
        : null

  /* Never leave the keyboard claimed if the screen goes away mid-edit. */
  useEffect(() => releaseText, [])

  /* `Q` SQL console. The buffer and modal editing live in pure state machines
     (`@/query/console` + `@/query/console-editor`), mirrored into a ref so a
     chord typed inside one frame edits the newest text rather than a stale
     render snapshot. History and drafts are per connection. */
  const [consoleOpen, setConsoleOpen] = useState(false)
  const consoleOpenRef = useRef(false)
  const [consoleEditor, setConsoleEditor] = useState<ConsoleEditorState>(EMPTY_CONSOLE_EDITOR)
  const consoleEditorRef = useRef<ConsoleEditorState>(EMPTY_CONSOLE_EDITOR)
  const consoleConnectionIdRef = useRef<string | null>(null)
  const consoleDraftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const consoleDraftPendingRef = useRef<{ readonly connectionId: string; readonly text: string } | null>(null)
  const consoleHistory = useRef<ReadonlyArray<string>>([])
  const consoleHistoryIndex = useRef(-1)

  const flushConsoleDraft = (): void => {
    if (consoleDraftTimerRef.current !== null) {
      clearTimeout(consoleDraftTimerRef.current)
      consoleDraftTimerRef.current = null
    }
    const pending = consoleDraftPendingRef.current
    consoleDraftPendingRef.current = null
    if (pending !== null) {
      Effect.runFork(saveConsoleDraft(configStore, pending.connectionId, pending.text))
    }
  }

  const scheduleConsoleDraftSave = (connectionId: string, text: string): void => {
    cacheConsoleDraft(configStore, connectionId, text)
    consoleDraftPendingRef.current = { connectionId, text }
    if (consoleDraftTimerRef.current !== null) clearTimeout(consoleDraftTimerRef.current)
    consoleDraftTimerRef.current = setTimeout(() => {
      consoleDraftTimerRef.current = null
      const pending = consoleDraftPendingRef.current
      consoleDraftPendingRef.current = null
      if (pending !== null) {
        Effect.runFork(saveConsoleDraft(configStore, pending.connectionId, pending.text))
      }
    }, 250)
  }

  const applyConsoleEditor = (
    next: ConsoleEditorState,
    options: { readonly persist?: boolean } = {}
  ): void => {
    if (next === consoleEditorRef.current) return
    consoleEditorRef.current = next
    setConsoleEditor(next)
    if (options.persist !== false && consoleConnectionIdRef.current !== null) {
      scheduleConsoleDraftSave(consoleConnectionIdRef.current, consoleEditorText(next))
    }
  }

  /* Persist a draft still waiting on the debounce timer if the screen goes
     away (settings ↔ explorer screen switch, or app exit). */
  useEffect(
    () => () => {
      if (consoleDraftTimerRef.current !== null) clearTimeout(consoleDraftTimerRef.current)
      const pending = consoleDraftPendingRef.current
      if (pending !== null) {
        Effect.runFork(saveConsoleDraft(configStore, pending.connectionId, pending.text))
      }
    },
    [configStore]
  )

  /* `/` search: a ref-backed buffer so a whole chord can be typed and entered
     inside one frame without dropping keys (mirrors the command line). */
  const searchOpenRef = useRef(false)
  const searchBuffer = useRef("")
  const [, bumpSearch] = useState(0)

  /* Search and the finder are text surfaces, so each claims the keyboard while
     open: `:` and `?` are otherwise app-level shortcuts, and both are ordinary
     characters in a query. Claims are taken on open and released on close
     (rather than in an effect) because the open/close state lives in refs, not
     render state. */
  const textInput = useTextInput()

  /* Paste routes to whichever text surface is open. Console keeps newlines;
     finder/search/command fields collapse them to one line. Bracketed paste
     events and Ctrl+V share the same insertion path. */
  const clipboardCacheRef = useRef<string | null>(null)
  const activeTextSurface = (): "console" | "finder" | "search" | null =>
    consoleOpenRef.current ? "console" : finderOpenRef.current ? "finder" : searchOpenRef.current ? "search" : null
  const pasteIntoSurface = (
    surface: "console" | "finder" | "search",
    text: string,
    options: { readonly after?: boolean } = {}
  ): void => {
    if (surface === "console") {
      if (!consoleOpenRef.current) return
      applyConsoleEditor(
        pasteConsoleEditorText(consoleEditorRef.current, text.replace(/\0/g, ""), options)
      )
      return
    }
    const clean = text
      .replace(/\0/g, "")
      .replace(/[\r\n]+/g, "")
      .trim()
    if (clean === "") return
    if (surface === "finder") {
      if (!finderOpenRef.current) return
      finderQueryRef.current += clean
      setFinderQuery(finderQueryRef.current)
      setFinderCursor(0)
      return
    }
    if (!searchOpenRef.current) return
    searchBuffer.current += clean
    explorer.setSearch(searchBuffer.current)
    bumpSearch(v => v + 1)
  }
  const pasteClipboardInto = (
    surface: "console" | "finder" | "search",
    announce: boolean,
    options: { readonly after?: boolean } = {}
  ): void => {
    Effect.runFork(
      readSystemClipboardRaw.pipe(
        Effect.tap(text =>
          Effect.sync(() => {
            if (Option.isSome(text)) {
              clipboardCacheRef.current = text.value
              pasteIntoSurface(surface, text.value, options)
              return
            }
            /* An empty/unavailable system clipboard falls back to the last
               yank register, which also keeps Ctrl+V usable over SSH/headless. */
            const remembered = lastClipboardText()
            if (remembered !== null) pasteIntoSurface(surface, remembered, options)
            else if (announce) toasts.push("info", "clipboard is empty or unavailable")
          })
        ),
        Effect.catch(() =>
          Effect.sync(() => {
            const remembered = lastClipboardText()
            if (remembered !== null) pasteIntoSurface(surface, remembered, options)
            else if (announce) toasts.push("warning", "could not read system clipboard")
          })
        )
      )
    )
  }
  const refreshClipboardCache = (): void => {
    Effect.runFork(
      readSystemClipboardRaw.pipe(
        Effect.tap(text => Effect.sync(() => void (clipboardCacheRef.current = Option.getOrNull(text)))),
        Effect.catch(() => Effect.void)
      )
    )
  }
  usePaste(event => {
    if (dialog.dialog || router.helpOpen || commandLine.open) return
    const surface = activeTextSurface()
    if (surface === null) return
    event.preventDefault()
    pasteIntoSurface(surface, decodePasteBytes(event.bytes))
  })

  /* INSERT mode: the finder and `/` search each own the keyboard while open.
     The app dispatcher routes every key to the registered owner and never
     reaches a NORMAL binding, so a query can contain `:` `?` `/` `j` `k` —
     anything. */
  const handleTextKey = (e: RoutedKey): boolean => {
    const key = e.name

    if (consoleOpenRef.current) {
      const editor = consoleEditorRef.current
      /* Preserve the empty-console paste shortcut in INSERT mode: `p` pastes
         only when the buffer is empty; once there is SQL to write, `p` types
         normally. NORMAL/VISUAL use the modal paste/register bindings. */
      if (editor.mode === "insert" && consoleEditorText(editor) === "") {
        const typed = resolveTypedChar(e)
        if (
          typed === "p" &&
          e.ctrl !== true &&
          e.meta !== true &&
          e.option !== true
        ) {
          const remembered = lastClipboardText() ?? clipboardCacheRef.current
          if (remembered !== null && remembered !== "") {
            applyConsoleEditor(pasteConsoleEditorText(editor, remembered))
            return true
          }
          refreshClipboardCache()
        }
      }
      const result = pressConsoleEditorKey(editor, e)
      if (result.state !== editor) applyConsoleEditor(result.state)
      switch (result.action._tag) {
        case "run":
          runConsole()
          break
        case "close":
          closeConsole()
          break
        case "external-editor":
          editConsoleInEditor()
          break
        case "paste-clipboard":
          pasteClipboardInto("console", true)
          break
        case "paste-clipboard-pending":
          pasteClipboardInto("console", true, { after: result.action.after })
          break
        case "history":
          recallHistory(result.action.direction)
          break
        case "none":
          break
      }
      return true
    }

    if (finderOpenRef.current) {
      if (key === "\u001b" || key === "Escape" || key === "escape") {
        closeFinder()
        return true
      }
      if (key === "return" || key === "enter" || key === "\r") {
        jumpFinder()
        return true
      }
      if (key === "backspace") {
        finderBackspace()
        return true
      }
      if (e.ctrl === true && (key === "v" || key === "V")) {
        pasteClipboardInto("finder", true)
        return true
      }
      if (key === "down" || (e.ctrl === true && key === "n")) {
        finderMove(1)
        return true
      }
      if (key === "up" || (e.ctrl === true && key === "p")) {
        finderMove(-1)
        return true
      }
      const char = resolveTypedChar(e)
      if (char !== null) finderType(char)
      return true
    }

    if (searchOpenRef.current) {
      if (key === "return" || key === "enter" || key === "\r") {
        closeSearch(true)
        return true
      }
      if (key === "\u001b" || key === "Escape" || key === "escape") {
        closeSearch(false)
        return true
      }
      if (key === "backspace") {
        searchBackspace()
        return true
      }
      if (e.ctrl === true && (key === "v" || key === "V")) {
        pasteClipboardInto("search", true)
        return true
      }
      const char = resolveTypedChar(e)
      if (char !== null) searchType(char)
      return true
    }

    return false
  }

  /* A single claim for whichever surface is open; released as each one closes.
     The claim installs a trampoline rather than `handleTextKey` itself: a
     claim outlives the render that created it, and jumping the finder needs the
     *current* match list. Reading the newest closure through a ref gives the
     same always-latest semantics the runtime's useEffectEvent provides. */
  const releaseTextRef = useRef<(() => void) | null>(null)
  const liveTextKeyRef = useRef(handleTextKey)
  liveTextKeyRef.current = handleTextKey
  const claimText = (cause?: RoutedKey) => {
    releaseTextRef.current?.()
    releaseTextRef.current = textInput.claim(e => liveTextKeyRef.current(e), cause)
  }
  const releaseText = () => {
    releaseTextRef.current?.()
    releaseTextRef.current = null
  }

  const openConsole = (cause?: RoutedKey) => {
    if (!active || active.database.engine === "redis" || active.database.engine === "rabbitmq") {
      toasts.push("error", `no SQL connection open for the console`)
      return
    }
    const connectionId = active.connection.id
    consoleConnectionIdRef.current = connectionId
    consoleOpenRef.current = true
    setConsoleOpen(true)
    const cached = cachedConsoleDraft(configStore, connectionId)
    if (cached !== undefined) {
      applyConsoleEditor(consoleEditorFromText(cached), { persist: false })
    } else {
      applyConsoleEditor(EMPTY_CONSOLE_EDITOR, { persist: false })
      Effect.runFork(
        loadConsoleDraft(configStore, connectionId).pipe(
          Effect.tap(text =>
            Effect.sync(() => {
              /* If another edit already cached this connection's draft, it is
                 newer than the stored value — never overwrite it. */
              if (cachedConsoleDraft(configStore, connectionId) !== undefined) return
              cacheConsoleDraft(configStore, connectionId, text)
              const current = consoleEditorRef.current
              if (
                text !== "" &&
                consoleConnectionIdRef.current === connectionId &&
                consoleOpenRef.current &&
                consoleEditorText(current) === "" &&
                current.undo.length === 0 &&
                current.insertBase === null
              ) {
                applyConsoleEditor(consoleEditorFromText(text), { persist: false })
              }
            })
          )
        )
      )
    }
    consoleHistory.current = []
    consoleHistoryIndex.current = -1
    clipboardCacheRef.current = null
    refreshClipboardCache()
    claimText(cause)
    Effect.runFork(
      configStore
        .listQueryHistory(connectionId)
        .pipe(
          Effect.tap(entries =>
            Effect.sync(() => {
              consoleHistory.current = entries.map(entry => entry.sql)
            })
          ),
          Effect.catch(() => Effect.void)
        )
    )
  }

  const closeConsole = () => {
    flushConsoleDraft()
    consoleOpenRef.current = false
    releaseText()
    setConsoleOpen(false)
  }

  const runConsole = () => {
    const committed = commitConsoleEditor(consoleEditorRef.current)
    if (committed !== consoleEditorRef.current) applyConsoleEditor(committed)
    const sql = consoleEditorText(committed)
    if (sql.trim() === "") {
      toasts.push("info", "nothing to run")
      return
    }
    closeConsole()
    explorer.runQuery(sql)
  }

  const editConsoleInEditor = () => {
    if (editorBusyRef.current) return
    editorBusyRef.current = true
    const current = consoleEditorText(consoleEditorRef.current)
    editTextInEditor({
      renderer,
      label: "SQL console",
      filename: "query",
      extension: ".sql",
      content: current,
      callbacks: {
        notice: message => toasts.push("info", message),
        error: message => toasts.push("error", message),
        onSave: edited =>
          applyConsoleEditor(
            replaceConsoleEditorText(
              consoleEditorRef.current,
              stripEditorNewline(edited, consoleEditorText(consoleEditorRef.current))
            )
          ),
        done: () => {
          editorBusyRef.current = false
        },
      },
    })
  }

  /* Newest first, so Ctrl+P walks back in time and Ctrl+N returns toward the
     draft. The index resets when the console opens. */
  const recallHistory = (direction: -1 | 1) => {
    const history = consoleHistory.current
    if (history.length === 0) return
    let index = consoleHistoryIndex.current
    if (index === -1) {
      if (direction > 0) return
      index = 0
    } else {
      index = Math.max(0, Math.min(history.length - 1, index + (direction < 0 ? 1 : -1)))
    }
    consoleHistoryIndex.current = index
    applyConsoleEditor(replaceConsoleEditorText(consoleEditorRef.current, history[index]!))
  }

  const openSearch = (cause?: RoutedKey) => {
    searchOpenRef.current = true
    searchBuffer.current = ""
    claimText(cause)
    explorer.setSearch("")
    bumpSearch(v => v + 1)
  }
  const closeSearch = (commit: boolean) => {
    searchOpenRef.current = false
    releaseText()
    explorer.setSearch(commit ? searchBuffer.current : "")
    bumpSearch(v => v + 1)
  }
  const searchType = (character: string) => {
    searchBuffer.current += character
    explorer.setSearch(searchBuffer.current)
    bumpSearch(v => v + 1)
  }
  const searchBackspace = () => {
    searchBuffer.current = searchBuffer.current.slice(0, -1)
    explorer.setSearch(searchBuffer.current)
    bumpSearch(v => v + 1)
  }

  /* Finder (telescope-style jump). Space opens it; a chord can be typed in one
     frame so the buffer + open flag live in refs, echoed to state for the
     overlay. The index (projects / databases / tables) rebuilds from the config
     store each time it opens, so it always reflects the latest connections. */
  const finderOpenRef = useRef(false)
  const [finderOpen, setFinderOpen] = useState(false)
  const [finderQuery, setFinderQuery] = useState("")
  const finderQueryRef = useRef("")
  const [finderCursor, setFinderCursor] = useState(0)
  const [finderEntries, setFinderEntries] = useState<ReadonlyArray<FinderEntry>>([])
  const [finderLoading, setFinderLoading] = useState(false)
  const finderRequest = useRef(0)

  const openFinder = (cause?: RoutedKey) => {
    const request = ++finderRequest.current
    finderOpenRef.current = true
    claimText(cause)
    setFinderOpen(true)
    finderQueryRef.current = ""
    setFinderQuery("")
    setFinderCursor(0)
    setFinderEntries([])
    setFinderLoading(true)
    /* The index is one Effect whose every failure already folds to an empty
       universe, so this fork only routes the outcome into current-request
       state — one jump, no promise chain. */
    Effect.runFork(
      Effect.gen(function* () {
        const entries = yield* buildFinderIndex(configStore, active ? active.database : null, explorer.tables)
        if (finderRequest.current !== request) return
        setFinderEntries(entries)
        setFinderLoading(false)
      })
    )
  }

  const closeFinder = () => {
    finderRequest.current++
    finderOpenRef.current = false
    releaseText()
    setFinderOpen(false)
    finderQueryRef.current = ""
    setFinderQuery("")
    setFinderCursor(0)
    setFinderEntries([])
    setFinderLoading(false)
  }
  const finderType = (character: string) => {
    finderQueryRef.current += character
    setFinderQuery(finderQueryRef.current)
    setFinderCursor(0)
  }
  const finderBackspace = () => {
    finderQueryRef.current = finderQueryRef.current.slice(0, -1)
    setFinderQuery(finderQueryRef.current)
    setFinderCursor(0)
  }
  const finderMove = (delta: -1 | 1) => {
    setFinderCursor(current => Math.min(Math.max(0, finderMatches.length - 1), current + delta))
  }

  const finderMatches = useMemo(() => {
    /* Empty query lists everything (tables first, then databases, then
       projects); a query fuzzy-ranks every matching entry. */
    const rank = { project: 0, db: 1, table: 2 } as const
    const scored: Array<{ entry: FinderEntry; score: number }> = []
    for (const entry of finderEntries) {
      const match = fuzzyMatch(finderQuery, entry.label)
      if (!match) continue
      scored.push({ entry, score: match.score })
    }
    scored.sort(
      (a, b) =>
        b.score - a.score || rank[b.entry.kind] - rank[a.entry.kind] || a.entry.label.localeCompare(b.entry.label)
    )
    return scored.slice(0, 10).map(result => result.entry)
  }, [finderEntries, finderQuery])

  const jumpFinder = () => {
    const entry = finderMatches[finderCursor]
    if (!entry) return
    closeFinder()
    if (entry.kind === "table") {
      explorer.openTable(entry.label)
      setFocus("table")
      return
    }
    if (entry.kind === "db") {
      if (entry.projectId && entry.connectionId) {
        /* The finder is a shortcut to content, not to the sidebar row that
           happens to host the connection. Once the jump connects, focus the
           data pane so `j`/`k` immediately navigate the table or keyspace. */
        explorer.jumpToConnection(entry.projectId, entry.connectionId, "table")
      } else {
        toasts.push("info", `database "${entry.label}" has no connection — add one from settings`)
      }
      return
    }
    const index = explorer.sidebar.items.findIndex(node => node.kind === "project" && node.refId === entry.projectId)
    if (index >= 0) explorer.sidebar.open(index)
    setSidebarVisible(true)
    setFocus("sidebar")
  }

  /* Explorer-scoped `:` commands. Registered once via the command bus; the
     closures read live explorer state on demand. */
  useCommand({
    id: "explorer:open-table",
    help: ":e <table> — open a table",
    match: text => /^e\s+\S+/.test(text.trim()),
    run: text => {
      const name = text.trim().split(/\s+/)[1] ?? ""
      explorer.openTable(name)
    },
  })
  /* One reload path for `:refresh` and its `r` keybinding. Redis reopens the
     current key (or keyspace page); SQL reopens the table from the first page.
     A reload is also the only way to see rows another client changed. */
  const refreshCurrent = () => {
    if (explorer.redisView?.kind === "key") explorer.openRedisKey(explorer.redisView.key)
    else if (explorer.tableName) explorer.openTable(explorer.tableName)
    else toasts.push("info", "no table open to refresh")
  }
  useCommand({
    id: "explorer:refresh",
    help: ":refresh — reload the current table (r)",
    match: text => text.trim() === "refresh",
    run: refreshCurrent,
  })
  useCommand({
    id: "explorer:redis-command",
    help: ":redis <command> — run a Redis command",
    match: text => /^redis\s+\S+/i.test(text.trim()),
    run: text => {
      const line = text.trim().replace(/^redis\s+/i, "")
      explorer.runRedisCommand(line, openTextViewer)
    },
  })
  useCommand({
    id: "explorer:connect",
    help: ":connect <db> — switch to a database",
    match: text => /^connect\s+\S+/.test(text.trim()),
    run: text => {
      const name = text.trim().split(/\s+/)[1] ?? ""
      const items = explorer.sidebar.items
      const index = items.findIndex(
        node =>
          node.kind === "connection" &&
          (node.label === name || node.database?.name === name || node.connection?.id === name)
      )
      if (index < 0) {
        toasts.push("error", `no database named "${name}"`)
        return
      }
      explorer.selectActive(index)
    },
  })

  const exportCurrent = (format: ExportFormat, target?: string) => {
    if (!active || !tableName) {
      toasts.push("error", "no table or result open to export")
      return
    }
    if (active.database.engine === "redis" || active.database.engine === "rabbitmq") {
      toasts.push("error", `exporting is not supported on a ${active.database.engine} connection`)
      return
    }
    const columns =
      tableInfo?.columns ?? explorer.table.columns.map(column => ({ name: column.name }))
    const rows = explorer.table.sortedRows
    if (rows.length === 0) {
      toasts.push("info", "no rows to export")
      return
    }
    const path = target ?? join(process.cwd(), `${tableName}.${exportExtension(format)}`)
    try {
      writeFileSync(
        path,
        formatExport(format, { engine: active.database.engine, table: tableName, columns, rows }),
        "utf8"
      )
      toasts.push("success", `exported ${rows.length} row${rows.length === 1 ? "" : "s"} to ${path}`)
    } catch (cause) {
      toasts.push("error", `export failed: ${describeError(cause)}`)
    }
  }

  /* Copy the current selection (or cursor row) in a data format. The existing
     `y` yank copies a Markdown table; these are the machine-readable variants. */
  const copyRowsAs = (format: ExportFormat) => {
    if (!active || !tableName) {
      toasts.push("error", "no table open to copy from")
      return
    }
    const columns =
      tableInfo?.columns ?? explorer.table.columns.map(column => ({ name: column.name }))
    const selection = Option.getOrNull(vim.selection)
    const rows = selection
      ? explorer.table.sortedRows.slice(selectionRange(selection).start, selectionRange(selection).end + 1)
      : [explorer.table.sortedRows[vim.cursor]].filter((row): row is Record<string, unknown> => row !== undefined)
    if (rows.length === 0) {
      toasts.push("info", "no rows to copy")
      return
    }
    const text = formatExport(format, { engine: active.database.engine, table: tableName, columns, rows })
    Effect.runFork(
      Effect.gen(function* () {
        const result = yield* writeSystemClipboard(text, renderer)
        if (result.ok) toasts.push("info", `copied ${rows.length} row${rows.length === 1 ? "" : "s"} as ${format}`)
        else toasts.push("error", "could not write to the clipboard")
      })
    )
  }

  const importCsvFile = (path: string) => {
    if (!active || !tableName) {
      toasts.push("error", "open a table before importing")
      return
    }
    if (explorer.readOnly) {
      toasts.push("error", "read-only connection — importing is disabled")
      return
    }
    if (active.database.engine === "redis" || active.database.engine === "rabbitmq") {
      toasts.push("error", `importing is not supported on a ${active.database.engine} connection`)
      return
    }
    if (!tableInfo) {
      toasts.push("error", `no schema info for ${tableName}`)
      return
    }
    let text: string
    try {
      text = readFileSync(path, "utf8")
    } catch (cause) {
      toasts.push("error", `could not read ${path}: ${describeError(cause)}`)
      return
    }
    const parsed = parseCsv(text)
    if (!parsed || parsed.rows.length === 0) {
      toasts.push("error", `${path} has no data rows`)
      return
    }
    const known = new Set(tableInfo.columns.map(column => column.name))
    const unknown = parsed.columns.filter(column => !known.has(column))
    if (unknown.length > 0) {
      toasts.push("error", `unknown column${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}`)
      return
    }
    const sql = insertStatement(active.database.engine, tableName, parsed.columns)
    const statements = parsed.rows.map(row => ({
      sql,
      params: parsed.columns.map(column => (row[column] === "" ? null : row[column])),
    }))
    explorer.insertRows(statements)
  }

  const showLogs = () => {
    try {
      const text = readFileSync(defaultLogPath(), "utf8").trim()
      openTextViewer("error log", text === "" ? "the error log is empty" : text)
    } catch {
      toasts.push("info", "no error log yet")
    }
  }

  const showHistory = () => {
    if (!active) {
      toasts.push("error", "no connection open")
      return
    }
    const connectionId = active.connection.id
    Effect.runFork(
      configStore.listQueryHistory(connectionId).pipe(
        Effect.tap(entries =>
          Effect.sync(() =>
            openTextViewer(
              `query history · ${active.database.name}`,
              entries.length === 0
                ? "no queries yet"
                : entries.map((entry, index) => `${index + 1}. ${entry.sql}`).join("\n\n")
            )
          )
        ),
        Effect.catch(cause => Effect.sync(() => toasts.push("error", describeError(cause))))
      )
    )
  }

  useCommand({
    id: "explorer:export",
    help: ":export csv|tsv|json|insert [file] — write the current rows",
    match: text => /^export\b/i.test(text.trim()),
    run: text => {
      const parts = text.trim().split(/\s+/)
      const format = (parts[1] ?? "").toLowerCase() as ExportFormat
      if (!EXPORT_FORMATS.includes(format)) {
        toasts.push("error", "usage: :export csv|tsv|json|insert [file]")
        return
      }
      exportCurrent(format, parts[2])
    },
  })

  useCommand({
    id: "explorer:import",
    help: ":import <file.csv> — insert CSV rows into the open table",
    match: text => /^import\b/i.test(text.trim()),
    run: text => {
      const parts = text.trim().split(/\s+/)
      const path = parts[1]?.toLowerCase() === "csv" ? parts[2] : parts[1]
      if (!path) {
        toasts.push("error", "usage: :import <file.csv>")
        return
      }
      importCsvFile(path)
    },
  })

  useCommand({
    id: "explorer:copy-as",
    help: ":copy csv|tsv|json|insert — copy selection as data",
    match: text => /^(copy|yank)\b/i.test(text.trim()),
    run: text => {
      const format = (text.trim().split(/\s+/)[1] ?? "").toLowerCase() as ExportFormat
      if (!EXPORT_FORMATS.includes(format)) {
        toasts.push("error", "usage: :copy csv|tsv|json|insert")
        return
      }
      copyRowsAs(format)
    },
  })

  useCommand({
    id: "explorer:logs",
    help: ":logs — show the error log",
    match: text => text.trim() === "logs",
    run: showLogs,
  })

  useCommand({
    id: "explorer:history",
    help: ":history — show this connection's query history",
    match: text => text.trim() === "history",
    run: showHistory,
  })

  useCommand({
    id: "explorer:pagesize",
    help: ":pagesize <n> — rows per page (10–5000)",
    match: text => /^pagesize\b/i.test(text.trim()),
    run: text => {
      const raw = text.trim().split(/\s+/)[1]
      const size = raw === undefined ? Number.NaN : Number(raw)
      if (!Number.isFinite(size) || size < 10 || size > 5000) {
        toasts.push("error", "usage: :pagesize <10–5000>")
        return
      }
      explorer.setPageSize(size)
      toasts.push("info", `page size ${Math.floor(size)}`)
    },
  })

  const editRedisCurrent = () => {
    const view = explorer.redisView
    const info = explorer.redisInfo
    const row = explorer.table.sortedRows[vim.cursor]
    if (!active || !view) {
      toasts.push("error", "no Redis value open to edit")
      return
    }

    if (view.kind === "keys") {
      const key = typeof row?.key === "string" ? row.key : null
      if (!key) {
        toasts.push("info", "no keys to rename")
        return
      }
      editorBusyRef.current = true
      editTextInEditor({
        renderer,
        label: `key "${key}"`,
        filename: `key-${key}`,
        content: key,
        callbacks: {
          notice: message => toasts.push("info", message),
          error: message => toasts.push("error", message),
          onSave: edited => {
            const next = stripEditorNewline(edited, key)
            if (next.trim() === "") {
              toasts.push("error", "key name cannot be empty")
              return
            }
            if (next === key) {
              toasts.push("info", "no changes to save")
              return
            }
            explorer.renameRedisKey(key, next)
          },
          done: () => {
            editorBusyRef.current = false
          },
        },
      })
      return
    }

    if (!info) {
      toasts.push("error", "no Redis value open to edit")
      return
    }

    const isJson = info.type === "ReJSON-RL" || info.type === "json"
    if (info.type === "string" || isJson) {
      editorBusyRef.current = true
      explorer.readRedisText(
        text => {
          editTextInEditor({
            renderer,
            label: info.key,
            filename: info.key,
            extension: isJson ? ".json" : ".txt",
            watch: true,
            content: text,
            callbacks: {
              notice: message => toasts.push("info", message),
              error: message => toasts.push("error", message),
              onSave: edited => {
                const value = stripEditorNewline(edited, text)
                if (isJson) {
                  const trimmed = value.trim()

                  const validated = parseJson(trimmed)
                  if (Result.isFailure(validated)) {
                    toasts.push("error", `invalid JSON: ${describeError(validated.failure)}`)
                    return
                  }

                  if (trimmed === text) {
                    return
                  }
                  explorer.saveRedisText(trimmed)
                  return
                }
                if (value === text) {
                  return
                }
                explorer.saveRedisText(value)
              },
              done: () => {
                editorBusyRef.current = false
              },
            },
          })
        },
        () => {
          editorBusyRef.current = false
        }
      )
      return
    }

    const shape = redisRowShape(info.type)
    if (!shape) {
      toasts.push("info", `editing ${info.type} values is not supported`)
      return
    }
    if (!row) {
      toasts.push("info", "no rows to edit")
      return
    }
    editorBusyRef.current = true
    editTextInEditor({
      renderer,
      label: info.key,
      filename: info.key,
      content: serializeRedisRow(shape.columns, row),
      callbacks: {
        notice: message => toasts.push("info", message),
        error: message => toasts.push("error", message),
        onSave: edited => {
          const parsed = parseRedisRow(edited, shape.columns, shape.primaryKey, row)
          if (!parsed.ok) {
            toasts.push("error", parsed.error)
            return
          }
          if (parsed.updates.length === 0) {
            toasts.push("info", "no changes to save")
            return
          }
          explorer.saveRedisRow(row, parsed.updates)
        },
        done: () => {
          editorBusyRef.current = false
        },
      },
    })
  }

  const createRedisKey = () => {
    if (!active || active.database.engine !== "redis") {
      toasts.push("error", "not on a Redis connection")
      return
    }
    if (explorer.redisView?.kind !== "keys") {
      toasts.push("info", "return to the Redis keyspace to create a key")
      return
    }
    if (editorBusyRef.current) return
    editorBusyRef.current = true
    editTextInEditor({
      renderer,
      label: "New Redis key",
      filename: "redis-key",
      extension: ".json",
      content: REDIS_KEY_TEMPLATE,
      callbacks: {
        notice: message => toasts.push("info", message),
        error: message => toasts.push("error", message),
        onSave: edited => {
          const parsed = parseRedisKeyDraft(edited)
          if (!parsed.ok) {
            toasts.push("error", parsed.error)
            return
          }
          explorer.createRedisKey(parsed.draft)
        },
        done: () => {
          editorBusyRef.current = false
        },
      },
    })
  }

  const editRedisTtl = () => {
    if (!active || active.database.engine !== "redis") {
      toasts.push("error", "not on a Redis connection")
      return
    }
    const view = explorer.redisView
    const row = explorer.table.sortedRows[vim.cursor]
    const key =
      view?.kind === "key"
        ? (explorer.redisInfo?.key ?? explorer.tableName)
        : typeof row?.key === "string"
          ? row.key
          : null
    if (!key) {
      toasts.push("info", "no key selected")
      return
    }
    const current = view?.kind === "key" ? (explorer.redisInfo?.ttl ?? -1) : Number(row?.ttlSeconds ?? -1)
    if (editorBusyRef.current) return
    editorBusyRef.current = true
    editTextInEditor({
      renderer,
      label: `ttl ${key}`,
      filename: "redis-ttl",
      extension: ".txt",
      content: `${current}\n`,
      callbacks: {
        notice: message => toasts.push("info", message),
        error: message => toasts.push("error", message),
        onSave: edited => {
          const parsed = parseRedisTtl(edited)
          if (!parsed.ok) {
            toasts.push("error", parsed.error)
            return
          }
          explorer.setRedisTtl(key, parsed.ttl)
        },
        done: () => {
          editorBusyRef.current = false
        },
      },
    })
  }

  const editCurrentRow = () => {
    if (!tableName || !active) {
      toasts.push("error", "no table open to edit")
      return
    }
    if (editorBusyRef.current) return
    if (active.database.engine === "redis") {
      editRedisCurrent()
      return
    }
    if (!tableInfo || tableInfo.primaryKey.length === 0) {
      toasts.push("error", `table ${tableName} has no primary key — can't edit rows`)
      return
    }
    const row = explorer.table.sortedRows[vim.cursor]
    if (!row) {
      toasts.push("info", "no rows to edit")
      return
    }
    editorBusyRef.current = true
    editRowInEditor({
      renderer,
      tableName,
      columns: tableInfo.columns,
      primaryKey: tableInfo.primaryKey,
      row,
      callbacks: {
        notice: message => toasts.push("info", message),
        error: message => toasts.push("error", message),
        onChanges: updates => void explorer.saveRow(row, updates),
        done: () => {
          editorBusyRef.current = false
        },
      },
    })
  }

  /* `o` blank insert, `O` duplicate: both reuse the row editor's field format.
     Read-only is refused before the editor opens, so no keystrokes are spent
     on a write that cannot land. */
  const insertCurrentRow = (duplicate: boolean) => {
    if (!tableName || !active) {
      toasts.push("error", "no table open to insert into")
      return
    }
    if (explorer.readOnly) {
      toasts.push("error", "read-only connection — inserting rows is disabled")
      return
    }
    if (active.database.engine === "redis" || active.database.engine === "rabbitmq") {
      toasts.push("error", `inserting rows is not supported on a ${active.database.engine} connection`)
      return
    }
    if (!tableInfo) {
      toasts.push("error", `no schema info for ${tableName}`)
      return
    }
    if (editorBusyRef.current) return
    const row = explorer.table.sortedRows[vim.cursor]
    if (duplicate && !row) {
      toasts.push("info", "no row to duplicate")
      return
    }
    editorBusyRef.current = true
    insertRowInEditor({
      renderer,
      engine: active.database.engine,
      tableName,
      columns: tableInfo.columns,
      primaryKey: tableInfo.primaryKey,
      source: duplicate ? row : undefined,
      callbacks: {
        notice: message => toasts.push("info", message),
        error: message => toasts.push("error", message),
        onInsert: statement => explorer.insertRow(statement),
        done: () => {
          editorBusyRef.current = false
        },
      },
    })
  }

  /* `]` / `[` sort the next/previous column. Pressing the same direction while
     that column is already the active sort cycles asc → desc → off; pressing
     the opposite direction moves the sort to the previous/next column. The
     last index survives an "off" cycle so the next press advances instead of
     starting over at the first column. */
  const lastSortIndexRef = useRef(-1)
  const lastSortDirectionRef = useRef<-1 | 0 | 1>(0)
  const cycleSort = (direction: -1 | 1) => {
    const columns = explorer.table.columns
    if (columns.length === 0) {
      toasts.push("info", "no columns to sort")
      return
    }
    const activeIndex = Math.min(Math.max(explorer.activeColumn, 0), columns.length - 1)
    const current = explorer.table.sort
    const currentIndex = current ? columns.findIndex(column => column.name === current.column) : -1

    /* Same key on the column it already sorted: walk asc → desc → off. */
    if (current && currentIndex === activeIndex && lastSortDirectionRef.current === direction) {
      explorer.table.sortBy(current.column)
      return
    }

    let target: number
    if (currentIndex >= 0 && currentIndex !== activeIndex) {
      target = (activeIndex + direction + columns.length) % columns.length
    } else if (lastSortIndexRef.current >= 0) {
      target = (lastSortIndexRef.current + direction + columns.length) % columns.length
    } else {
      target = direction === 1 ? 0 : columns.length - 1
    }

    lastSortDirectionRef.current = direction
    lastSortIndexRef.current = target
    explorer.setActiveColumn(target)
    explorer.table.sortBy(columns[target]!.name)
  }

  /* `V` opens a linewise row selection anchored on the cursor; a table with no
     rows has nothing to select, which is said out loud rather than looking like
     a dead key. */
  const enterVisualMode = () => {
    if (!active || explorer.table.sortedRows.length === 0) {
      toasts.push("info", "no rows to select")
      return
    }
    vim.pressKey("V")
  }

  /* Vim yank: every row the open visual selection spans. The text is the row
     editor's `column: value` pairs with the comment header dropped, so it
     pastes back as data rather than as instructions. */
  const copyRows = () => {
    if (!tableName || !active) {
      toasts.push("error", "no table open to copy from")
      return
    }
    const columns =
      tableInfo?.columns ??
      explorer.table.columns.map(column => ({ name: column.name, type: column.type ?? "text", nullable: true }))
    const yank = yankRows(columns, explorer.table.sortedRows, vim.cursor, vim.selection)
    if (!yank) {
      toasts.push("error", columns.length > 0 ? "no rows to copy" : `table ${tableName} has no columns to copy`)
      return
    }
    const { text, count } = yank
    Effect.runFork(
      Effect.gen(function* () {
        const result = yield* writeSystemClipboard(text, renderer)
        if (result.ok) {
          toasts.push("info", `copied ${count} row${count === 1 ? "" : "s"} to the clipboard`)
        } else {
          toasts.push("error", "could not write to the clipboard")
        }
      })
    )
  }

  /* Shared clipboard write for single values, whole rows, and viewer text.
     The toast names the thing copied so a yank from an overlay is visible
     even though the table behind it stays open. */
  const copyText = (text: string, message: string) => {
    Effect.runFork(
      Effect.gen(function* () {
        const result = yield* writeSystemClipboard(text, renderer)
        if (result.ok) toasts.push("info", message)
        else toasts.push("error", "could not write to the clipboard")
      })
    )
  }

  /* `y` in the row preview (and cell viewer) copies the active field's full
     value, not the display-truncated cell. NULL copies as an empty string. */
  const copyActiveCell = () => {
    if (!viewerRow || !viewerColumn) {
      toasts.push("info", "no field to copy")
      return
    }
    const value = viewerRow[viewerColumn]
    const text = value === null || value === undefined ? "" : formatCell(value)
    copyText(text, `copied ${viewerColumn} to the clipboard`)
  }

  /* `Y` in the row preview copies the whole row as the same padded Markdown
     table `y` uses for visual selections on the grid. */
  const copyPreviewRow = () => {
    if (!previewRow) {
      toasts.push("info", "no row to copy")
      return
    }
    const columns =
      tableInfo?.columns ??
      explorer.table.columns.map(column => ({ name: column.name, type: column.type ?? "text", nullable: true }))
    const yank = yankRows(columns, [previewRow], 0, Option.none())
    if (!yank) {
      toasts.push("info", "no row to copy")
      return
    }
    copyText(yank.text, `copied row ${vim.cursor + 1} to the clipboard`)
  }

  /* `y` in the schema/text viewer copies the document (DDL for a schema,
     or the command/log/history text) in full. */
  const copyTextViewer = () => {
    if (!textViewer) return
    if (textViewer.kind === "schema") {
      if (!tableInfo) {
        toasts.push("info", "no schema to copy")
        return
      }
      const text = tableInfo.ddl ?? JSON.stringify(tableInfo, null, 2)
      copyText(text, tableInfo.ddl ? "copied DDL to the clipboard" : "copied schema to the clipboard")
      return
    }
    copyText(textViewer.text, "copied viewer text to the clipboard")
  }

  /* `y` in a Redis string/JSON or stream panel copies the whole value, not
     just the wrapped rows currently on screen. */
  const copyRedisCustomView = () => {
    if (!explorer.redisPage) {
      toasts.push("info", "no value to copy")
      return
    }
    if (redisTextMode) {
      copyText(explorer.redisPage.text ?? "", "copied Redis value to the clipboard")
      return
    }
    if (redisStreamMode) {
      copyText(JSON.stringify(explorer.redisPage.entries ?? [], null, 2), "copied stream entries to the clipboard")
      return
    }
    toasts.push("info", "no value to copy")
  }

  const deleteRedisKeyRow = () => {
    const row = explorer.table.sortedRows[vim.cursor]
    const key = row && typeof row.key === "string" ? row.key : null
    if (!key) {
      toasts.push("info", "no key to delete")
      return
    }
    void dialog
      .confirm({
        title: `Delete key "${key}"?`,
        body: `This removes "${key}" and all of its data from Redis. This cannot be undone.`,
        okLabel: "delete key",
        danger: true,
      })
      .then(ok => {
        if (ok) {
          explorer.deleteRedisKeyByName(key)
        }
      })
  }

  /* Vim-style delete. In NORMAL mode `dd` deletes the cursor row; in VISUAL
     mode `d` deletes the entire selection. Both confirm before touching data. */
  const deleteRows = () => {
    if (!active) {
      toasts.push("error", "no connection open to delete from")
      return
    }
    const keyspace = explorer.redisView?.kind === "keys"
    if (vimMode === "visual" && vim.selection) {
      const sel = Option.getOrNull(vim.selection)
      if (!sel) {
        toasts.push("info", "no selection to delete")
        return
      }
      const range = selectionRange(sel)
      const rows = explorer.table.sortedRows.slice(range.start, range.end + 1)
      if (rows.length === 0) {
        toasts.push("info", "no rows to delete")
        return
      }
      const count = rows.length
      const sample = explorer.table.sortedRows[range.start]
      const preview = sample ? formatCell(keyspace ? sample.key : (Object.values(sample)[0] ?? "")) : "row"
      const noun = keyspace ? "key" : "row"
      const plural = `${noun}${count === 1 ? "" : "s"}`
      void dialog
        .confirm({
          title: `Delete ${count} ${plural}?`,
          body: keyspace
            ? `This removes ${count} ${plural} and all of ${count === 1 ? "its" : "their"} data from Redis. The first key is "${preview}". This cannot be undone.`
            : `This removes ${count} ${plural} from ${tableName ?? "the table"}. The first row starts with "${preview}". This cannot be undone.`,
          okLabel: `delete ${count} ${plural}`,
          danger: true,
        })
        .then(ok => {
          if (ok) explorer.deleteRows(rows)
        })
      return
    }
    if (keyspace) {
      deleteRedisKeyRow()
      return
    }
    const row = explorer.table.sortedRows[vim.cursor]
    if (!row) {
      toasts.push("info", "no row to delete")
      return
    }
    const sample = formatCell(Object.values(row)[0] ?? "")
    void dialog
      .confirm({
        title: "Delete this row?",
        body: `This removes the row from ${tableName ?? "the table"}. The row starts with "${sample}". This cannot be undone.`,
        okLabel: "delete row",
        danger: true,
      })
      .then(ok => {
        if (ok) explorer.deleteRows([row])
      })
  }

  const hints = useMemo(() => {
    /* While a selection is open those are the only live keys, so the hints name
       them and nothing else — the normal bindings are inert until it closes. */
    if (vimMode === "visual") {
      return [
        "y copy",
        "d delete",
        explorer.redisView?.kind === "keys" ? "i rename key" : "i edit row",
        "Enter preview",
        "j/k extend",
        "gg/G ends",
        "Esc cancel",
      ]
    }

    /* Paging leads the hint list. Hints get a third of the strip, so one buried
       at the end of ten others is never seen — and paging is the one action a
       user cannot discover from the data on screen. */
    const paging: string[] = []
    if (explorer.hasNextPage) paging.push("^f next page")
    if (explorer.hasPrevPage) paging.push("^b prev page")

    /* A pending update outranks the trailing hints: it names its own command,
       so it stays discoverable after the toast expires. */
    const pending: string[] = update.phase === "available" && update.release ? [`${update.release.tag} :upgrade`] : []

    if (focus === "table" && redisCustomView) {
      return [
        ...paging,
        ...pending,
        "j/k scroll",
        "g/G ends",
        ...(redisTextMode ? ["i edit value"] : []),
        "y copy",
        "r refresh",
        "T ttl",
        "Esc keys",
        "s settings",
        "space jump",
        "1/2 panes",
        "q quit",
      ]
    }
    if (focus === "table" && explorer.redisView?.kind === "keys") {
      return [
        ...paging,
        ...pending,
        "a new key",
        "T ttl",
        "r refresh",
        "Enter open key",
        "i rename key",
        "dd delete key",
        "j/k move",
        "V select",
        "s settings",
        "space jump",
        "1/2 panes",
        "q quit",
      ]
    }
    if (focus === "table" && explorer.redisView?.kind === "key") {
      return [
        ...paging,
        ...pending,
        "T ttl",
        "r refresh",
        "Enter preview",
        "i edit row",
        "dd delete row",
        "e full value",
        "j/k move",
        "h/l cols",
        "Esc keys",
        "s settings",
        "space jump",
        "1/2 panes",
        "q quit",
      ]
    }
    if (focus === "sidebar") {
      return [
        ...paging,
        ...pending,
        "r refresh",
        "s settings",
        "j/k move",
        "Enter open",
        "space jump",
        "1/2 panes",
        "q quit",
        "? help",
      ]
    }
    if (explorer.search.trim())
      return [...paging, "r refresh", `${explorer.searchCount} matches`, "n/N jump", "Esc clear"]
    return [
      ...paging,
      ...pending,
      "s settings",
      "Enter preview",
      "o new row",
      "O duplicate",
      "dd delete row",
      "D schema",
      "r refresh",
      "i edit row",
      "]/[ sort",
      "Q sql",
      "V select rows",
      "e full value",
      "j/k move",
      "h/l cols",
      "space jump",
      "gg/G jump",
      "/ search",
      "1/2 panes",
      "q quit",
      "? help",
    ]
  }, [
    focus,
    explorer.search,
    explorer.searchCount,
    explorer.hasNextPage,
    explorer.hasPrevPage,
    redisCustomView,
    redisTextMode,
    explorer.redisView,
    vimMode,
    update.phase,
    update.release,
  ])

  /* The open visual-mode span, normalized, for both the highlighted band and
     the status count. Recomputed from the cursor's selection on every render,
     so it can never drift from the row window it indexes. */
  const selection = Option.getOrNull(vim.selection)
  const selectedRange = selection ? selectionRange(selection) : null
  const selectedCount = selectedRange ? selectedRange.end - selectedRange.start + 1 : undefined

  /* The row the preview is showing. Derived, never captured: the panel and the
     grid therefore cannot disagree about which row is open, and a reload that
     shortens the table under it closes the panel instead of stranding it on a
     row that no longer exists. */
  const previewRow = tableName ? (explorer.table.sortedRows[vim.cursor] ?? null) : null

  /* Rows left for values once the panel's own chrome (title, gap, hint strip,
     the shadow ring's padding) is paid for. */
  const previewMaxRows = Math.max(1, height - 8)

  /* The active cell the `e` viewer shows: cursor row, column cursor. Clamped
     like the grid's own `activeColumn` so the two can never disagree. */
  const viewerColumn =
    explorer.table.columns[Math.min(explorer.activeColumn, Math.max(explorer.table.columns.length - 1, 0))]?.name ??
    explorer.table.columns[0]?.name ??
    null
  const viewerRow = previewRow
  const viewerValue = viewerRow && viewerColumn ? formatCell(viewerRow[viewerColumn]) : null
  const viewerNeedsExpansion =
    viewerValue !== null &&
    (viewerValue.includes("\n") || viewerValue.length > (explorer.table.widths[viewerColumn!] ?? 4) + 2)

  /* Rows the viewer may spend on wrapped value lines: title, gap, optional
     scroll position, gap, and hint strip all come out of the terminal first. */
  const viewerMaxRows = Math.max(4, Math.min(height - 10, 16))

  const textViewerMaxRows = Math.max(4, Math.min(height - 10, 24))
  const viewerWidth = textViewerWidth(dataWidth)
  const viewerTextWidth = textViewerTextWidth(viewerWidth)
  const cellWidth = Math.max(24, Math.min(CELL_VIEWER_WIDTH, dataWidth - 2))
  const cellTextWidth = Math.max(1, cellWidth - 4)
  const openTextViewer = (title: string, text: string) => {
    setTextViewer({ kind: "text", title, text })
    setTextViewerOffset(0)
    /* Overlays are mutually exclusive: a preview (or cell viewer) left open
       underneath would peek out around the narrower schema card and read as
       "the DDL popup opened a second modal". */
    setPreviewOpen(false)
    setViewerOpen(false)
  }
  const textViewerLines = (): number => {
    if (!textViewer) return 0
    if (textViewer.kind === "schema") {
      return tableInfo ? schemaViewerRowCount(tableInfo, viewerTextWidth) : 0
    }
    return wrapText(textViewer.text, viewerTextWidth).length
  }
  const scrollTextViewer = (delta: number) => {
    setTextViewerOffset(current =>
      Math.max(0, Math.min(Math.max(0, textViewerLines() - textViewerMaxRows), current + delta))
    )
  }
  const jumpTextViewer = (where: "first" | "last") => {
    setTextViewerOffset(where === "first" ? 0 : Math.max(0, textViewerLines() - textViewerMaxRows))
  }
  const openSchema = () => {
    if (!tableInfo) {
      toasts.push("info", "no schema loaded for this table")
      return
    }
    setTextViewer({ kind: "schema" })
    setTextViewerOffset(0)
    setPreviewOpen(false)
    setViewerOpen(false)
  }
  useCommand({
    id: "explorer:schema",
    help: ":schema — show the current table's schema (D)",
    match: text => {
      const command = text.trim().toLowerCase()
      return command === "schema" || command === "ddl"
    },
    run: openSchema,
  })

  const openViewer = () => {
    if (!viewerRow || !viewerColumn || !viewerNeedsExpansion) return
    setViewerOffset(0)
    setViewerOpen(true)
  }

  const scrollViewer = (delta: number) => {
    if (viewerValue === null) return
    const lines = wrapText(viewerValue, cellTextWidth).length
    setViewerOffset(current => Math.max(0, Math.min(lines - viewerMaxRows, current + delta)))
  }

  const jumpViewer = (where: "first" | "last") => {
    if (viewerValue === null) return
    if (where === "first") {
      setViewerOffset(0)
      return
    }
    const lines = wrapText(viewerValue, cellTextWidth).length
    setViewerOffset(Math.max(0, lines - viewerMaxRows))
  }

  /* Push the story to the shell's status bar. The database is the connection:
     one name, its engine alongside. */
  const { setStatus } = session
  useEffect(() => {
    if (active?.database.engine === "rabbitmq") return
    setStatus({
      /* Finder and `/` search are text fields: while one is open the session is
         in INSERT mode regardless of the vim mode behind it. The SQL console
         has its own modal state (INSERT/NORMAL/VISUAL). */
      mode: consoleOpen ? consoleEditor.mode : textInput.active ? "insert" : vimMode,
      engine: active?.database.engine,
      database: active?.database.name,
      table: tableName ?? undefined,
      rows: explorer.table.sortedRows.length,
      total: explorer.total ?? undefined,
      selected: selectedCount,
      /* Only meaningful when the table is actually paged; a single page of rows
         should just say "200 rows" as before. */
      rowStart: explorer.total !== null && explorer.total > explorer.pageSize ? explorer.offset + 1 : undefined,
      lastQueryMs: explorer.lastQueryMs ?? undefined,
      readOnly: explorer.readOnly,
      hints,
    })
  }, [
    setStatus,
    consoleOpen,
    consoleEditor.mode,
    vimMode,
    selectedCount,
    active,
    tableName,
    explorer.table.sortedRows.length,
    explorer.total,
    explorer.offset,
    explorer.pageSize,
    explorer.lastQueryMs,
    explorer.readOnly,
    hints,
  ])

  useKeyboard(e => {
    /* NORMAL mode only. `route` hands the key to the INSERT-mode owner when
       one exists (the finder, `/` search) and says so; there is nothing to bind
       in that case. */
    if (textInput.route(e)) return
    if (router.helpOpen || commandLine.open) return
    const key = normalModeKey(e)

    /* Esc while a page/query is in flight interrupts it. This is checked
       before the overlay guards because a stuck query is the one thing that
       must always be cancellable. */
    if (explorer.loading && (key === "\u001b" || key === "Escape" || key === "escape")) {
      e.preventDefault()
      explorer.cancelQuery()
      return
    }

    /* The schema/command-result viewer is the topmost surface while open. It
       owns every key so `q` cannot quit and `D` cannot reopen the same panel
       underneath itself. */
    if (textViewer) {
      if (key === "y") {
        copyTextViewer()
        return
      }
      if (
        key === "\u001b" ||
        key === "Escape" ||
        key === "escape" ||
        key === "q" ||
        key === "Q" ||
        key === "D" ||
        key === "e" ||
        key === "E" ||
        key === "return" ||
        key === "enter" ||
        key === "\r"
      ) {
        setTextViewer(null)
        return
      }
      if (key === "j" || key === "down") {
        scrollTextViewer(1)
        return
      }
      if (key === "k" || key === "up") {
        scrollTextViewer(-1)
        return
      }
      if (key === "g") {
        jumpTextViewer("first")
        return
      }
      if (key === "G") {
        jumpTextViewer("last")
        return
      }
      e.preventDefault()
      return
    }

    /* Number keys focus panes left to right (1 = sidebar, 2 = table). A window
       command like this must stay reachable even while an overlay (preview /
       cell viewer) is open: otherwise the pane switch silently stops working
       the moment a row is inspected, which reads as a broken shortcut. Handle
       it before the overlay guards below. */
    const paneIndex = paneIndexForKey(e, PANEL_ORDER.length)
    if (paneIndex !== null) {
      e.preventDefault()
      const target = PANEL_ORDER[paneIndex]!
      /* Pane 1 addresses the sidebar; if it was hidden, bring it back rather
         than focusing an invisible panel. */
      if (target === "sidebar" && !sidebarVisible) setSidebarVisible(true)
      setFocus(target)
      return
    }

    /* Ctrl+H / Ctrl+L switch panes (vim-style): H = left (sidebar), L = right
       (table). Handled before the overlay guards so the binding keeps working
       while a preview/viewer is open. */
    if (e.ctrl === true && (key === "h" || key === "H" || key === "backspace")) {
      e.preventDefault()
      if (!sidebarVisible) setSidebarVisible(true)
      setFocus("sidebar")
      return
    }
    if (e.ctrl === true && (key === "l" || key === "L" || key === "\f" || key === "formfeed" || key === "clear")) {
      e.preventDefault()
      setFocus("table")
      return
    }

    /* `\` toggles the project tree. It is a window command, so it stays
       reachable from either pane and while a preview/viewer is open. */
    if (key === "\\") {
      e.preventDefault()
      toggleSidebar()
      return
    }

    /* RabbitMQ owns a broker workspace rather than the SQL/Redis row grid.
       Keep the shared sidebar navigation and global finder here; the focused
       workspace handles queue, exchange, binding, and message operations. */
    if (active?.database.engine === "rabbitmq") {
      if (key === " " || key === "space") {
        openFinder(e)
        return
      }
      if (focus === "sidebar") {
        if (key === "j" || key === "down") sidebar.move(1)
        else if (key === "k" || key === "up") sidebar.move(-1)
        else if (key === "g" || key === "G") sidebar.jump(key === "G" ? "last" : "first")
        else if (key === "right") setFocus("table")
        else if (key === "S") router.setScreen("settings")
        else if (key === "q" || key === "Q") router.exit(0)
        else if (key === "tab") explorer.cycleConnection()
        else if (key === "enter" || key === "return" || key === "\r") {
          const cursor = sidebar.cursorRef.current
          const current = sidebar.itemsRef.current[cursor]
          if (current?.kind === "connection" && active.connection.id === current.refId) sidebar.toggle(cursor)
          else explorer.selectActive()
        }
      }
      return
    }

    /* The full-value viewer sits above everything (table or preview) while it
       is open and owns the keyboard the same way the preview does: `j`/`k`
       scroll its wrapped lines, and anything else either closes it or stops
       here, so a keystroke can never reach the table underneath. */
    if (viewerOpen) {
      if (key === "y") {
        copyActiveCell()
        return
      }
      if (
        key === "\u001b" ||
        key === "Escape" ||
        key === "escape" ||
        key === "q" ||
        key === "Q" ||
        key === "e" ||
        key === "E" ||
        key === "return" ||
        key === "enter" ||
        key === "\r"
      ) {
        setViewerOpen(false)
        return
      }
      if (key === "j" || key === "down") {
        scrollViewer(1)
        return
      }
      if (key === "k" || key === "up") {
        scrollViewer(-1)
        return
      }
      if (key === "g") {
        jumpViewer("first")
        return
      }
      if (key === "G") {
        jumpViewer("last")
        return
      }
      e.preventDefault()
      return
    }

    /* The preview panel owns the keyboard while it is open. It is a viewer, not
       a field, so it claims no INSERT-mode text input — but every other key has
       to stop here, or `q` would quit the app and `s` would open settings with
       the panel still painted over them. */
    if (previewOpen) {
      if (key === "i") {
        /* Leave the preview up across the `$EDITOR` session: the panel reads
           the cursor row, so coming back shows the row as it now is. */
        editCurrentRow()
        return
      }
      if (key === "y") {
        copyActiveCell()
        return
      }
      if (key === "Y") {
        copyPreviewRow()
        return
      }
      /* The viewer opens over the preview and reads the same cursor row and
         column cursor, so closing it lands back on this panel. */
      if (key === "e" || key === "E") {
        openViewer()
        return
      }
      if (key === "h" || key === "left") {
        explorer.setActiveColumn(current => Math.max(0, current - 1))
        return
      }
      if (key === "l" || key === "right") {
        explorer.setActiveColumn(current => Math.min(Math.max(explorer.table.columns.length - 1, 0), current + 1))
        return
      }
      if (key === "\u001b" || key === "Escape" || key === "escape" || key === "q" || key === "Q") {
        setPreviewOpen(false)
        return
      }
      if (TABLE_MOVE_KEYS.has(key) || key === "up" || key === "down") {
        vim.pressKey(key === "up" ? "k" : key === "down" ? "j" : key)
        return
      }
      if (key === "g") {
        vim.pressKey("g")
        return
      }
      if (key === "G") {
        vim.pressKey("G")
        return
      }
      e.preventDefault()
      return
    }

    /* `q` (and `Q`) quit, but only from NORMAL with nothing modal open — the
       guards above already returned for a text field, the help overlay, and
       the command line. Without a VISUAL check `q` would quit out from under
       an open selection, so it is refused there and the selection keeps it. */
    if (key === "q" && vimMode !== "visual") {
      router.exit(0)
      return
    }
    /* `Q` is the SQL console; `q` still quits. */
    if (key === "Q" && vimMode !== "visual") {
      openConsole(e)
      return
    }

    /* `r` reloads whatever is open from the database/Redis. It is deliberately
       a window command: refreshing the rows is just as useful when the cursor
       is in the sidebar, and it stays out of VISUAL mode so a selection is not
       silently thrown away. */
    if (key === "r" && vimMode !== "visual") {
      if (pendingDeleteRef.current) clearDelete()
      refreshCurrent()
      return
    }

    /* Strings and streams are not tables: j/k scroll the panel and Enter has
       no row to inspect. `i` is still the edit key: strings/JSON open in
       `$EDITOR`, while streams report that Redis entries are append-only. */
    if (focus === "table" && redisCustomView) {
      if (key === "i") {
        editCurrentRow()
        return
      }
      if (key === "y") {
        copyRedisCustomView()
        return
      }
      if (e.ctrl === true && key === "f") {
        explorer.nextPage()
        return
      }
      if (e.ctrl === true && key === "b") {
        explorer.prevPage()
        return
      }
      if (key === "j" || key === "down") {
        scrollRedis(1)
        return
      }
      if (key === "k" || key === "up") {
        scrollRedis(-1)
        return
      }
      if (key === "g") {
        jumpRedis("first")
        return
      }
      if (key === "G") {
        jumpRedis("last")
        return
      }
      if (key === "S") {
        router.setScreen("settings")
        return
      }
      if (key === "T") {
        editRedisTtl()
        return
      }
      if (key === " " || key === "space") {
        openFinder(e)
        return
      }
      if (key === "tab") {
        explorer.cycleConnection()
        return
      }
      if (key === "\u001b" || key === "Escape" || key === "escape") {
        explorer.backToRedisKeys()
        return
      }
      e.preventDefault()
      return
    }

    if (focus === "sidebar") {
      switch (key) {
        /* Paging works from either panel, so a connection can be paged through
           without first moving focus into the data pane. */
        case "f":
          if (e.ctrl === true) {
            explorer.nextPage()
            return
          }
          break
        case "b":
          if (e.ctrl === true) {
            explorer.prevPage()
            return
          }
          break
        case "j":
          sidebar.move(1)
          return
        case "k":
          sidebar.move(-1)
          return
        case "down":
          sidebar.move(1)
          return
        case "up":
          sidebar.move(-1)
          return
        case "g":
        case "G":
          sidebar.jump(key === "G" ? "last" : "first")
          return
        case " ":
        case "space":
          openFinder()
          return
        case "S":
          router.setScreen("settings")
          return
        case "i":
          /* Connect auto-opens the first table but leaves focus here, so row
             editing is reachable from either panel. */
          editCurrentRow()
          return
        case "o":
          /* Insert/duplicate work from the sidebar too: connecting opens a
             table but leaves focus here, so `o` must not look dead. */
          insertCurrentRow(false)
          return
        case "O":
          insertCurrentRow(true)
          return
        case "\u001b":
        case "Escape":
          return
      }
      if (key === "enter" || key === "return" || key === "\r") {
        /* A connection row doubles as a tree node: once it is the active
           connection, Enter should operate the ▾/▸ affordance instead of
           reconnecting and resetting the open table. Connecting still happens
           on the first Enter, when the row is not active yet. */
        const cursor = explorer.sidebar.cursorRef.current
        const current = explorer.sidebar.itemsRef.current[cursor]
        if (current?.kind === "connection" && active?.connection.id === current.refId) {
          explorer.sidebar.toggle(cursor)
          return
        }
        explorer.selectActive()
        return
      }
      /* The right arrow also moves from the sidebar into the table; the
         numbered pane commands (1/2) work from either pane. */
      if (key === "right") {
        setFocus("table")
        return
      }
    } else {
      /* Enter inspects, it never edits: opening `$EDITOR` needs no confirmation,
         and a table is somewhere a stray Return lands all the time. `i` is the
         edit key, here and in VISUAL mode alike, so one muscle memory covers
         both. */
      if (key === "return" || key === "enter" || key === "\r") {
        if (pendingDeleteRef.current) clearDelete()
        if (explorer.redisView?.kind === "keys") {
          const key = explorer.table.sortedRows[vim.cursor]?.key
          if (typeof key === "string") explorer.openRedisKey(key)
          return
        }
        setPreviewOpen(true)
        return
      }

      /* A pending `d` prefix is consumed by any key that isn't `d`/`D`; the
         key then acts normally. This is what makes `dd` a chord rather than a
         double-delete on every other keypress. */
      const consumePending = (action: () => void) => {
        if (pendingDeleteRef.current) {
          clearDelete()
          action()
          return true
        }
        return false
      }

      /* VISUAL mode owns the keyboard: movement extends the linewise selection,
         `y` yanks it and closes, `i` edits the row under the cursor, and every
         other key is swallowed rather than acting on one row while a span is
         highlighted. Swallowing `i` was the one binding that made a live
         selection feel broken — the highlighted rows are the obvious target for
         "edit this", and `i` is the key the hint strip names for it. */
      if (vimMode === "visual") {
        if (key === "y" || key === "Y") {
          if (consumePending(() => {})) return
          copyRows()
          vim.pressKey("escape")
          return
        }
        /* `d` deletes the entire selection with a confirmation, mirroring
           vim's `d` operator in visual mode. */
        if (key === "d" || key === "D") {
          if (pendingDeleteRef.current) {
            clearDelete()
            deleteRows()
            vim.pressKey("escape")
            return
          }
          deleteRows()
          vim.pressKey("escape")
          return
        }
        /* Editing leaves the selection open: the span survives the `$EDITOR`
           session so the rows are still highlighted when the user comes back. */
        if (key === "i") {
          if (consumePending(() => editCurrentRow())) return
          editCurrentRow()
          return
        }
        if (key === "v" || key === "V" || key === "\u001b" || key === "Escape" || key === "escape") {
          if (pendingDeleteRef.current) clearDelete()
          vim.pressKey("escape")
          return
        }
        if (TABLE_MOVE_KEYS.has(key) || key === "up" || key === "down") {
          if (pendingDeleteRef.current) clearDelete()
          vim.pressKey(key === "up" ? "k" : key === "down" ? "j" : key)
        }
        return
      }
      if (key === "T" && active?.database.engine === "redis") {
        editRedisTtl()
        return
      }
      if (key === "a" && explorer.redisView?.kind === "keys") {
        createRedisKey()
        return
      }
      if (key === " " || key === "space") {
        openFinder(e)
        return
      }
      /* Plain h/l scroll the columns (like the arrow keys below) instead of
         switching panes, so a wide table is navigable without the mouse. */
      if (key === "h") {
        explorer.setActiveColumn(current => Math.max(0, current - 1))
        return
      }
      if (key === "l") {
        explorer.setActiveColumn(current => Math.min(Math.max(explorer.table.columns.length - 1, 0), current + 1))
        return
      }
      if (key === "S") {
        router.setScreen("settings")
        return
      }
      if (key === "/") {
        openSearch(e)
        return
      }
      if (key === "right") {
        explorer.setActiveColumn(current => Math.min(Math.max(explorer.table.columns.length - 1, 0), current + 1))
        return
      }
      if (key === "left") {
        explorer.setActiveColumn(current => Math.max(0, current - 1))
        return
      }
      if (key === "i") {
        editCurrentRow()
        return
      }
      /* `e` expands the active cell: the grid truncates every value to its
         column width, so a long value is only ever a hint that there is more
         until this panel shows it whole. */
      if (key === "e" || key === "E") {
        openViewer()
        return
      }
      /* Page through the table. Ctrl+f / Ctrl+b are chords a printable field
         can never contain, so they stay free in NORMAL mode. */
      if (e.ctrl === true && key === "f") {
        explorer.nextPage()
        return
      }
      if (e.ctrl === true && key === "b") {
        explorer.prevPage()
        return
      }
      /* Insert/duplicate reuse the `$EDITOR` row format. */
      if (key === "o") {
        if (consumePending(() => {})) return
        insertCurrentRow(false)
        return
      }
      if (key === "O") {
        if (consumePending(() => {})) return
        insertCurrentRow(true)
        return
      }
      /* Column sorting: `]` next column, `[` previous. */
      if (key === "]") {
        cycleSort(1)
        return
      }
      if (key === "[") {
        cycleSort(-1)
        return
      }
      /* `V` (and `v`, since a table row is the line) opens a linewise row
         selection anchored here; `j`/`k`/`gg`/`G` extend it and `y` copies it. */
      if (key === "V" || key === "v") {
        enterVisualMode()
        return
      }
      /* `D` is the schema key on SQL tables. A pending `d` still consumes it
         as the second half of a delete chord, so existing `dD` muscle memory
         keeps working. Redis has no schema, so `D` remains a delete alias
         there. */
      if (key === "D" && active?.database.engine !== "redis") {
        if (pendingDeleteRef.current) {
          clearDelete()
          deleteRows()
          return
        }
        openSchema()
        return
      }
      /* Vim-style `dd`: first `d` arms the operator, the second `d` (or `D`
         on Redis) deletes the row under the cursor with a confirmation. Any
         other key consumes the pending `d` and acts as usual. */
      if (key === "d" || key === "D") {
        if (pendingDeleteRef.current) {
          clearDelete()
          deleteRows()
          return
        }
        armDelete()
        return
      }
      if (key === "\u001b" || key === "Escape" || key === "escape") {
        clearDelete()
        if (explorer.redisView?.kind === "key") {
          explorer.backToRedisKeys()
          return
        }
        vim.pressKey(key)
        return
      }
      if (TABLE_MOVE_KEYS.has(key) || key === "up" || key === "down") {
        vim.pressKey(key === "up" ? "k" : key === "down" ? "j" : key)
        return
      }
      /* n/N hop between matches inside an active filter (the row window only
         holds matches, so this is next-match / previous-match). */
      if (key === "n" || key === "N") {
        if (explorer.search.trim()) vim.pressKey(key === "n" ? "j" : "k")
        return
      }
    }

    switch (key) {
      case "tab":
        explorer.cycleConnection()
        return
    }
  })

  const activeProject = active
    ? explorer.sidebar.items.find(
        node => node.kind === "project" && node.refId === active.database.projectId
      )?.project ?? null
    : null

  const pressVimKey = (rawKey: string): void => {
    const key =
      rawKey === "up"
        ? "k"
        : rawKey === "down"
          ? "j"
          : rawKey === "escape" || rawKey === "Escape" || rawKey === "Esc" || rawKey === "\u001b"
            ? "escape"
            : rawKey
    if (key === "gg") {
      vim.pressKey("g")
      vim.pressKey("g")
      return
    }
    vim.pressKey(key)
  }

  const moveGridCursor = (delta: number): void => {
    if (delta === 0) return
    const key = delta > 0 ? "j" : "k"
    for (let step = 0; step < Math.abs(delta); step += 1) vim.pressKey(key)
  }

  const setGridCursorRow = (row: number): void => {
    pressVimKey("escape")
    const rowCount = explorer.table.sortedRows.length
    if (rowCount === 0) return
    const target = Math.max(0, Math.min(rowCount - 1, Math.trunc(row)))
    moveGridCursor(target - vim.cursor)
  }

  const resolveRowArg = (args: AppActionArgs): Record<string, unknown> => {
    if (args.row !== undefined) return actionRecord(actionJson(args, "row"), "row")
    const rawIndex = actionNumber(args, "index")
    const index = rawIndex === undefined ? vim.cursor : Math.trunc(rawIndex)
    const row = explorer.table.sortedRows[index]
    if (!row) throw new Error(`no row at index ${index}`)
    return row
  }

  const resolveRowsArg = (args: AppActionArgs): ReadonlyArray<Record<string, unknown>> => {
    if (args.rows !== undefined) {
      const rows = actionRows(args, "rows")
      if (rows.length === 0) throw new Error("rows is empty")
      return rows
    }
    const indices = actionIndices(args, "indices")
    if (indices !== undefined) {
      const rows = indices.map(index => {
        const row = explorer.table.sortedRows[index]
        if (!row) throw new Error(`no row at index ${index}`)
        return row
      })
      if (rows.length === 0) throw new Error("indices is empty")
      return rows
    }
    const selectionValue = Option.getOrNull(vim.selection)
    if (actionBoolean(args, "selection", true) && selectionValue !== null) {
      const range = selectionRange(selectionValue)
      const rows = explorer.table.sortedRows.slice(range.start, range.end + 1)
      if (rows.length === 0) throw new Error("no rows in selection")
      return rows
    }
    const row = explorer.table.sortedRows[vim.cursor]
    if (!row) throw new Error("no row at cursor")
    return [row]
  }

  const sqlUpdatesArg = (
    args: AppActionArgs
  ): ReadonlyArray<{ readonly column: string; readonly param: unknown }> => {
    const raw = actionJson(args, "updates", true)
    if (!Array.isArray(raw)) throw new Error("updates must be an array")
    return raw.map((entry, index) => {
      const record = actionRecord(entry, `updates[${index}]`)
      const column = actionString(record, "column", true)!
      return { column, param: record.param }
    })
  }

  const redisUpdatesArg = (
    args: AppActionArgs
  ): ReadonlyArray<{ readonly column: string; readonly param: string }> => {
    const raw = actionJson(args, "updates", true)
    if (!Array.isArray(raw)) throw new Error("updates must be an array")
    return raw.map((entry, index) => {
      const record = actionRecord(entry, `updates[${index}]`)
      const column = actionString(record, "column", true)!
      const value = record.param
      const param = value === null || value === undefined ? "" : typeof value === "string" ? value : String(value)
      return { column, param }
    })
  }

  const insertStatementsArg = (
    args: AppActionArgs
  ): ReadonlyArray<{ readonly sql: string; readonly params: ReadonlyArray<unknown> }> => {
    let list: Array<unknown>
    if (args.statements !== undefined) {
      const raw = actionJson(args, "statements", true)
      list = Array.isArray(raw) ? raw : [raw]
    } else if (args.sql !== undefined) {
      const params = actionJson(args, "params")
      list = [{ sql: actionString(args, "sql", true)!, params: params ?? [] }]
    } else {
      throw new Error("missing required argument: statements")
    }
    return list.map((item, index) => {
      const record = actionRecord(item, `statements[${index}]`)
      const sql = actionString(record, "sql", true)!
      const params = record.params
      if (params !== undefined && !Array.isArray(params)) {
        throw new Error(`statements[${index}].params must be an array`)
      }
      return { sql, params: (params as ReadonlyArray<unknown> | undefined) ?? [] }
    })
  }

  const selectedRedisKey = (): string | null => {
    const view = explorer.redisView
    if (view?.kind === "key") return explorer.redisInfo?.key ?? view.key ?? explorer.tableName
    const row = explorer.table.sortedRows[vim.cursor]
    return row && typeof row.key === "string" ? row.key : null
  }

  const requireRedis = (): void => {
    if (!active || active.database.engine !== "redis") throw new Error("not on a Redis connection")
  }

  const requireFinderOpen = (): void => {
    if (!finderOpenRef.current) throw new Error("finder is not open")
  }

  const requireSearchOpen = (): void => {
    if (!searchOpenRef.current) throw new Error("search is not open")
  }

  const requireConsoleOpen = (): void => {
    if (!consoleOpenRef.current) {
      openConsole()
      if (!consoleOpenRef.current) throw new Error("no SQL console open")
    }
  }

  const createRedisKeyDraft = (args: AppActionArgs): Record<string, unknown> => {
    requireRedis()
    let content: string
    if (args.draft !== undefined) {
      const rawDraft = args.draft
      content = typeof rawDraft === "string" ? rawDraft : JSON.stringify(rawDraft)
    } else {
      const key = actionString(args, "key", true)!
      const type = actionString(args, "type", true)!
      const payload: Record<string, unknown> = {
        key,
        type,
        ttl: actionNumber(args, "ttl") ?? -1,
      }
      if (args.value !== undefined) payload.value = args.value
      if (args.entries !== undefined) payload.entries = actionJson(args, "entries")
      content = JSON.stringify(payload)
    }
    const parsed = parseRedisKeyDraft(content)
    if (!parsed.ok) throw new Error(parsed.error)
    explorer.createRedisKey(parsed.draft)
    return { key: parsed.draft.key, type: parsed.draft.type }
  }

  /* The public hook type stops at focusOnOpen, but the implementation accepts
     a table to open once the connection finishes. Keep that capability here
     without changing the shared explorer hook. */
  const jumpToConnectionWithTable = (
    projectId: ProjectId,
    connectionId: ConnectionId,
    focusOnOpen?: "sidebar" | "table",
    tableOnOpen?: string
  ): void => {
    const jump = explorer.jumpToConnection as (
      projectId: ProjectId,
      connectionId: ConnectionId,
      focusOnOpen?: "sidebar" | "table",
      tableOnOpen?: string
    ) => void
    jump(projectId, connectionId, focusOnOpen, tableOnOpen)
  }

  const connectToTarget = async (args: AppActionArgs): Promise<Record<string, unknown>> => {
    const focusRaw = actionString(args, "focus")
    const focusTarget = focusRaw === undefined ? undefined : actionPanel(focusRaw)
    const wantedTable = actionString(args, "table")
    const wantedId = actionString(args, "connectionId") ?? actionString(args, "id")
    const wantedDatabase = actionString(args, "database") ?? actionString(args, "name")
    const wantedProject = actionString(args, "projectId")
    if (wantedId === undefined && wantedDatabase === undefined) {
      if (wantedTable !== undefined && active) {
        explorer.openTable(wantedTable)
        if (focusTarget !== undefined) setFocus(focusTarget)
        return {
          connectionId: active.id,
          database: active.database.name,
          table: wantedTable,
          focus: focusTarget ?? focus,
          mode: "openTable",
        }
      }
      throw new Error("provide connectionId, database, or table")
    }
    const items = explorer.sidebar.items
    const index = items.findIndex(node => {
      if (node.kind !== "connection") return false
      if (wantedProject !== undefined && node.database?.projectId !== wantedProject) return false
      if (
        wantedId !== undefined &&
        node.refId !== wantedId &&
        node.connection?.id !== wantedId
      ) {
        return false
      }
      if (
        wantedDatabase !== undefined &&
        node.database?.name !== wantedDatabase &&
        node.database?.id !== wantedDatabase &&
        node.label !== wantedDatabase
      ) {
        return false
      }
      return true
    })
    if (index >= 0) {
      const node = items[index]!
      const projectId = node.database?.projectId ?? node.project?.id
      if (projectId === undefined) throw new Error("connection has no project")
      jumpToConnectionWithTable(
        projectId as ProjectId,
        node.refId as ConnectionId,
        focusTarget ?? "sidebar",
        wantedTable
      )
      return {
        connectionId: node.refId,
        database: node.database?.name ?? node.label,
        projectId,
        table: wantedTable ?? null,
        focus: focusTarget ?? "sidebar",
        mode: "jumpToConnection",
      }
    }
    if (wantedId !== undefined) {
      const found = await Effect.runPromise(
        configStore.findConnection(wantedId as ConnectionId).pipe(Effect.orElseSucceed(() => null))
      )
      if (found !== null) {
        jumpToConnectionWithTable(
          found.database.projectId,
          wantedId as ConnectionId,
          focusTarget ?? "sidebar",
          wantedTable
        )
        return {
          connectionId: wantedId,
          database: found.database.name,
          projectId: found.database.projectId,
          table: wantedTable ?? null,
          focus: focusTarget ?? "sidebar",
          mode: "jumpToConnection",
        }
      }
    }
    /* The sidebar may not have loaded a collapsed project yet (or the finder
       has never expanded it). Walk the config store so a connection can still
       be found by database name/id or connection id. */
    const projects = await Effect.runPromise(
      configStore.listProjects().pipe(Effect.orElseSucceed(() => []))
    )
    for (const project of projects) {
      if (wantedProject !== undefined && project.id !== wantedProject) continue
      const databases = await Effect.runPromise(
        configStore.listDatabases(project.id).pipe(Effect.orElseSucceed(() => []))
      )
      for (const database of databases) {
        if (
          wantedDatabase !== undefined &&
          database.name !== wantedDatabase &&
          database.id !== wantedDatabase
        ) {
          continue
        }
        const connections = await Effect.runPromise(
          configStore.listConnections(database.id).pipe(Effect.orElseSucceed(() => []))
        )
        for (const connection of connections) {
          if (wantedId !== undefined && connection.id !== wantedId) continue
          jumpToConnectionWithTable(
            project.id,
            connection.id,
            focusTarget ?? "sidebar",
            wantedTable
          )
          return {
            connectionId: connection.id,
            database: database.name,
            projectId: project.id,
            table: wantedTable ?? null,
            focus: focusTarget ?? "sidebar",
            mode: "jumpToConnection",
          }
        }
      }
    }
    throw new Error(`connection not found: ${wantedId ?? wantedDatabase}`)
  }

  const consoleState = consoleEditorRef.current
  const textViewerSnapshot = textViewer
    ? {
        open: true,
        kind: textViewer.kind,
        title: textViewer.kind === "text" ? textViewer.title : "schema",
        text:
          textViewer.kind === "text"
            ? textViewer.text
            : tableInfo
              ? (tableInfo.ddl ?? JSON.stringify(tableInfo, null, 2))
              : null,
        summary:
          textViewer.kind === "text"
            ? textViewer.title
            : `schema${tableName ? ` · ${tableName}` : ""}`,
        offset: textViewerOffset,
        lines: textViewerLines(),
        maxRows: textViewerMaxRows,
      }
    : null

  const explorerSnapshot: Record<string, unknown> = {
    focus,
    sidebarVisible,
    loading,
    error,
    readOnly: explorer.readOnly,
    queryMode: explorer.queryMode,
    active: active
      ? {
          id: active.id,
          connection: sanitizeConnection(active.connection),
          database: active.database,
          project: activeProject,
        }
      : null,
    project: activeProject,
    statuses: explorer.statuses,
    tables: explorer.tables,
    tableName,
    tableInfo,
    sidebar: {
      items: explorer.sidebar.items.map(node => ({
        id: node.id,
        kind: node.kind,
        refId: node.refId,
        label: node.label,
        depth: node.depth,
        expandable: node.expandable,
        expanded: node.expanded,
        table: node.table ?? null,
        database: node.database ?? null,
        project: node.project ?? null,
        connection: sanitizeConnection(node.connection),
      })),
      cursor: explorer.sidebar.cursor,
      expanded: [...explorer.sidebar.expanded],
      loaded: explorer.sidebar.loaded,
    },
    columns: explorer.table.columns,
    rows: explorer.table.sortedRows,
    sort: explorer.table.sort,
    activeColumn: explorer.activeColumn,
    offset: explorer.offset,
    pageSize: explorer.pageSize,
    total: explorer.total,
    hasNextPage: explorer.hasNextPage,
    hasPrevPage: explorer.hasPrevPage,
    search: explorer.search,
    searchCount: explorer.searchCount,
    lastQueryMs: explorer.lastQueryMs,
    vim: {
      cursor: vim.cursor,
      mode: vim.mode,
      selection,
      selectedRange: selectedRange ?? null,
      selectedCount: selectedCount ?? 0,
    },
    cursor: vim.cursor,
    vimMode: vim.mode,
    selection,
    selectedRange: selectedRange ?? null,
    selectedCount: selectedCount ?? 0,
    redisView: explorer.redisView,
    redisInfo: explorer.redisInfo,
    redisPage: explorer.redisPage,
    redisKeyspace,
    redisTextMode,
    redisStreamMode,
    redisJsonMode,
    redisCustomView,
    redisDetail,
    redisPageInfo: {
      offset: explorer.offset,
      pageSize: explorer.pageSize,
      total: explorer.total,
      hasNextPage: explorer.hasNextPage,
      hasPrevPage: explorer.hasPrevPage,
    },
    agentActivity: explorer.agentActivity,
    previewOpen,
    viewerOpen,
    viewerOffset,
    viewer: {
      open: viewerOpen,
      offset: viewerOffset,
      column: viewerColumn,
      value: viewerValue,
      needsExpansion: viewerNeedsExpansion,
      maxRows: viewerMaxRows,
    },
    textViewer: textViewerSnapshot,
    pendingDelete,
    consoleOpen,
    consoleMode: consoleState.mode,
    consoleText: consoleEditorText(consoleState),
    console: {
      open: consoleOpen,
      mode: consoleState.mode,
      text: consoleEditorText(consoleState),
      row: consoleState.buffer.row,
      col: consoleState.buffer.col,
      lineCount: consoleState.buffer.lines.length,
      lines: consoleState.buffer.lines,
      pending: consoleState.pending,
      register: consoleState.register,
      visualAnchor: consoleState.visualAnchor,
      visualLinewise: consoleState.visualLinewise,
      undoCount: consoleState.undo.length,
      redoCount: consoleState.redo.length,
    },
    searchOpen: searchOpenRef.current,
    searchBuffer: searchBuffer.current,
    searchInput: {
      open: searchOpenRef.current,
      buffer: searchBuffer.current,
      query: explorer.search,
      matches: explorer.searchCount,
    },
    finderOpen,
    finderQuery,
    finderCursor,
    finderMatches,
    finderLoading,
    finder: {
      open: finderOpen,
      query: finderQuery,
      cursor: finderCursor,
      matches: finderMatches,
      loading: finderLoading,
    },
    panelOrder: [...PANEL_ORDER],
    panels: PANEL_ORDER.map((panel, index) => ({
      number: index + 1,
      id: panel,
      title: panel === "sidebar" ? "projects" : tableName ?? "data",
      focused: focus === panel,
      visible: panel === "sidebar" ? sidebarVisible : true,
    })),
    panelNumbers: { sidebar: SIDEBAR_PANE, table: TABLE_PANE },
    editorBusy: editorBusyRef.current,
    rabbitMq: active?.database.engine === "rabbitmq",
  }

  const explorerActions: ReadonlyArray<AppActionSpec> = [
    /* Window, panes, and navigation */
    {
      name: "explorer.focusPanel",
      summary: "Focus the sidebar or data pane, showing the sidebar if needed",
      args: {
        panel: { type: "string", required: true, enum: ["sidebar", "table"], description: "Pane to focus" },
        pane: { type: "string", enum: ["sidebar", "table"], description: "Alias for panel" },
      },
      run: args => {
        const panel = actionPanel(actionString(args, "panel") ?? actionString(args, "pane"))
        if (panel === "sidebar" && !sidebarVisible) setSidebarVisible(true)
        setFocus(panel)
        return { focus: panel }
      },
    },
    {
      name: "explorer.refresh",
      summary: "Reload the open table, query result, or Redis key/keyspace",
      run: () => {
        refreshCurrent()
        return { refreshed: true }
      },
    },
    {
      name: "explorer.refreshCurrent",
      summary: "Alias for explorer.refresh: reload the current table/key/keyspace",
      run: () => {
        refreshCurrent()
        return { refreshed: true }
      },
    },
    {
      name: "explorer.cancelQuery",
      summary: "Cancel the in-flight page load or SQL query",
      run: () => {
        explorer.cancelQuery()
        return { cancelled: true }
      },
    },
    {
      name: "explorer.openTable",
      summary: "Open a table in the active connection (or a Redis key)",
      args: {
        name: { type: "string", required: true, description: "Table or Redis key name" },
        table: { type: "string", description: "Alias for name" },
      },
      run: args => {
        const name = actionString(args, "name") ?? actionString(args, "table") ?? actionString(args, "tableName")
        if (name === undefined) throw new Error("missing required argument: name")
        explorer.openTable(name)
        return { table: name }
      },
    },
    {
      name: "explorer.cycleConnection",
      summary: "Cycle to the next sidebar connection",
      run: () => {
        explorer.cycleConnection()
        return { cycled: true }
      },
    },
    {
      name: "explorer.connect",
      summary: "Connect/jump to a connection by id, database name, or table",
      args: {
        connectionId: { type: "string", description: "Connection id to open" },
        id: { type: "string", description: "Alias for connectionId" },
        database: { type: "string", description: "Database/connection label to open" },
        name: { type: "string", description: "Alias for database" },
        projectId: { type: "string", description: "Restrict match to this project id" },
        table: { type: "string", description: "Table to open after connecting" },
        focus: { type: "string", enum: ["sidebar", "table"], description: "Pane to focus after connect" },
      },
      run: connectToTarget,
    },
    {
      name: "explorer.jumpToConnection",
      summary: "Jump to a connection, expanding its project and optionally opening a table",
      args: {
        connectionId: { type: "string", description: "Connection id to open" },
        id: { type: "string", description: "Alias for connectionId" },
        database: { type: "string", description: "Database/connection label to open" },
        projectId: { type: "string", description: "Project id containing the connection" },
        table: { type: "string", description: "Table to open after connecting" },
        focus: { type: "string", enum: ["sidebar", "table"], description: "Pane to focus after connect" },
      },
      run: connectToTarget,
    },
    {
      name: "explorer.openSettings",
      summary: "Open the settings screen",
      run: () => {
        router.setScreen("settings")
        return { screen: "settings" }
      },
    },
    {
      name: "explorer.quit",
      summary: "Exit the application",
      mutating: true,
      requiresConfirmation: true,
      run: () => {
        router.exit(0)
        return { exiting: true }
      },
    },

    /* Sidebar */
    {
      name: "sidebar.show",
      summary: "Show the sidebar pane",
      run: () => {
        setSidebarVisible(true)
        return { sidebarVisible: true }
      },
    },
    {
      name: "sidebar.hide",
      summary: "Hide the sidebar pane",
      run: () => {
        if (sidebarVisible) {
          setSidebarVisible(false)
          if (focus === "sidebar") setFocus("table")
        }
        return { sidebarVisible: false }
      },
    },
    {
      name: "sidebar.toggle",
      summary: "Toggle the sidebar pane, or expand/collapse a node when index is given",
      args: { index: { type: "number", description: "Optional node index; omit to toggle the sidebar pane" } },
      run: args => {
        const index = actionNumber(args, "index")
        if (index !== undefined) {
          const target = Math.trunc(index)
          const node = sidebar.itemsRef.current[target]
          sidebar.toggle(target)
          return {
            index: target,
            expandable: node?.expandable ?? false,
            expanded: !(node?.expanded ?? false),
            sidebarVisible,
          }
        }
        toggleSidebar()
        return { sidebarVisible: !sidebarVisible }
      },
    },
    {
      name: "sidebar.move",
      summary: "Move the sidebar cursor up or down",
      args: {
        direction: { type: "string", enum: ["up", "down"], description: "Movement direction" },
        delta: { type: "number", description: "Signed number of rows" },
        count: { type: "number", description: "Repeat count with direction" },
      },
      run: args => {
        const delta = actionMove(args, { positive: ["down", "j"], negative: ["up", "k"] })
        for (let step = 0; step < Math.abs(delta); step += 1) sidebar.move(delta > 0 ? 1 : -1)
        return { cursor: sidebar.cursorRef.current }
      },
    },
    {
      name: "sidebar.jump",
      summary: "Move the sidebar cursor to the first or last item",
      args: { position: { type: "string", required: true, enum: ["first", "last"] } },
      run: args => {
        const position = actionPosition(actionString(args, "position"))
        sidebar.jump(position)
        return { cursor: sidebar.cursorRef.current }
      },
    },
    {
      name: "sidebar.toggleNode",
      summary: "Expand or collapse a sidebar node",
      args: { index: { type: "number", description: "Node index; defaults to the cursor" } },
      run: args => {
        const index = actionNumber(args, "index")
        const target = index === undefined ? sidebar.cursorRef.current : Math.trunc(index)
        sidebar.toggle(target)
        return { index: target }
      },
    },
    {
      name: "sidebar.open",
      summary: "Open the sidebar node at an index (expands projects/tables)",
      args: { index: { type: "number", description: "Node index; defaults to the cursor" } },
      run: args => {
        const index = actionNumber(args, "index")
        const target = index === undefined ? sidebar.cursorRef.current : Math.trunc(index)
        sidebar.open(target)
        return { index: target }
      },
    },
    {
      name: "sidebar.enter",
      summary: "Activate the sidebar cursor like Enter (toggle active connection, connect, or open table)",
      args: { index: { type: "number", description: "Optional node index to select first" } },
      run: args => {
        const rawIndex = actionNumber(args, "index")
        if (rawIndex !== undefined) sidebar.goTo(Math.trunc(rawIndex))
        const cursor = sidebar.cursorRef.current
        const current = sidebar.itemsRef.current[cursor]
        if (current?.kind === "connection" && active?.connection.id === current.refId) {
          sidebar.toggle(cursor)
          return { action: "toggle", index: cursor }
        }
        explorer.selectActive(rawIndex === undefined ? undefined : cursor)
        return { action: "select", index: cursor }
      },
    },
    {
      name: "sidebar.select",
      summary: "Select/connect the sidebar node at the cursor or an explicit index",
      args: {
        index: { type: "number", description: "Optional node index" },
        focus: { type: "string", enum: ["sidebar", "table"], description: "Optional focus after opening a table" },
      },
      run: args => {
        const index = actionNumber(args, "index")
        const focusRaw = actionString(args, "focus")
        const focusTarget = focusRaw === undefined ? undefined : actionPanel(focusRaw)
        explorer.selectActive(index === undefined ? undefined : Math.trunc(index), focusTarget)
        return { index: index ?? sidebar.cursorRef.current }
      },
    },
    {
      name: "sidebar.goTo",
      summary: "Place the sidebar cursor on an index without activating it",
      args: { index: { type: "number", required: true } },
      run: args => {
        const index = Math.trunc(actionNumber(args, "index", true)!)
        sidebar.goTo(index)
        return { index: sidebar.cursorRef.current }
      },
    },
    {
      name: "sidebar.expandProject",
      summary: "Expand a project and load its databases",
      args: { projectId: { type: "string", required: true } },
      run: async args => {
        const projectId = actionString(args, "projectId", true)!
        await Effect.runPromise(sidebar.expandProject(projectId as ProjectId))
        return { projectId }
      },
    },
    {
      name: "sidebar.expandConnection",
      summary: "Expand a connection node so its loaded tables are visible",
      args: { connectionId: { type: "string", required: true } },
      run: args => {
        const connectionId = actionString(args, "connectionId", true)!
        sidebar.expandConnection(connectionId)
        return { connectionId }
      },
    },
    {
      name: "sidebar.jumpToConnection",
      summary: "Jump to a connection, expanding its project and opening an optional table",
      args: {
        projectId: { type: "string" },
        connectionId: { type: "string" },
        database: { type: "string" },
        table: { type: "string" },
        focus: { type: "string", enum: ["sidebar", "table"] },
      },
      run: connectToTarget,
    },

    /* Grid cursor, columns, sort, paging */
    {
      name: "explorer.cursor.move",
      summary: "Move the grid cursor using Vim j/k motions",
      args: {
        direction: { type: "string", enum: ["up", "down"] },
        delta: { type: "number", description: "Signed row offset" },
        count: { type: "number", description: "Repeat count with direction" },
      },
      run: args => {
        const delta = actionMove(args, { positive: ["down", "j"], negative: ["up", "k"] })
        moveGridCursor(delta)
        const last = Math.max(0, explorer.table.sortedRows.length - 1)
        const cursor = Math.max(0, Math.min(last, vim.cursor + delta))
        return { cursor }
      },
    },
    {
      name: "explorer.cursor.jump",
      summary: "Jump the grid cursor to the first or last row (gg/G)",
      args: { position: { type: "string", required: true, enum: ["first", "last"] } },
      run: args => {
        const position = actionPosition(actionString(args, "position"))
        if (position === "first") pressVimKey("gg")
        else pressVimKey("G")
        return { position }
      },
    },
    {
      name: "explorer.cursor.reset",
      summary: "Clear visual selection and reset the grid cursor to a row (default first)",
      args: { row: { type: "number", description: "Target row index, default 0" } },
      run: args => {
        const row = Math.trunc(actionNumber(args, "row") ?? 0)
        setGridCursorRow(row)
        return { row }
      },
    },
    {
      name: "explorer.cursor.set",
      summary: "Set the grid cursor to a specific row index",
      args: { row: { type: "number", required: true } },
      run: args => {
        const row = Math.trunc(actionNumber(args, "row", true)!)
        setGridCursorRow(row)
        return { row }
      },
    },
    {
      name: "explorer.column.move",
      summary: "Move the active column cursor left or right",
      args: {
        direction: { type: "string", enum: ["left", "right"] },
        delta: { type: "number" },
        count: { type: "number" },
      },
      run: args => {
        const delta = actionMove(args, {
          positive: ["right", "next", "l"],
          negative: ["left", "previous", "prev", "h"],
        })
        explorer.setActiveColumn(current => current + delta)
        const last = Math.max(0, explorer.table.columns.length - 1)
        const activeColumn = Math.max(0, Math.min(last, explorer.activeColumn + delta))
        return { activeColumn }
      },
    },
    {
      name: "explorer.column.set",
      summary: "Set the active column cursor by index or column name",
      args: {
        index: { type: "number", description: "Zero-based column index" },
        name: { type: "string", description: "Column name" },
      },
      run: args => {
        const rawIndex = actionNumber(args, "index")
        const name = actionString(args, "name")
        if (rawIndex === undefined && name === undefined) throw new Error("provide index or name")
        let index = rawIndex
        if (index === undefined) {
          index = explorer.table.columns.findIndex(column => column.name === name)
          if (index < 0) throw new Error(`unknown column: ${name}`)
        }
        const maxIndex = Math.max(explorer.table.columns.length - 1, 0)
        const activeColumn = Math.max(0, Math.min(maxIndex, Math.trunc(index)))
        explorer.setActiveColumn(activeColumn)
        return { activeColumn }
      },
    },
    {
      name: "explorer.sort.cycle",
      summary: "Cycle sorting on the active/next/previous column (] / [)",
      args: {
        direction: { type: "string", enum: ["next", "prev"], description: "Sort direction in column order" },
        dir: { type: "string", enum: ["next", "prev"], description: "Alias for direction" },
      },
      run: args => {
        const direction = actionString(args, "direction") ?? actionString(args, "dir")
        const step = direction === undefined || direction === "next" ? 1 : direction === "prev" ? -1 : null
        if (step === null) throw new Error('direction must be "next" or "prev"')
        cycleSort(step)
        return { direction: step }
      },
    },
    {
      name: "explorer.sort.set",
      summary: "Set the active sort column and direction directly",
      args: {
        column: { type: "string", description: "Column name; defaults to the active column" },
        dir: { type: "string", enum: ["asc", "desc"], description: "Sort direction, default asc" },
      },
      run: args => {
        const columnArg = actionString(args, "column") ?? actionString(args, "name")
        let column: string
        if (columnArg === undefined) {
          const activeCol = explorer.table.columns[Math.min(explorer.activeColumn, Math.max(explorer.table.columns.length - 1, 0))]
          if (!activeCol) throw new Error("no columns to sort")
          column = activeCol.name
        } else {
          const index = Number(columnArg)
          const byIndex = Number.isInteger(index) ? explorer.table.columns[Math.trunc(index)] : undefined
          const byName = explorer.table.columns.find(entry => entry.name === columnArg)
          const chosen = byName ?? byIndex
          if (!chosen) throw new Error(`unknown column: ${columnArg}`)
          column = chosen.name
        }
        const dirRaw = (actionString(args, "dir") ?? actionString(args, "direction") ?? "asc").toLowerCase()
        if (dirRaw !== "asc" && dirRaw !== "desc") throw new Error('dir must be "asc" or "desc"')
        const next: SortState = { column, dir: dirRaw }
        explorer.setSort(next)
        return { sort: next }
      },
    },
    {
      name: "explorer.sort.clear",
      summary: "Clear sorting and restore the original row order",
      run: () => {
        explorer.setSort(null)
        return { sort: null }
      },
    },
    {
      name: "explorer.page.next",
      summary: "Load the next page of rows (Ctrl+F)",
      run: () => {
        explorer.nextPage()
        return { requested: "next" }
      },
    },
    {
      name: "explorer.page.prev",
      summary: "Load the previous page of rows (Ctrl+B)",
      run: () => {
        explorer.prevPage()
        return { requested: "prev" }
      },
    },
    {
      name: "explorer.page.setSize",
      summary: "Change the page size (10-5000 rows)",
      mutating: true,
      args: { size: { type: "number", required: true, description: "Rows per page, 10..5000" } },
      run: args => {
        const size = actionNumber(args, "size", true)!
        if (!Number.isFinite(size) || size < 10 || size > 5000) {
          throw new Error("page size must be between 10 and 5000")
        }
        explorer.setPageSize(Math.floor(size))
        toasts.push("info", `page size ${Math.floor(size)}`)
        return { pageSize: Math.floor(size) }
      },
    },

    /* Search */
    {
      name: "explorer.search.open",
      summary: "Open the / row search input",
      run: () => {
        openSearch()
        return { open: true }
      },
    },
    {
      name: "explorer.search.set",
      summary: "Set the search query directly (also updates an open buffer)",
      args: {
        query: { type: "string", required: true },
        text: { type: "string", description: "Alias for query" },
      },
      run: args => {
        const query = actionString(args, "query") ?? actionString(args, "text") ?? actionString(args, "q")
        if (query === undefined) throw new Error("missing required argument: query")
        searchBuffer.current = query
        explorer.setSearch(query)
        bumpSearch(value => value + 1)
        return { query, matches: explorer.searchCount }
      },
    },
    {
      name: "explorer.search.type",
      summary: "Type text into the open / search buffer",
      args: { text: { type: "string", required: true } },
      run: args => {
        requireSearchOpen()
        const text = actionString(args, "text", true)!
        searchBuffer.current += text
        explorer.setSearch(searchBuffer.current)
        bumpSearch(value => value + 1)
        return { buffer: searchBuffer.current }
      },
    },
    {
      name: "explorer.search.backspace",
      summary: "Delete the last character in the open search buffer",
      run: () => {
        requireSearchOpen()
        searchBuffer.current = searchBuffer.current.slice(0, -1)
        explorer.setSearch(searchBuffer.current)
        bumpSearch(value => value + 1)
        return { buffer: searchBuffer.current }
      },
    },
    {
      name: "explorer.search.next",
      summary: "Jump to the next matching row in the active filter (n)",
      run: () => {
        if (explorer.search.trim()) pressVimKey("j")
        return { moved: explorer.search.trim() !== "" }
      },
    },
    {
      name: "explorer.search.prev",
      summary: "Jump to the previous matching row in the active filter (N)",
      run: () => {
        if (explorer.search.trim()) pressVimKey("k")
        return { moved: explorer.search.trim() !== "" }
      },
    },
    {
      name: "explorer.search.close",
      summary: "Close the search input, committing the buffer by default",
      args: {
        commit: { type: "boolean", description: "true keeps the query; false cancels it (default true)" },
      },
      run: args => {
        const commit = actionBoolean(args, "commit", true)
        if (searchOpenRef.current) {
          closeSearch(commit)
          if (!commit) searchBuffer.current = ""
        } else if (!commit) {
          searchBuffer.current = ""
          explorer.setSearch("")
          bumpSearch(value => value + 1)
        }
        return { open: false, query: commit ? searchBuffer.current : "" }
      },
    },
    {
      name: "explorer.search.clear",
      summary: "Clear the search filter and close the search input if open",
      run: () => {
        if (searchOpenRef.current) closeSearch(false)
        else {
          searchBuffer.current = ""
          explorer.setSearch("")
          bumpSearch(value => value + 1)
        }
        return { query: "" }
      },
    },

    /* Overlays: preview, cell viewer, schema and text viewer */
    {
      name: "explorer.preview.open",
      summary: "Open the row preview panel (Enter)",
      run: () => {
        setPreviewOpen(true)
        return { previewOpen: true }
      },
    },
    {
      name: "explorer.preview.close",
      summary: "Close the row preview panel",
      run: () => {
        setPreviewOpen(false)
        return { previewOpen: false }
      },
    },
    {
      name: "explorer.preview.toggle",
      summary: "Toggle the row preview panel",
      run: () => {
        setPreviewOpen(current => !current)
        return { previewOpen: !previewOpen }
      },
    },
    {
      name: "explorer.viewer.open",
      summary: "Open the full-value cell viewer for the active cell (e)",
      run: () => {
        /* The human e binding only opens when the cell overflows its column;
           an explicit action always honors the request for the active cell. */
        openViewer()
        setViewerOffset(0)
        setViewerOpen(true)
        return { viewerOpen: true }
      },
    },
    {
      name: "explorer.viewer.close",
      summary: "Close the full-value cell viewer",
      run: () => {
        setViewerOpen(false)
        return { viewerOpen: false }
      },
    },
    {
      name: "explorer.viewer.scroll",
      summary: "Scroll the full-value cell viewer",
      args: {
        direction: { type: "string", enum: ["up", "down"] },
        delta: { type: "number" },
        count: { type: "number" },
      },
      run: args => {
        const delta = actionMove(args, { positive: ["down", "j"], negative: ["up", "k"] })
        scrollViewer(delta)
        return { viewerOffset: viewerOffset + delta }
      },
    },
    {
      name: "explorer.viewer.jump",
      summary: "Jump the cell viewer to the first or last lines",
      args: { position: { type: "string", required: true, enum: ["first", "last"] } },
      run: args => {
        jumpViewer(actionPosition(actionString(args, "position")))
        return { position: actionString(args, "position") }
      },
    },
    {
      name: "explorer.schema.open",
      summary: "Open the schema/DDL viewer for the current table (D)",
      run: () => {
        openSchema()
        return { schema: true }
      },
    },
    {
      name: "explorer.textViewer.open",
      summary: "Open the plain-text viewer with custom text",
      args: {
        title: { type: "string", required: true },
        text: { type: "string", required: true },
      },
      run: args => {
        openTextViewer(actionString(args, "title", true)!, actionString(args, "text", true)!)
        return { opened: true }
      },
    },
    {
      name: "explorer.textViewer.close",
      summary: "Close the schema or text viewer overlay",
      run: () => {
        setTextViewer(null)
        return { closed: true }
      },
    },
    {
      name: "explorer.textViewer.scroll",
      summary: "Scroll the schema or text viewer",
      args: {
        direction: { type: "string", enum: ["up", "down"] },
        delta: { type: "number" },
        count: { type: "number" },
      },
      run: args => {
        const delta = actionMove(args, { positive: ["down", "j"], negative: ["up", "k"] })
        scrollTextViewer(delta)
        return { offset: textViewerOffset + delta }
      },
    },
    {
      name: "explorer.textViewer.jump",
      summary: "Jump the schema or text viewer to the first or last lines",
      args: { position: { type: "string", required: true, enum: ["first", "last"] } },
      run: args => {
        jumpTextViewer(actionPosition(actionString(args, "position")))
        return { position: actionString(args, "position") }
      },
    },

    /* Vim mode / visual selection */
    {
      name: "explorer.vim.pressKey",
      summary: "Send a grid Vim key (j/k/g/G/V/v/escape/etc.) through the vim state machine",
      args: {
        key: { type: "string", required: true, description: "Vim key such as j, k, g, G, V, escape" },
        name: { type: "string", description: "Alias for key" },
      },
      run: args => {
        const key = actionString(args, "key") ?? actionString(args, "name")
        if (key === undefined) throw new Error("missing required argument: key")
        pressVimKey(key)
        return { key }
      },
    },
    {
      name: "explorer.vim.enterVisual",
      summary: "Enter linewise visual row selection (V)",
      run: () => {
        enterVisualMode()
        return { visual: true }
      },
    },
    {
      name: "explorer.vim.exitVisual",
      summary: "Leave visual mode / clear the grid selection",
      run: () => {
        vim.pressKey("escape")
        return { visual: false }
      },
    },
    {
      name: "explorer.selection.clear",
      summary: "Clear any active grid selection and pending delete chord",
      run: () => {
        clearDelete()
        vim.pressKey("escape")
        return { cleared: true }
      },
    },

    /* Finder */
    {
      name: "explorer.finder.open",
      summary: "Open the fuzzy finder to jump to a table, database, or project (space)",
      run: () => {
        openFinder()
        return { open: true }
      },
    },
    {
      name: "explorer.finder.close",
      summary: "Close the finder",
      run: () => {
        closeFinder()
        return { open: false }
      },
    },
    {
      name: "explorer.finder.setQuery",
      summary: "Replace the finder query",
      args: {
        query: { type: "string", required: true },
        text: { type: "string", description: "Alias for query" },
      },
      run: args => {
        requireFinderOpen()
        const query = actionString(args, "query") ?? actionString(args, "text")
        if (query === undefined) throw new Error("missing required argument: query")
        finderQueryRef.current = query
        setFinderQuery(query)
        setFinderCursor(0)
        return { query }
      },
    },
    {
      name: "explorer.finder.type",
      summary: "Append text to the finder query",
      args: { text: { type: "string", required: true } },
      run: args => {
        requireFinderOpen()
        const text = actionString(args, "text", true)!
        finderQueryRef.current += text
        setFinderQuery(finderQueryRef.current)
        setFinderCursor(0)
        return { query: finderQueryRef.current }
      },
    },
    {
      name: "explorer.finder.backspace",
      summary: "Delete the last character of the finder query",
      run: () => {
        requireFinderOpen()
        finderQueryRef.current = finderQueryRef.current.slice(0, -1)
        setFinderQuery(finderQueryRef.current)
        setFinderCursor(0)
        return { query: finderQueryRef.current }
      },
    },
    {
      name: "explorer.finder.move",
      summary: "Move the finder cursor up or down",
      args: {
        direction: { type: "string", enum: ["up", "down"] },
        delta: { type: "number" },
        count: { type: "number" },
      },
      run: args => {
        requireFinderOpen()
        if (finderMatches.length === 0) return { cursor: 0 }
        const delta = actionMove(args, {
          positive: ["down", "next"],
          negative: ["up", "previous", "prev"],
          defaultSign: 1,
        })
        const step: -1 | 1 = delta >= 0 ? 1 : -1
        for (let index = 0; index < Math.abs(delta); index += 1) finderMove(step)
        return { delta }
      },
    },
    {
      name: "explorer.finder.enter",
      summary: "Activate the highlighted finder match (jump)",
      run: () => {
        requireFinderOpen()
        jumpFinder()
        return { jumped: true }
      },
    },
    {
      name: "explorer.finder.jump",
      summary: "Alias for explorer.finder.enter: activate the highlighted match",
      run: () => {
        requireFinderOpen()
        jumpFinder()
        return { jumped: true }
      },
    },

    /* SQL console */
    {
      name: "explorer.console.open",
      summary: "Open the SQL console (Q)",
      run: () => {
        openConsole()
        return { open: consoleOpenRef.current }
      },
    },
    {
      name: "explorer.console.close",
      summary: "Close the SQL console and flush its draft",
      run: () => {
        if (consoleOpenRef.current) closeConsole()
        return { open: false }
      },
    },
    {
      name: "explorer.console.setText",
      summary: "Replace the SQL console buffer",
      args: {
        text: { type: "string", required: true },
        mode: { type: "string", enum: ["normal", "insert", "visual"], description: "Optional editor mode" },
      },
      run: args => {
        requireConsoleOpen()
        const text = actionString(args, "text", true)!
        const rawMode = actionString(args, "mode")
        let mode: "normal" | "insert" | "visual" | undefined
        if (rawMode !== undefined) {
          if (rawMode !== "normal" && rawMode !== "insert" && rawMode !== "visual") {
            throw new Error("mode must be normal, insert, or visual")
          }
          mode = rawMode
        }
        applyConsoleEditor(replaceConsoleEditorText(consoleEditorRef.current, text, mode))
        return { text }
      },
    },
    {
      name: "explorer.console.type",
      summary: "Insert text into the SQL console buffer",
      args: { text: { type: "string", required: true } },
      run: args => {
        requireConsoleOpen()
        const text = actionString(args, "text", true)!
        applyConsoleEditor(pasteConsoleEditorText(consoleEditorRef.current, text))
        return { text, length: consoleEditorText(consoleEditorRef.current).length }
      },
    },
    {
      name: "explorer.console.backspace",
      summary: "Backspace in the SQL console using its current mode",
      run: () => {
        requireConsoleOpen()
        handleTextKey({ name: "backspace" })
        return { text: consoleEditorText(consoleEditorRef.current) }
      },
    },
    {
      name: "explorer.console.run",
      summary: "Run the SQL currently in the console and close it (Ctrl+Enter)",
      mutating: true,
      run: () => {
        requireConsoleOpen()
        runConsole()
        return { ran: true }
      },
    },
    {
      name: "explorer.console.execute",
      summary: "Execute SQL directly against the active connection (closing the console if open)",
      mutating: true,
      args: { sql: { type: "string", required: true } },
      run: args => {
        const sql = actionString(args, "sql", true)!
        if (consoleOpenRef.current) closeConsole()
        explorer.runQuery(sql)
        return { sql }
      },
    },
    {
      name: "explorer.console.history",
      summary: "Recall previous/older or next/newer SQL console history",
      args: {
        direction: {
          type: "string",
          enum: ["older", "newer", "prev", "next"],
          description: "older/prev or newer/next (default older); numeric -1/1 also accepted",
        },
        delta: { type: "number", description: "Alias for direction: -1 older, 1 newer" },
        count: { type: "number", description: "Number of steps (default 1)" },
      },
      run: args => {
        requireConsoleOpen()
        const raw = args.direction ?? args.delta
        let direction: -1 | 1
        if (raw === undefined || raw === null) direction = -1
        else if (typeof raw === "number") direction = raw > 0 ? 1 : -1
        else {
          const normalized = String(raw).trim().toLowerCase()
          if (normalized === "newer" || normalized === "next" || normalized === "1" || normalized === "forward") {
            direction = 1
          } else if (normalized === "older" || normalized === "prev" || normalized === "previous" || normalized === "-1" || normalized === "back") {
            direction = -1
          } else {
            throw new Error('direction must be "older" or "newer"')
          }
        }
        const count = Math.max(1, Math.min(100, Math.trunc(actionNumber(args, "count") ?? 1)))
        for (let step = 0; step < count; step += 1) recallHistory(direction)
        return { direction: direction === 1 ? "newer" : "older", steps: count }
      },
    },
    {
      name: "explorer.console.externalEditor",
      summary: "Open the SQL console buffer in $EDITOR (Ctrl+E)",
      run: () => {
        requireConsoleOpen()
        editConsoleInEditor()
        return { opened: true }
      },
    },
    {
      name: "explorer.console.key",
      summary: "Send a routed key event to the open console (or its text owner)",
      args: {
        name: { type: "string", required: true, description: "Key name such as escape, return, p, v" },
        key: { type: "string", description: "Alias for name" },
        ctrl: { type: "boolean" },
        meta: { type: "boolean" },
        shift: { type: "boolean" },
        option: { type: "boolean" },
      },
      run: args => {
        requireConsoleOpen()
        const name = actionString(args, "name") ?? actionString(args, "key")
        if (name === undefined) throw new Error("missing required argument: name")
        const event: RoutedKey = {
          name,
          ctrl: actionBoolean(args, "ctrl"),
          meta: actionBoolean(args, "meta"),
          shift: actionBoolean(args, "shift"),
          option: actionBoolean(args, "option"),
        }
        const handled = handleTextKey(event)
        return { handled }
      },
    },

    /* SQL row/table data operations and file I/O */
    {
      name: "explorer.row.edit",
      summary: "Edit the current row through the human $EDITOR flow (i)",
      mutating: true,
      run: () => {
        editCurrentRow()
        return { opened: true }
      },
    },
    {
      name: "explorer.row.insert",
      summary: "Open the insert-row $EDITOR form (o)",
      mutating: true,
      run: () => {
        insertCurrentRow(false)
        return { opened: true }
      },
    },
    {
      name: "explorer.row.duplicate",
      summary: "Open the duplicate-row $EDITOR form pre-filled from the cursor row (O)",
      mutating: true,
      run: () => {
        insertCurrentRow(true)
        return { opened: true }
      },
    },
    {
      name: "explorer.row.delete",
      summary: "Delete one row from the open table via explorer.deleteRows",
      mutating: true,
      requiresConfirmation: true,
      args: {
        index: { type: "number", description: "Row index; defaults to the cursor" },
        row: { type: "json", description: "Row object to delete" },
      },
      run: args => {
        const row = resolveRowArg(args)
        explorer.deleteRows([row])
        return { requested: 1 }
      },
    },
    {
      name: "explorer.rows.delete",
      summary: "Delete rows from the open table via explorer.deleteRows",
      mutating: true,
      requiresConfirmation: true,
      args: {
        rows: { type: "json", description: "Array of row objects" },
        indices: { type: "json", description: "Array of row indices" },
        selection: { type: "boolean", description: "Use the visual selection if no rows/indices are given" },
      },
      run: args => {
        const rows = resolveRowsArg(args)
        explorer.deleteRows(rows)
        return { requested: rows.length }
      },
    },
    {
      name: "explorer.row.save",
      summary: "Save changed columns of a row through explorer.saveRow",
      mutating: true,
      args: {
        row: { type: "json", description: "Row object; defaults to the cursor row" },
        updates: { type: "json", required: true, description: "Array of {column, param}" },
      },
      run: args => {
        const row = resolveRowArg(args)
        const updates = sqlUpdatesArg(args)
        explorer.saveRow(row, updates)
        return { updates: updates.length }
      },
    },
    {
      name: "explorer.rows.insert",
      summary: "Insert one or more parameterized rows via explorer.insertRows",
      mutating: true,
      args: {
        statements: { type: "json", description: "Array of {sql, params}" },
        sql: { type: "string", description: "Single parameterized SQL statement" },
        params: { type: "json", description: "Parameters for sql (array)" },
      },
      run: args => {
        const statements = insertStatementsArg(args)
        explorer.insertRows(statements)
        return { statements: statements.length }
      },
    },
    {
      name: "explorer.query.run",
      summary: "Run ad-hoc SQL and show the result grid",
      mutating: true,
      args: { sql: { type: "string", required: true } },
      run: args => {
        const sql = actionString(args, "sql", true)!
        explorer.runQuery(sql)
        return { sql }
      },
    },
    {
      name: "explorer.export",
      summary: "Export the current result page to a file",
      mutating: true,
      args: {
        format: { type: "string", required: true, enum: [...EXPORT_FORMATS] },
        target: { type: "string", description: "Output file path" },
        path: { type: "string", description: "Alias for target" },
      },
      run: args => {
        const format = actionFormat(args)
        const target = actionString(args, "target") ?? actionString(args, "path")
        exportCurrent(format, target)
        return { format, target: target ?? null }
      },
    },
    {
      name: "explorer.importCsv",
      summary: "Import CSV rows from a file into the open table",
      mutating: true,
      args: {
        path: { type: "string", required: true },
        file: { type: "string", description: "Alias for path" },
      },
      run: args => {
        const path = actionString(args, "path") ?? actionString(args, "file")
        if (path === undefined) throw new Error("missing required argument: path")
        importCsvFile(path)
        return { path }
      },
    },
    {
      name: "explorer.copy.rows",
      summary: "Copy the current selection or cursor row as Markdown (y)",
      run: () => {
        copyRows()
        return { copied: true }
      },
    },
    {
      name: "explorer.copy.rowsAs",
      summary: "Copy the current selection or cursor row in a data format",
      args: {
        format: { type: "string", required: true, enum: [...EXPORT_FORMATS] },
      },
      run: args => {
        copyRowsAs(actionFormat(args))
        return { copied: true }
      },
    },
    {
      name: "explorer.copy.activeCell",
      summary: "Copy the active field's full value (y in preview/viewer)",
      run: () => {
        copyActiveCell()
        return { copied: true }
      },
    },
    {
      name: "explorer.copy.previewRow",
      summary: "Copy the previewed row as a padded Markdown table (Y in preview)",
      run: () => {
        copyPreviewRow()
        return { copied: true }
      },
    },
    {
      name: "explorer.copy.textViewer",
      summary: "Copy the schema/DDL or plain-text viewer document (y in viewer)",
      run: () => {
        copyTextViewer()
        return { copied: true }
      },
    },
    {
      name: "explorer.showLogs",
      summary: "Open the error log in the text viewer (:logs)",
      run: () => {
        showLogs()
        return { opened: true }
      },
    },
    {
      name: "explorer.showHistory",
      summary: "Open this connection's query history in the text viewer (:history)",
      run: () => {
        showHistory()
        return { opened: true }
      },
    },

    /* Redis */
    {
      name: "redis.openKeyspace",
      summary: "Open the Redis keyspace browser",
      run: () => {
        requireRedis()
        explorer.openTable("keys")
        return { view: "keys" }
      },
    },
    {
      name: "redis.openKey",
      summary: "Open a Redis key's value view",
      args: {
        key: { type: "string", required: true },
        name: { type: "string", description: "Alias for key" },
      },
      run: args => {
        requireRedis()
        const key = actionString(args, "key") ?? actionString(args, "name")
        if (key === undefined) throw new Error("missing required argument: key")
        explorer.openRedisKey(key)
        return { key }
      },
    },
    {
      name: "redis.scroll",
      summary: "Scroll a Redis string/JSON value or stream panel",
      args: {
        direction: { type: "string", enum: ["up", "down"], description: "Scroll direction" },
        delta: { type: "number", description: "Signed line delta" },
        count: { type: "number", description: "Repeat count with direction" },
      },
      run: args => {
        requireRedis()
        const delta = actionMove(args, { positive: ["down", "j"], negative: ["up", "k"], defaultSign: 1 })
        scrollRedis(delta)
        return { delta }
      },
    },
    {
      name: "redis.jump",
      summary: "Jump a Redis string/JSON value or stream panel to the first or last line",
      args: { position: { type: "string", required: true, enum: ["first", "last"] } },
      run: args => {
        requireRedis()
        const position = actionPosition(actionString(args, "position"))
        jumpRedis(position)
        return { position }
      },
    },
    {
      name: "redis.backToKeys",
      summary: "Return from an open Redis key to the keyspace browser (Esc)",
      run: () => {
        requireRedis()
        explorer.backToRedisKeys()
        return { view: "keys" }
      },
    },
    {
      name: "redis.renameKey",
      summary: "Rename a Redis key",
      mutating: true,
      args: {
        oldKey: { type: "string", description: "Existing key; defaults to the open/selected key" },
        key: { type: "string", description: "Alias for oldKey" },
        newKey: { type: "string", required: true },
      },
      run: args => {
        requireRedis()
        const oldKey = actionString(args, "oldKey") ?? actionString(args, "key") ?? selectedRedisKey()
        if (oldKey === null) throw new Error("no Redis key selected")
        const newKey = actionString(args, "newKey", true)!
        explorer.renameRedisKey(oldKey, newKey)
        return { oldKey, newKey }
      },
    },
    {
      name: "redis.createKeyDraft",
      summary: "Create a Redis key from a structured draft or JSON string",
      mutating: true,
      args: {
        draft: { type: "json", description: "Draft object or JSON string matching the create form" },
        key: { type: "string", description: "Key name when not passing draft" },
        type: { type: "string", enum: ["string", "hash", "list", "set", "zset"] },
        value: { type: "string", description: "String value for type=string" },
        entries: { type: "json", description: "Entries for collection types" },
        ttl: { type: "number", description: "TTL seconds, -1 for no expiry" },
      },
      run: createRedisKeyDraft,
    },
    {
      name: "redis.setTtl",
      summary: "Set or clear a Redis key's expiry",
      mutating: true,
      args: {
        key: { type: "string", description: "Key name; defaults to the open/selected key" },
        ttl: { type: "number", required: true, description: "Seconds, or -1 to persist" },
      },
      run: args => {
        requireRedis()
        const key = actionString(args, "key") ?? selectedRedisKey()
        if (key === null) throw new Error("no Redis key selected")
        const ttl = actionNumber(args, "ttl", true)!
        if (!Number.isInteger(ttl) || ttl < -1 || ttl === 0) {
          throw new Error("ttl must be an integer: -1 or a positive number of seconds")
        }
        explorer.setRedisTtl(key, ttl)
        return { key, ttl }
      },
    },
    {
      name: "redis.deleteKey",
      summary: "Delete a Redis key",
      mutating: true,
      requiresConfirmation: true,
      args: {
        key: { type: "string", description: "Key name; defaults to the open/selected key" },
        name: { type: "string", description: "Alias for key" },
      },
      run: args => {
        requireRedis()
        const explicit = actionString(args, "key") ?? actionString(args, "name")
        if (explicit !== undefined) {
          explorer.deleteRedisKeyByName(explicit)
          return { key: explicit }
        }
        const view = explorer.redisView
        if (view?.kind === "key") {
          const key = explorer.redisInfo?.key ?? view.key
          explorer.deleteRedisKey()
          return { key }
        }
        const selected = selectedRedisKey()
        if (selected === null) throw new Error("no Redis key selected")
        explorer.deleteRedisKeyByName(selected)
        return { key: selected }
      },
    },
    {
      name: "redis.deleteRows",
      summary: "Delete Redis collection rows or selected keys from the keyspace",
      mutating: true,
      requiresConfirmation: true,
      args: {
        rows: { type: "json", description: "Array of row objects" },
        indices: { type: "json", description: "Array of row indices" },
        selection: { type: "boolean", description: "Use the visual selection if no rows/indices are given" },
      },
      run: args => {
        requireRedis()
        const rows = resolveRowsArg(args)
        explorer.deleteRedisRows(rows)
        return { requested: rows.length }
      },
    },
    {
      name: "redis.saveText",
      summary: "Save a string/JSON Redis value",
      mutating: true,
      args: { text: { type: "string", required: true } },
      run: args => {
        requireRedis()
        const text = actionString(args, "text", true)!
        explorer.saveRedisText(text)
        return { saved: true }
      },
    },
    {
      name: "redis.saveRow",
      summary: "Save changed fields of a Redis collection row",
      mutating: true,
      args: {
        row: { type: "json", description: "Row object; defaults to the cursor row" },
        updates: { type: "json", required: true, description: "Array of {column, param}" },
      },
      run: args => {
        requireRedis()
        const row = resolveRowArg(args)
        const updates = redisUpdatesArg(args)
        explorer.saveRedisRow(row, updates)
        return { updates: updates.length }
      },
    },
    {
      name: "redis.command",
      summary: "Run a raw Redis command and show its reply in the text viewer",
      mutating: true,
      args: {
        command: { type: "string", required: true, description: "Redis command line" },
        line: { type: "string", description: "Alias for command" },
      },
      run: args => {
        requireRedis()
        const line = actionString(args, "command") ?? actionString(args, "line")
        if (line === undefined) throw new Error("missing required argument: command")
        explorer.runRedisCommand(line, openTextViewer)
        return { command: line }
      },
    },
    {
      name: "redis.copyValue",
      summary: "Copy the whole Redis string/JSON value or stream entries (y)",
      run: () => {
        requireRedis()
        copyRedisCustomView()
        return { copied: true }
      },
    },
    {
      name: "redis.edit",
      summary: "Open the human edit flow for the current Redis key/value/row (i)",
      mutating: true,
      run: () => {
        requireRedis()
        editCurrentRow()
        return { opened: true }
      },
    },
    {
      name: "redis.editTtl",
      summary: "Open the human TTL editor for the selected/open Redis key (T)",
      mutating: true,
      run: () => {
        requireRedis()
        editRedisTtl()
        return { opened: true }
      },
    },
    {
      name: "redis.createKey",
      summary: "Create a Redis key from a draft (or open the new-key editor if no draft is given)",
      mutating: true,
      args: {
        draft: { type: "json", description: "Draft object or JSON string matching the create form" },
        key: { type: "string", description: "Key name when creating directly" },
        type: { type: "string", enum: ["string", "hash", "list", "set", "zset"] },
        value: { type: "string", description: "String value for type=string" },
        entries: { type: "json", description: "Entries for collection types" },
        ttl: { type: "number", description: "TTL seconds, -1 for no expiry" },
      },
      run: args => {
        requireRedis()
        if (args.draft === undefined && args.key === undefined && args.type === undefined) {
          createRedisKey()
          return { opened: true }
        }
        return createRedisKeyDraft(args)
      },
    },
    {
      name: "redis.createKeyEditor",
      summary: "Open the human new-key JSON editor in the keyspace (a)",
      mutating: true,
      run: () => {
        requireRedis()
        createRedisKey()
        return { opened: true }
      },
    },
  ]

  useAppController("explorer", {
    snapshot: explorerSnapshot,
    actions: explorerActions,
  })

  return (
    <box flexGrow={1} flexDirection="row" gap={1}>
      {sidebarVisible ? (
        <box
          width={SIDEBAR_WIDTH + 2}
          height="100%"
          border
          borderStyle="rounded"
          borderColor={focus === "sidebar" ? c.accent : c.grid}
          title={` ${SIDEBAR_PANE} projects `}
          titleColor={focus === "sidebar" ? c.accent : c.textMuted}
        >
          <Sidebar
            items={sidebar.items}
            cursor={sidebar.cursor}
            statuses={explorer.statuses}
            activeConnectionId={active?.connection.id}
            focus={focus === "sidebar"}
          />
        </box>
      ) : null}

      <box
        flexGrow={1}
        height="100%"
        flexDirection="column"
        border
        borderStyle="rounded"
        borderColor={focus === "table" ? c.accent : c.grid}
        title={` ${TABLE_PANE} ${tableName ? (explorer.redisView?.kind === "key" ? tableName : tableName.toUpperCase()) : "data"} `}
        titleColor={focus === "table" ? c.accent : c.textMuted}
      >
        {active?.database.engine === "rabbitmq" ? (
          <RabbitMqWorkspace active={active as ActiveExplorer} focused={focus === "table"} />
        ) : (
          <>
            <TableStrip
              tableName={tableName}
              detail={redisDetail}
              loading={loading}
              paneNumber={TABLE_PANE}
              compact={width < 120}
              offset={explorer.offset}
              rows={explorer.table.sortedRows.length}
              total={explorer.total}
              pageSize={explorer.pageSize}
              hasPrevPage={explorer.hasPrevPage}
              hasNextPage={explorer.hasNextPage}
            />
            {searchOpenRef.current ? (
              <SearchBar query={searchBuffer.current} matches={explorer.searchCount} availableWidth={Math.max(0, dataWidth + 1)} />
            ) : null}
            {error && dialog.dialog ? (
              <box flexGrow={1} />
            ) : error ? (
              <box flexGrow={1} alignItems="center" justifyContent="center">
                <text fg={c.error}>{error}</text>
              </box>
            ) : loading ? (
              <box flexGrow={1} alignItems="center" justifyContent="center">
                <LoadingIndicator label={tableName ? `loading ${tableName}…` : "connecting…"} />
              </box>
            ) : active ? (
              redisTextMode && explorer.redisPage?.text !== undefined ? (
                <RedisTextPanel
                  value={explorer.redisPage.text}
                  note={explorer.redisPage.note}
                  width={Math.max(0, dataWidth - 2)}
                  scrollRef={redisScrollRef}
                  json={redisJsonMode}
                />
              ) : redisStreamMode ? (
                <RedisStreamPanel
                  entries={explorer.redisPage?.entries ?? []}
                  width={Math.max(0, dataWidth - 2)}
                  scrollRef={redisScrollRef}
                />
              ) : (
                <DataTable
                  table={{ ...explorer.table, cursor: vim.cursor }}
                  viewportRows={viewportRows}
                  availableWidth={Math.max(0, dataWidth - 2)}
                  empty={redisKeyspace ? "no keys" : "no rows"}
                  activeColumn={explorer.table.columns[explorer.activeColumn]?.name ?? explorer.table.columns[0]?.name}
                  columnFocus={focus === "table"}
                  highlight={explorer.search.trim() || undefined}
                  selection={selectedRange}
                  minWidths={redisKeyspace ? REDIS_KEYS_MIN_WIDTHS : undefined}
                  cellDecoration={
                    redisKeyspace ? (row, column, value) => redisCellDecoration(c, row, column, value) : undefined
                  }
                />
              )
            ) : (
              <box flexGrow={1} alignItems="center" justifyContent="center">
                <text fg={c.textMuted}>select a connection in the sidebar to start browsing</text>
              </box>
            )}
          </>
        )}
      {consoleOpen ? (
        <SqlConsole
          state={consoleEditor}
          title={`SQL · ${active?.database.name ?? "console"}`}
          maxRows={Math.max(4, Math.min(14, height - 10))}
          paneWidth={dataWidth}
        />
      ) : null}
      {previewOpen && previewRow ? (
        <RowPreview
          tableName={tableName!}
          row={previewRow}
          columns={explorer.table.columns}
          primaryKey={tableInfo?.primaryKey ?? []}
          position={vim.cursor + 1}
          total={explorer.table.sortedRows.length}
          maxRows={previewMaxRows}
          activeColumn={viewerColumn ?? undefined}
          width={previewWidth}
          maxHeight={Math.max(8, height - 2)}
          truncated={explorer.table.columns.length > previewMaxRows}
        />
      ) : null}
      {viewerOpen && viewerRow && viewerColumn && viewerValue !== null ? (
        <CellViewer
          tableName={tableName!}
          columnName={viewerColumn}
          columnType={explorer.table.columns.find(column => column.name === viewerColumn)?.type}
          position={vim.cursor + 1}
          total={explorer.table.sortedRows.length}
          value={viewerValue}
          visibleRows={viewerMaxRows}
          offset={viewerOffset}
          width={cellWidth}
        />
      ) : null}
      {textViewer ? (
        textViewer.kind === "schema" && tableInfo ? (
          <SchemaViewer
            info={tableInfo}
            visibleRows={textViewerMaxRows}
            offset={textViewerOffset}
            width={viewerWidth}
            />
        ) : (
          <TextViewer
            title={textViewer.kind === "text" ? textViewer.title : ""}
            text={textViewer.kind === "text" ? textViewer.text : ""}
            visibleRows={textViewerMaxRows}
            offset={textViewerOffset}
            width={viewerWidth}
              closeHint="Esc close"
          />
        )
      ) : null}
      </box>
      {finderOpen ? (
        <FinderOverlay query={finderQuery} entries={finderMatches} cursor={finderCursor} loading={finderLoading} />
      ) : null}
      {explorer.agentActivity ? <AgentActivityBanner activity={explorer.agentActivity} /> : null}
    </box>
  )
}

/**
 * Multi-line SQL console. It is a modal card rather than a bottom strip so the
 * text never competes with the grid for rows; `ModalSurface` supplies the
 * scrim and the raised surface, while the explorer owns the buffer and keys.
 */
function SqlConsole({
  state,
  title,
  maxRows,
  paneWidth,
}: {
  state: ConsoleEditorState
  title: string
  maxRows: number
  paneWidth: number
}) {
  const theme = useTheme()
  const c = theme.colors
  const panelWidth = Math.max(40, Math.min(96, paneWidth - 4))
  const lines = consoleDisplayLines(state.buffer)
  /* Keep the cursor line in view without scrolling the whole buffer. */
  const start = Math.max(0, Math.min(state.buffer.row - maxRows + 2, lines.length - maxRows))
  const visible = lines.slice(start, start + maxRows)
  const modeLabel = state.mode.toUpperCase()
  const modeColor =
    state.mode === "insert" ? c.success : state.mode === "visual" ? c.warning : c.accent

  return (
    <box position="absolute" top={0} bottom={0} left={0} right={0} alignItems="center" flexDirection="column">
      <box position="absolute" top={0} bottom={0} left={0} right={0} backgroundColor={c.bgScrim} />
      <ModalSurface width={panelWidth} paddingY={1} marginTop={4} elevated>
        <box height={1} flexDirection="row">
          <text fg={c.accent}>{title}</text>
          <text fg={modeColor}> · {modeLabel}</text>
          <box flexGrow={1} />
          <text fg={c.textMuted}>Ctrl+Enter run</text>
        </box>
        <box height={1} />
        {visible.map((line, index) => (
          <box key={start + index} height={1} flexDirection="row">
            <text fg={c.textMuted}>{String(start + index + 1).padStart(3, " ")} │ </text>
            <text fg={c.textBright}>{line}</text>
          </box>
        ))}
        <box height={1} />
        <text fg={c.textMuted}>
          {state.mode === "normal"
            ? "i/a insert · v/V visual · dd/yy/cc · x · p/P paste · u undo · Esc close"
            : state.mode === "visual"
              ? "d/y/c act · o swap ends · Esc normal"
              : "Esc normal · Ctrl+E editor · Ctrl+P/N history"}
        </text>
        <text fg={c.textMuted}>Ctrl+V paste · Ctrl+J run · Esc normal · Esc again close</text>
      </ModalSurface>
    </box>
  )
}

function SearchBar({ query, matches, availableWidth }: { query: string; matches: number; availableWidth: number }) {
  const theme = useTheme()
  const c = theme.colors
  const matchesText = `${matches} matches`
  return (
    <box height={1} paddingX={1} flexDirection="row" alignItems="center" overflow="hidden">
      <text fg={c.accent}>/</text>
      <text fg={c.textBright}>{windowTail(query, availableWidth - 2 - 1 - 1 - matchesText.length - 1)}</text>
      <text fg={c.accent}>▍</text>
      <box flexGrow={1} />
      <text fg={c.textMuted}>{matchesText}</text>
    </box>
  )
}

/**
 * The open table, as a single tab.
 *
 * This used to be a scrolling strip with one tab per table in the database. On
 * a wide schema that meant a hundred tabs in a one-line scroller, and because
 * each tab was its own `<box marginRight={1}>` the layout engine placed every
 * box one column left of where it belonged, so neighbours overwrote each other's
 * last character and long runs fused into nonsense ("PROVIDERRICTEDCOUNTRY").
 * The strip also auto-panned to the active tab, which made a partial window of
 * the list look like the only tables that existed.
 *
 * None of that is worth solving when the answer is "show the open one": there is
 * exactly one tab, so there is no row to lay out and nothing to scroll. The full
 * table list already lives in the sidebar, where it is navigable.
 */
function TableStrip({
  tableName,
  detail,
  loading,
  paneNumber,
  compact,
  offset,
  rows,
  total,
  pageSize,
  hasPrevPage,
  hasNextPage,
}: {
  tableName: string | null
  /** Extra context (Redis type/length/TTL, keyspace DB) shown before paging. */
  detail?: string | null
  loading: boolean
  paneNumber: number
  compact: boolean
  offset: number
  rows: number
  total: number | null
  pageSize: number
  hasPrevPage: boolean
  hasNextPage: boolean
}) {
  const theme = useTheme()
  const c = theme.colors

  if (!tableName) {
    return (
      <box height={1} paddingX={1}>
        <text fg={c.textMuted}>{loading ? "connecting" : "no table open"}</text>
      </box>
    )
  }

  return (
    <box height={1} flexDirection="row" overflow="hidden">
      <box flexGrow={1} />
      {detail ? (
        <box height={1} paddingX={1} flexShrink={1} overflow="hidden">
          <text fg={c.textMuted} truncate>
            {detail}
          </text>
        </box>
      ) : null}
      {total !== null && total > pageSize ? (
        <box height={1} flexDirection="row" alignItems="center" paddingX={1}>
          <text fg={c.textMuted}>
            {compact ? `${offset + 1}–${offset + rows}/${total}` : `ROWS ${offset + 1}–${offset + rows} / ${total}`}
          </text>
          {!compact ? (
            <>
              <text fg={c.textMuted}> </text>
              <PageTrack offset={offset} pageSize={pageSize} total={total} />
            </>
          ) : null}
          <text fg={hasPrevPage ? c.accent : c.textMuted}>{compact ? " ‹" : "  ‹ ^b"}</text>
          <text fg={hasNextPage ? c.accent : c.textMuted}>{compact ? "  ›" : "   ^f ›"}</text>
        </box>
      ) : null}
    </box>
  )
}

function PageTrack({ offset, pageSize, total }: { offset: number; pageSize: number; total: number }) {
  const { colors: c } = useTheme()
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const ticks = Math.min(10, pages)
  const current = Math.min(ticks - 1, Math.floor((offset / pageSize / pages) * ticks))
  return (
    <box flexDirection="row">
      <text fg={c.accentMuted}>{"━".repeat(current)}</text>
      <text fg={c.accent}>●</text>
      <text fg={c.border}>{"─".repeat(Math.max(0, ticks - current - 1))}</text>
    </box>
  )
}
