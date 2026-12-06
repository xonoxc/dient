/**
 * Telescope-style finder overlay. Filters the finder index live as you type,
 * pans with the arrow keys, and jumps on Enter. The overlay is rendered as an
 * absolute strip near the top of the explorer; the explorer owns the keyboard
 * and state, this is the pure view.
 *
 * A translucent scrim dims the screen behind the panel, and the panel itself is
 * an elevated card (raised surface) so it reads as a layer on top of the table
 * rather than a hole punched through it.
 */
import { useTerminalDimensions } from "@opentui/react"
import { useTheme } from "@/theme-context"
import type { ThemeColors } from "@/theme"
import { fuzzyMatch, splitByPositions, type FuzzyMatch } from "@/finder/fuzzy"
import type { FinderEntry, FinderKind } from "@/finder/finder"
import { LoadingIndicator } from "@/ui/loading-indicator"
import { ModalSurface } from "@/ui/modal-surface"
import { windowTail } from "@/ui/text-window"

export interface FinderOverlayProps {
  readonly query: string
  readonly entries: ReadonlyArray<FinderEntry>
  readonly cursor: number
  readonly loading?: boolean
}

const KIND_TAG: Record<FinderKind, string> = { table: "tbl", db: "db ", project: "prj" }

const kindColor = (kind: FinderKind, c: ThemeColors) =>
  kind === "table" ? c.info : kind === "db" ? c.warning : c.accentMuted

export function FinderOverlay({ query, entries, cursor, loading = false }: FinderOverlayProps) {
  const theme = useTheme()
  const { width } = useTerminalDimensions()
  const c = theme.colors
  const panelWidth = Math.max(32, Math.min(70, width - 4))
  /* `ModalSurface`'s outer padding plus inner `paddingX={2}` leave this much;
     reserve the prompt, the cursor, and the right-aligned match count so the
     typed tail stays visible. */
  const contentWidth = panelWidth - 4
  const matchesText = loading ? "indexing…" : `${entries.length} matches`

  return (
    /* Full-bleed containing box: the panel is centered at the top while the
       scrim below covers every cell the explorer painted behind the overlay. */
    <box position="absolute" top={0} bottom={0} left={0} right={0} alignItems="center" flexDirection="column">
      <box position="absolute" top={0} bottom={0} left={0} right={0} backgroundColor={c.bgScrim} />
      <ModalSurface width={panelWidth} paddingY={1} marginTop={3} elevated>
        <box height={1} flexDirection="row" alignItems="center">
          <text fg={c.accent}>&gt; </text>
          <text fg={c.textBright}>{windowTail(query, contentWidth - 2 - 1 - matchesText.length - 1)}</text>
          <text fg={c.accent}>▍</text>
          <box flexGrow={1} />
          <text fg={c.textSubtle}>{matchesText}</text>
        </box>
        <box height={1} />
        {loading ? (
          <box height={1}>
            <LoadingIndicator label="searching your connections…" />
          </box>
        ) : entries.length === 0 ? (
          <box height={1}>
            <text fg={c.textSubtle}>no matches for "{query}"</text>
          </box>
        ) : (
          entries.map((entry, index) => (
            <FinderRow key={entry.id} entry={entry} selected={index === cursor} query={query} />
          ))
        )}
        <text fg={c.textSubtle}> type to filter · ↑/↓ move · Enter jump · Esc close </text>
      </ModalSurface>
    </box>
  )
}

function FinderRow({ entry, selected, query }: { entry: FinderEntry; selected: boolean; query: string }) {
  const theme = useTheme()
  const c = theme.colors
  const match = fuzzyMatch(query, entry.label) as FuzzyMatch | null
  const parts = match && match.positions.length > 0 ? splitByPositions(entry.label, match.positions) : null

  return (
    <box height={1} flexDirection="row" backgroundColor={selected ? c.bgHighlight : undefined}>
      <text fg={selected ? c.accent : c.textMuted} width={1}>
        {selected ? "▶" : " "}
      </text>
      <text fg={kindColor(entry.kind, c)} width={5}>
        {KIND_TAG[entry.kind]}
      </text>
      {parts ? (
        <box flexDirection="row">
          {parts.map((part, index) => (
            <text key={index} fg={part.matched ? c.accent : selected ? c.textBright : c.text}>
              {part.text}
            </text>
          ))}
        </box>
      ) : (
        <text fg={selected ? c.textBright : c.text}>{entry.label}</text>
      )}
      {entry.sub ? <text fg={c.textSubtle}> · {entry.sub}</text> : null}
    </box>
  )
}
