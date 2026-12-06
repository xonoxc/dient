/** Compact, truthful key reference for the current screen.
 *
 *  Every mode the app has is listed here — explorer, the RabbitMQ workspace,
 *  settings, and the `:` commands — and the list scrolls with j/k, so the
 *  reference stays complete instead of being trimmed to fit short terminals.
 */
import { useEffect, useMemo, useState } from "react"
import { useKeyboard, useTerminalDimensions } from "@opentui/react"
import { useTheme } from "@/theme-context"
import { useRouter } from "@/app-context"
import { ModalSurface } from "@/ui/modal-surface"
import { normalModeKey } from "@/ui/text-entry"

type Binding = readonly [string, string]

const EXPLORER: ReadonlyArray<Binding> = [
  ["j / k (↓ / ↑)", "move / scroll value"],
  ["gg / G", "first / last (or value ends)"],
  ["1 / 2", "focus sidebar / table"],
  ["\\", "toggle sidebar"],
  ["h / l", "scroll columns left / right"],
  ["← / →", "previous / next col"],
  ["Enter", "open key / preview row"],
  ["Esc", "back to Redis keys; cancel a running query"],
  ["i", "edit row/value; rename Redis key"],
  ["o / O", "insert row / duplicate current row"],
  ["a", "new Redis key ($EDITOR form)"],
  ["T", "set TTL on a Redis key ($EDITOR form)"],
  ["r", "reload current table/value"],
  ["dd / d", "delete row / visual selection"],
  ["e", "view full cell value"],
  ["D", "show table schema (columns, indexes, DDL)"],
  ["V", "start row selection"],
  ["y", "copy the selection"],
  ["] / [", "sort next / previous column (asc → desc → off)"],
  ["Q", "SQL console (Ctrl+Enter run, Esc close)"],
  ["Space", "open quick finder"],
  ["/", "filter current page"],
  ["n / N", "next / prev match"],
  ["Ctrl+f / Ctrl+b", "next / prev page"],
  ["Tab", "next connection"],
  ["s", "settings"],
  ["q", "quit"],
  ["?", "show this reference"],
]

const RABBITMQ: ReadonlyArray<Binding> = [
  ["Tab", "next tab (queues / exchanges / bindings / messages)"],
  ["Enter / m", "peek a queue's messages"],
  ["a", "create queue / exchange"],
  ["p", "publish a message"],
  ["b", "bind a queue to an exchange"],
  ["x", "purge a queue"],
  ["M", "move next ready message to another queue"],
  ["d", "delete queue / exchange"],
  ["u", "unbind a binding"],
  ["[ / ]", "move queue up / down"],
  ["s", "sort queues by name / messages"],
  ["o", "reverse message order"],
  ["y", "copy message payload"],
  ["i", "edit and republish a message"],
  ["S", "settings"],
  ["r", "refresh"],
]

const SETTINGS: ReadonlyArray<Binding> = [
  ["j / ↓", "move down"],
  ["k / ↑", "move up"],
  ["gg / G", "first / last"],
  ["1 / 2", "focus workspaces / details"],
  ["Enter", "expand / select"],
  ["a", "add database"],
  ["p", "paste connection URI"],
  ["Shift+P", "add project"],
  ["e", "edit project or database"],
  ["r", "rename project or database"],
  ["m", "move database to another project"],
  ["t", "test connection"],
  ["d", "delete"],
  ["Shift+E", "return to explorer"],
  ["?", "show this reference"],
]

const COMMANDS: ReadonlyArray<Binding> = [
  ["q", "quit (normal mode)"],
  [":e <table>", "open a table"],
  [":connect <name>", "switch database"],
  [":refresh", "reload current table"],
  [":schema", "show table schema"],
  [":export <fmt> [file]", "write rows as csv/tsv/json/insert"],
  [":import <file.csv>", "insert CSV rows into the open table"],
  [":copy <fmt>", "copy selection as csv/tsv/json/insert"],
  [":history", "show this connection's query history"],
  [":logs", "show the error log"],
  [":pagesize <n>", "rows per page (10–5000)"],
  [":theme dark|light|auto", "override the terminal theme"],
  [":redis <command>", "run a Redis command"],
  [":upgrade", "install pending update"],
  [":ignore-update", "skip pending update"],
  [":version", "show app version"],
  [":settings", "open settings"],
  [":help", "show this reference"],
  [":w", "flush pending changes"],
  [":q", "quit / back"],
]

export type HelpRow =
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "binding"; readonly keyName: string; readonly action: string }

/** The whole reference for one screen, flattened in display order. Exported
 *  so tests can assert completeness without scrolling a real terminal. */
export const helpRows = (isSettings: boolean): ReadonlyArray<HelpRow> => {
  const rows: HelpRow[] = []
  const pushSection = (heading: string, bindings: ReadonlyArray<Binding>): void => {
    rows.push({ kind: "heading", text: heading })
    for (const [keyName, action] of bindings) rows.push({ kind: "binding", keyName, action })
  }
  if (isSettings) {
    pushSection("SETTINGS", SETTINGS)
  } else {
    pushSection("EXPLORER", EXPLORER)
    pushSection("RABBITMQ WORKSPACE", RABBITMQ)
  }
  pushSection("COMMANDS", COMMANDS)
  return rows
}

/** Header, two rules, and the footer. The body gets the rest. */
const CHROME_ROWS = 4

/** Wide enough to let long command bindings breathe, capped so the card never
 *  reads as a second screen. */
const PANEL_MAX_WIDTH = 96
const PANEL_MIN_WIDTH = 24

export function HelpScreen() {
  const theme = useTheme()
  const router = useRouter()
  const { width, height } = useTerminalDimensions()
  const c = theme.colors

  const isSettings = router.screen === "settings"
  const rows = useMemo(() => helpRows(isSettings), [isSettings])

  const panelWidth = Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, width - 8))
  const contentWidth = Math.max(24, panelWidth - 4)
  const budget = Math.max(CHROME_ROWS + 1, height - 3)
  const visibleRows = Math.max(1, Math.min(rows.length, budget - CHROME_ROWS))
  const scrollable = rows.length > visibleRows
  const bodyWidth = contentWidth - (scrollable ? 2 : 0)
  const keyWidth = Math.min(20, Math.max(11, Math.floor(bodyWidth * 0.32)))
  const bindingCount = rows.reduce((total, row) => total + (row.kind === "binding" ? 1 : 0), 0)

  const [offset, setOffset] = useState(0)
  useEffect(() => {
    /* Reopening help, or toggling between screens, starts at the top. */
    setOffset(0)
  }, [router.helpOpen, isSettings])
  const top = Math.max(0, Math.min(offset, rows.length - visibleRows))

  useKeyboard(e => {
    if (!router.helpOpen) return
    const key = normalModeKey(e)
    if (key === "?" || key === "escape" || key === "Escape" || key === "\u001b") {
      router.closeHelp()
    } else if (key === "j" || key === "down") {
      setOffset(Math.min(rows.length - visibleRows, top + 1))
    } else if (key === "k" || key === "up") {
      setOffset(Math.max(0, top - 1))
    } else if (key === "g") {
      setOffset(0)
    } else if (key === "G") {
      setOffset(Math.max(0, rows.length - visibleRows))
    }
  })

  if (!router.helpOpen) return null

  const shown = rows.slice(top, top + visibleRows)

  return (
    <box position="absolute" top={0} bottom={0} left={0} right={0} alignItems="center" justifyContent="center">
      {/* A scrim, not an opaque background: the workspace stays visible behind
         the reference exactly like it does behind every other overlay. */}
      <box position="absolute" top={0} bottom={0} left={0} right={0} backgroundColor={c.bgScrim} />
      <ModalSurface width={panelWidth} maxHeight={budget} paddingY={1} elevated>
        <box height={1} flexDirection="row" alignItems="center">
          <text fg={c.accent}>dient</text>
          <text fg={c.textMuted}> · keybindings</text>
          <box flexGrow={1} />
          <text fg={c.textMuted}>
            {isSettings ? "settings" : "explorer"} · {bindingCount} keys
          </text>
        </box>
        <text fg={c.grid}>{"─".repeat(contentWidth)}</text>
        <box height={visibleRows} flexDirection="row" overflow="hidden">
          <box flexGrow={1} flexDirection="column" overflow="hidden">
            {shown.map((row, index) =>
              row.kind === "heading" ? (
                <HeadingRow key={`${top + index}-${row.text}`} text={row.text} width={bodyWidth} />
              ) : (
                <BindingRow
                  key={`${top + index}-${row.keyName}`}
                  keyName={row.keyName}
                  action={row.action}
                  keyWidth={keyWidth}
                />
              )
            )}
          </box>
          {scrollable ? <ScrollBar top={top} visibleRows={visibleRows} total={rows.length} /> : null}
        </box>
        <text fg={c.grid}>{"─".repeat(contentWidth)}</text>
        <box height={1} flexDirection="row" alignItems="center">
          <text fg={c.textMuted}>{scrollable ? "j/k scroll · g/G jump" : "all keys on one screen"}</text>
          <box flexGrow={1} />
          <text fg={c.textMuted}>? or Esc close</text>
        </box>
      </ModalSurface>
    </box>
  )
}

/** A section label with a hairline that runs to the edge of the column. */
function HeadingRow({ text, width }: { text: string; width: number }) {
  const { colors: c } = useTheme()
  const ruleWidth = Math.max(0, width - text.length - 1)
  return (
    <box height={1} flexDirection="row" overflow="hidden">
      <text fg={c.accent}>{text}</text>
      <text fg={c.grid}>{` ${"─".repeat(ruleWidth)}`}</text>
    </box>
  )
}

/** A slim thumb in the accent color, so a long reference reads as scrollable
 *  instead of as a wall of text with no end in sight. */
function ScrollBar({ top, visibleRows, total }: { top: number; visibleRows: number; total: number }) {
  const { colors: c } = useTheme()
  const thumbHeight = Math.max(1, Math.round((visibleRows * visibleRows) / total))
  const maxTop = Math.max(1, total - visibleRows)
  const thumbTop = Math.round((top / maxTop) * Math.max(0, visibleRows - thumbHeight))
  return (
    <box width={1} marginLeft={1} flexDirection="column">
      {Array.from({ length: visibleRows }, (_, index) => {
        const thumb = index >= thumbTop && index < thumbTop + thumbHeight
        return (
          <text key={index} fg={thumb ? c.accent : c.grid}>
            {thumb ? "┃" : "│"}
          </text>
        )
      })}
    </box>
  )
}

function BindingRow({ keyName, action, keyWidth }: { keyName: string; action: string; keyWidth: number }) {
  const { colors: c } = useTheme()
  return (
    <box height={1} flexDirection="row" overflow="hidden">
      <text fg={c.textBright} width={keyWidth + 2} truncate>
        {keyName}
      </text>
      <text fg={c.textMuted} truncate>
        {action}
      </text>
    </box>
  )
}
