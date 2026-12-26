/**
 * Explorer screen state. Owns the connection lifecycle (connect on demand,
 * disconnect on switch), the loaded table list, and the data for whichever
 * table is being viewed, plus what the sidebar shows (which nodes are
 * connected/errored).
 *
 * Every effect is run fire-and-forget from the hook (React is the frame loop,
 * Effect the service boundary), so hooks never block a render.
 */
import { useEffect, useMemo, useRef, useState } from "react"
import { Duration, Effect, Result, Fiber, Option } from "effect"
import { describeError } from "@/errors/describe"
import { useConfigRevision, useDialog, useReadOnly, useServices, useToasts } from "@/app-context"
import { useSidebar, type SidebarNode, type TablesByConnection } from "@/sidebar/use-sidebar"
import type { ConnectionStatus } from "@/connection/connection-manager"
import type { Connection, ConnectionId, Database, ProjectId } from "@/domain"
import type { ActiveConnection, ColumnInfo, QueryError } from "@/drivers/types"
import type { TableInfo } from "@/inspector/types"
import { cleanIdentifier } from "@/query/identifier"
import { isReadOnlySql } from "@/query/console"
import {
  AGENT_ACTION_DONE,
  AGENT_ACTION_FAILED,
  AGENT_ACTION_KIND,
  AGENT_ACTION_STARTED,
  decodeAgentActionDetail,
} from "@/query/agent-action"
import {
  AGENT_QUERY_ACTION,
  AGENT_QUERY_FAILED_ACTION,
  AGENT_QUERY_KIND,
  AGENT_QUERY_STARTED_ACTION,
  decodeAgentQueryDetail,
  previewAgentQuerySql,
  type AgentQueryDetail,
} from "@/query/agent-query"
import { parseRedisCommand, formatRedisReply } from "@/redis/command"
import { formatTtl } from "@/redis/format"
import type { RedisKeyDraft, RedisKeyInfo, RedisPage, RedisRowUpdate } from "@/redis/types"
import { useTable, type SortState, type UseTableResult } from "@/table/use-table"
import { rowMatches } from "@/table/filter"
import { parseTableViewState, serializeTableViewState, tableViewKey } from "@/explorer/view-state"

export type PanelFocus = "sidebar" | "table"

/**
 * Where a Redis connection currently is: the keyspace browser, or one open key.
 * The key's Redis type lives in `redisInfo`; string/stream/JSON keys render
 * their own panels while the collection types share the data table.
 */
export type RedisView = { readonly kind: "keys" } | { readonly kind: "key"; readonly key: string }

/**
 * Panes in left-to-right layout order. Number key N focuses `PANEL_ORDER[N - 1]`,
 * so the numbering always follows what the user sees rather than a separate
 * id table.
 */
export const PANEL_ORDER = ["sidebar", "table"] as const satisfies ReadonlyArray<PanelFocus>

export interface ActiveExplorer {
  readonly id: ConnectionId
  readonly connection: Connection
  readonly database: Database
}

/** Visible lifecycle of an agent CLI query or app-control action in this TUI.
 * The explorer renders this as a persistent banner so the user sees the agent
 * working, not just a grid that changes when the result lands. `action` is set
 * for app-control commands, which have no SQL statement to show. */
export interface AgentActivity {
  readonly phase: "running" | "done" | "failed"
  readonly sql: string
  readonly readOnly: boolean
  readonly action?: string
  readonly rowCount?: number
  readonly error?: string
}

export interface UseExplorerResult {
  readonly sidebar: ReturnType<typeof useSidebar>
  readonly focus: PanelFocus
  readonly setFocus: (focus: PanelFocus) => void
  readonly statuses: Readonly<Record<string, ConnectionStatus>>
  readonly active: ActiveExplorer | null
  readonly tables: ReadonlyArray<string>
  readonly loading: boolean
  readonly error: string | null
  readonly tableName: string | null
  readonly table: UseTableResult
  readonly tableInfo: TableInfo | null
  readonly total: number | null
  /** Redis keyspace/key view, or null for SQL connections. */
  readonly redisView: RedisView | null
  /** Metadata for the open Redis key (null in the keyspace browser). */
  readonly redisInfo: RedisKeyInfo | null
  /** The open Redis value page, with text/stream payloads for custom views. */
  readonly redisPage: RedisPage | null
  readonly openRedisKey: (key: string) => void
  readonly backToRedisKeys: () => void
  /** Milliseconds the last page fetch took, or null before the first one. */
  readonly lastQueryMs: number | null
  /** True when the session or the active connection refuses writes. */
  readonly readOnly: boolean
  /** True while the grid shows an ad-hoc query result, not a table page. */
  readonly queryMode: boolean
  /** Current (or recently finished) agent CLI query shown in the workspace
      banner, or null when idle. */
  readonly agentActivity: AgentActivity | null
  /** The active sort, if any; the grid header already draws its arrow. */
  readonly sort: SortState | null
  /** Row offset of the page currently loaded. */
  readonly offset: number
  /** How many rows a page holds. */
  readonly pageSize: number
  readonly hasNextPage: boolean
  readonly hasPrevPage: boolean
  /** Load the next page of rows. No-op on the last page. */
  readonly nextPage: () => void
  /** Load the previous page of rows. No-op on the first page. */
  readonly prevPage: () => void
  /** Change the page size (10..5000) and persist it. */
  readonly setPageSize: (size: number) => void
  /** Restore a sort without cycling through asc/desc. */
  readonly setSort: (sort: SortState | null) => void
  /** Column the horizontal cursor is on; persisted per table. */
  readonly activeColumn: number
  readonly setActiveColumn: (next: number | ((current: number) => number)) => void
  readonly search: string
  readonly setSearch: (query: string) => void
  readonly searchCount: number
  readonly selectActive: (index?: number, focusOnOpen?: PanelFocus) => void
  readonly openTable: (name: string) => void
  readonly cycleConnection: () => void
  /** Jump to a specific connection from the finder, expanding the containing
      project first if its (lazily loaded) tree has not reached it yet. The
      optional focus target moves the cursor into the data pane once the
      connection has loaded, which is what a finder jump expects. */
  readonly jumpToConnection: (projectId: ProjectId, connectionId: ConnectionId, focusOnOpen?: PanelFocus) => void
  readonly saveRow: (
    row: Record<string, unknown>,
    updates: ReadonlyArray<{ readonly column: string; readonly param: unknown }>
  ) => void
  /** Rename the open key (or a key selected in the keyspace). */
  readonly renameRedisKey: (oldKey: string, newKey: string) => void
  /** Create a new Redis key from the `a` form, then reload the keyspace. */
  readonly createRedisKey: (draft: RedisKeyDraft) => void
  /** Set or clear a Redis key's expiry and reload the current view. */
  readonly setRedisTtl: (key: string, ttl: number) => void
  /** Execute one `:redis` command and hand the formatted reply to the caller. */
  readonly runRedisCommand: (
    line: string,
    onResult: (title: string, text: string) => void,
    onError?: () => void
  ) => void
  /** Delete one or more rows from the open SQL table. */
  readonly deleteRows: (rows: ReadonlyArray<Record<string, unknown>>) => void
  /** Delete one or more Redis collection rows, or keys from the keyspace. */
  readonly deleteRedisRows: (rows: ReadonlyArray<Record<string, unknown>>) => void
  /** Delete the open Redis key entirely. */
  readonly deleteRedisKey: () => void
  /** Delete a specific Redis key by name (used from the keyspace). */
  readonly deleteRedisKeyByName: (key: string) => void
  /** Read the whole string/JSON value before handing it to `$EDITOR`. */
  readonly readRedisText: (onReady: (text: string) => void, onError?: () => void) => void
  /** Replace a string/RedisJSON value and refresh the open view. */
  readonly saveRedisText: (text: string) => void
  /** Apply changed fields of a collection row and refresh the open page. */
  readonly saveRedisRow: (row: Record<string, unknown>, updates: ReadonlyArray<RedisRowUpdate>) => void
  /** Insert one parameterized row, then reload the page and its count. */
  readonly insertRow: (statement: { readonly sql: string; readonly params: ReadonlyArray<unknown> }) => void
  /** Insert many parameterized rows in one pass (CSV import), then reload. */
  readonly insertRows: (statements: ReadonlyArray<{ readonly sql: string; readonly params: ReadonlyArray<unknown> }>) => void
  /** Run ad-hoc SQL and show its rows in the grid. */
  readonly runQuery: (sql: string) => void
  /** Cancel the in-flight page load or ad-hoc query. */
  readonly cancelQuery: () => void
}

const PAGE_SIZE = 200
/** Keep the running banner visible for a beat even when a fast query's start
    and finish arrive in the same poll batch. */
const AGENT_MIN_WORKING_MS = 500
/** How long the completed/failed agent island stays on screen. */
const AGENT_RESULT_VISIBLE_MS = 6_000
/** How long an app-control action's done/failed island stays on screen. */
const AGENT_ACTION_RESULT_VISIBLE_MS = 1_500

/**
 * Name the thing that failed to connect.
 *
 * The old title paired `target.label` with `target.database?.name`, but a
 * sidebar connection row is *labelled* with its database and a `Connection`
 * carries no name of its own, so the two were always identical and every
 * failure read `Connection "game_service · game_service" failed`. One
 * name is the whole truth here.
 */
const describeTarget = (target: SidebarNode): string => target.database?.name ?? target.label

/** Toast wording for an externally recorded CLI activity. Read-only query
    results carry their own dedicated result toast; write queries can still
    show the statement the agent ran. */
const activityToastText = (activity: {
  readonly kind: string
  readonly action: string
  readonly detail: string | null
}): string => {
  if (activity.kind === AGENT_QUERY_KIND && activity.action === AGENT_QUERY_ACTION) {
    const query = decodeAgentQueryDetail(activity.detail)
    return query ? `agent: query — ${previewAgentQuerySql(query.sql)}` : "agent: query"
  }
  return `agent: ${activity.action}`
}

export { rowMatches } from "@/table/filter"

const connectionSignature = (connection: Connection): string =>
  JSON.stringify([
    connection.id,
    connection.databaseId,
    connection.host,
    connection.port,
    connection.user,
    connection.password,
    connection.filename,
    connection.defaultDatabase,
    connection.tls,
    connection.tlsCa,
    connection.tlsCert,
    connection.tlsKey,
    connection.tlsRejectUnauthorized,
    connection.readOnly,
    connection.queryTimeoutMs,
  ])

export const useExplorer = (): UseExplorerResult => {
  const { configStore, connectionManager, schemaInspector, redisInspector, queryExecutor, errorLog } = useServices()
  const toasts = useToasts()
  const dialog = useDialog()
  const sessionReadOnly = useReadOnly()
  const { externalRevision, externalActivities } = useConfigRevision()
  /* Explorer remounts after settings; do not replay the last external batch
     (especially an old agent query result) when coming back. */
  const lastExternalRevision = useRef(externalRevision)

  const [focus, setFocus] = useState<PanelFocus>("sidebar")
  const [statuses, setStatuses] = useState<Record<string, ConnectionStatus>>({})
  const [active, setActive] = useState<ActiveExplorer | null>(null)
  const [tables, setTables] = useState<ReadonlyArray<string>>([])
  const [tableName, setTableName] = useState<string | null>(null)
  const [rows, setRows] = useState<ReadonlyArray<Record<string, unknown>>>([])
  const [columns, setColumns] = useState<ReadonlyArray<ColumnInfo>>([])
  const [tableInfo, setTableInfo] = useState<TableInfo | null>(null)
  const [total, setTotal] = useState<number | null>(null)
  const [redisView, setRedisView] = useState<RedisView | null>(null)
  const [redisInfo, setRedisInfo] = useState<RedisKeyInfo | null>(null)
  const [redisPage, setRedisPage] = useState<RedisPage | null>(null)
  const [redisNextToken, setRedisNextToken] = useState<string | null>(null)
  const [redisPageIndex, setRedisPageIndex] = useState(0)
  const redisViewRef = useRef<RedisView | null>(null)
  const redisNextTokenRef = useRef<string | null>(null)
  const redisPageIndexRef = useRef(0)
  const redisTokensRef = useRef<Array<string | null>>([null])
  /** Snapshot of the keyspace page a drill-down key was opened from, so Esc
   *  returns to the same SCAN cursor instead of jumping back to page one. */
  const redisKeysReturnRef = useRef<{
    readonly token: string | null
    readonly pageIndex: number
    readonly tokens: ReadonlyArray<string | null>
  } | null>(null)
  /* Rows are paged in the database, not in the view: one `SELECT ... LIMIT n
     OFFSET m` per page, so opening a table on a large production database never
     pulls the whole table into memory. */
  const [offset, setOffset] = useState(0)
  /* The page buttons read this rather than `offset`. Two presses inside one
     render see the same `offset` closure, so paging from state made a fast
     double Ctrl+f load page 2 twice and stall. */
  const offsetRef = useRef(0)
  const [loading, setLoading] = useState(false)
  /* Wall time of the last page fetch, measured from the request to the rows
     landing. A paged query against a large table can be orders of magnitude
     slower than one against a local file, and the difference is invisible
     until you wait for it. */
  const [lastQueryMs, setLastQueryMs] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  /* What the grid is showing: a table page, an ad-hoc query result, or nothing.
     Query results have no schema/PK, so row edit/delete and paging must not
     pretend otherwise. */
  const [resultKind, setResultKind] = useState<"table" | "query" | null>(null)
  /* Page size is user-configurable and persisted; the old fixed 200 stays the
     default so an upgrade does not change the shape of the app. */
  const [pageSize, setPageSizeState] = useState(PAGE_SIZE)
  const runningFiber = useRef<Fiber.Fiber<unknown, unknown> | null>(null)
  /* Recorded from both the page load and the connect/list-tables path: a user
     sitting on the sidebar has still made a round trip, and showing nothing
     there read as a missing feature rather than "no query yet". */
  const noteQueryMs = (startedAt: number) => setLastQueryMs(performance.now() - startedAt)
  const [search, setSearch] = useState("")
  /* Column cursor: rows are inspected whole, so this only scrolls a column
     into view. Kept here rather than in the screen so it can be persisted
     with the rest of the per-table view state. */
  const [activeColumn, setActiveColumnState] = useState(0)
  /* Bumping this re-polls the sidebar status dots. A failed connect neither
     changes the tree nor `active`, so without it the dot would stay ○ forever. */
  const [statusPoll, setStatusPoll] = useState(0)

  /* The sidebar mirrors a connected connection's tables as leaf rows so the
     tree doubles as a table browser. Only the active connection's list is
     mounted; switching connections swaps the list. */
  const tablesByConnection = useMemo<TablesByConnection>(
    () => (active ? { [active.id]: tables } : {}),
    [active, tables]
  )
  const sidebar = useSidebar(configStore, tablesByConnection)

  const activeHandle = useRef<ActiveConnection | null>(null)
  const activeExplorer = useRef<ActiveExplorer | null>(null)
  const generation = useRef(0)
  /* Serializes external CLI/config refreshes so a slower old check cannot
     overwrite or reconnect after a newer snapshot has already landed. */
  const externalSyncToken = useRef(0)
  /* A readable agent query targeting another connection waits here until
     `selectActive` finishes connecting, then replaces the grid. */
  const pendingAgentQuery = useRef<{
    readonly connectionId: ConnectionId
    readonly query: AgentQueryDetail
  } | null>(null)
  /* Persistent progress toast for an in-flight agent CLI query; dismissed or
     replaced when its result/failure activity arrives. */
  const agentQueryToast = useRef<number | null>(null)
  /* Lifecycle banner shown in the main workspace while the agent runs a query
     and briefly after it finishes. Refs mirror it because the external-sync
     effect inspects the live phase across poll batches. */
  const [agentActivity, setAgentActivity] = useState<AgentActivity | null>(null)
  const agentActivityRef = useRef<AgentActivity | null>(null)
  const agentRunningSince = useRef<number | null>(null)
  const agentBannerTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const agentActionTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const agentActionSince = useRef<number | null>(null)
  const { dismiss: dismissToast } = toasts
  /* Leaving the explorer (e.g. opening settings) must not strand a persistent
     progress toast or leave a banner timer behind. */
  useEffect(
    () => () => {
      const id = agentQueryToast.current
      if (id !== null) {
        agentQueryToast.current = null
        dismissToast(id)
      }
      if (agentBannerTimer.current !== null) {
        clearTimeout(agentBannerTimer.current)
        agentBannerTimer.current = null
      }
      if (agentActionTimer.current !== null) {
        clearTimeout(agentActionTimer.current)
        agentActionTimer.current = null
      }
    },
    [dismissToast]
  )

  const readOnly = sessionReadOnly || active?.connection.readOnly === true
  const guardWrite = (action: string): boolean => {
    if (!readOnly) return false
    toasts.push("error", `read-only connection — ${action} is disabled`)
    return true
  }

  /* Keep the sidebar's per-connection dots fresh as the tree expands and as
     connections connect/disconnect. `active` changes when a connect resolves,
     which is what flips a dot from ○ to ●. `statusOf` never blocks. */
  useEffect(() => {
    const nodes = sidebar.items.filter(node => node.kind === "connection")
    if (nodes.length === 0) {
      setStatuses({})
      return undefined
    }

    /* One program per poll: snapshot every dot, commit once. Failure folds to
       cleared dots; interruption on re-poll/unmount replaces the flag. */
    const fiber = Effect.runFork(
      Effect.gen(function* () {
        const snapshot = yield* Effect.all(
          nodes.map(node => connectionManager.statusOf(node.refId as ConnectionId)),
          { concurrency: "unbounded" }
        ).pipe(Effect.orElseSucceed(() => [] as ConnectionStatus[]))
        if (snapshot.length !== nodes.length) {
          yield* Effect.sync(() => setStatuses({}))
          return
        }
        yield* Effect.sync(() =>
          setStatuses(Object.fromEntries(nodes.map((node, i) => [node.refId, snapshot[i]!] as const)))
        )
      })
    )

    return () => {
      Effect.runFork(Fiber.interrupt(fiber))
    }
  }, [sidebar.items, active, statusPoll, connectionManager])

  /* Restore the persisted page size once; a bad or missing value keeps 200. */
  useEffect(() => {
    Effect.runFork(
      Effect.gen(function* () {
        const stored = yield* configStore.getSetting("pageSize")
        const parsed = stored === undefined ? Number.NaN : Number(stored)
        if (Number.isFinite(parsed) && parsed >= 10 && parsed <= 5000) setPageSizeState(Math.floor(parsed))
      }).pipe(Effect.catch(() => Effect.void))
    )
  }, [configStore])

  const setPageSize = (size: number): void => {
    const next = Math.max(10, Math.min(5000, Math.floor(size)))
    setPageSizeState(next)
    Effect.runFork(configStore.setSetting("pageSize", String(next)).pipe(Effect.catch(() => Effect.void)))
    if (tableName && resultKind === "table" && activeExplorer.current) {
      loadPage(tableName, 0, true)
    }
  }

  const reportError = (source: string, message: string, cause: unknown) => {
    setError(message)
    errorLog.append(source, cause)
    toasts.push("error", message)
  }

  const updateRedisView = (view: RedisView | null): void => {
    redisViewRef.current = view
    setRedisView(view)
  }
  const updateRedisNextToken = (token: string | null): void => {
    redisNextTokenRef.current = token
    setRedisNextToken(token)
  }
  const updateRedisPageIndex = (index: number): void => {
    redisPageIndexRef.current = index
    setRedisPageIndex(index)
  }
  const resetRedis = (): void => {
    updateRedisView(null)
    setRedisInfo(null)
    setRedisPage(null)
    updateRedisNextToken(null)
    updateRedisPageIndex(0)
    redisTokensRef.current = [null]
    redisKeysReturnRef.current = null
  }

  /** Load a keyspace page. SCAN cursors are opaque and one page may contain
   * fewer keys than requested, so the cursor — not an offset — decides whether
   * another page exists. */
  const loadRedisKeys = (token: string | null, pageIndex: number): void => {
    const explorer = activeExplorer.current
    const handle = activeHandle.current
    if (!explorer || explorer.database.engine !== "redis" || !handle) return
    const gen = ++generation.current
    setLoading(true)
    setError(null)
    setRedisInfo(null)
    setRedisPage(null)
    updateRedisNextToken(null)
    const pageOffset = pageIndex * pageSize
    offsetRef.current = pageOffset
    setOffset(pageOffset)
    const startedAt = performance.now()

    Effect.runFork(
      Effect.gen(function* () {
        const page = yield* redisInspector.listKeys(handle, { token, count: pageSize })
        if (gen !== generation.current) return
        updateRedisView({ kind: "keys" })
        setRedisInfo(null)
        setRedisPage(null)
        setColumns([{ name: "key" }, { name: "type" }, { name: "ttl" }])
        setRows(
          page.rows.map(row => ({
            key: row.key,
            type: row.type,
            ttl: formatTtl(row.ttl),
            /* Raw seconds only for the `T` editor; not a visible column. */
            ttlSeconds: row.ttl,
          }))
        )
        setTableName("keys")
        setTableInfo(null)
        setResultKind("table")
        setTotal(page.total)
        updateRedisNextToken(page.nextToken)
        updateRedisPageIndex(pageIndex)
        setLoading(false)
        noteQueryMs(startedAt)
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            if (gen !== generation.current) return
            setLoading(false)
            reportError("explorer.redisKeys", describeError(cause), cause)
          })
        )
      )
    )
  }

  /** Load one key. The inspector returns a type-specific page: a table for
   * hashes/lists/sets/zsets, plus text or stream entries for the custom views. */
  const loadRedisKey = (key: string, token: string | null, pageIndex: number): void => {
    const explorer = activeExplorer.current
    const handle = activeHandle.current
    if (!explorer || explorer.database.engine !== "redis" || !handle) return
    const gen = ++generation.current
    setLoading(true)
    setError(null)
    setRedisInfo(null)
    setRedisPage(null)
    updateRedisNextToken(null)
    const pageOffset = pageIndex * pageSize
    offsetRef.current = pageOffset
    setOffset(pageOffset)
    const startedAt = performance.now()

    Effect.runFork(
      Effect.gen(function* () {
        const page = yield* redisInspector.loadValue(handle, key, { token, count: pageSize })
        if (gen !== generation.current) return
        updateRedisView({ kind: "key", key })
        setRedisInfo(page.info)
        setRedisPage(page)
        setColumns(page.columns)
        setRows(page.rows)
        setTableName(key)
        setTableInfo(null)
        setResultKind("table")
        setTotal(page.total)
        updateRedisNextToken(page.nextToken)
        updateRedisPageIndex(pageIndex)
        setLoading(false)
        noteQueryMs(startedAt)
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            if (gen !== generation.current) return
            setLoading(false)
            reportError("explorer.redisKey", describeError(cause), cause)
          })
        )
      )
    )
  }

  /** Reload the keyspace page or open key at the same cursor, so a save or a
   *  rename does not send the reader back to page one. */
  const reloadRedisCurrent = (): void => {
    const view = redisViewRef.current
    if (!view) return
    const pageIndex = redisPageIndexRef.current
    const token = redisTokensRef.current[pageIndex] ?? null
    if (view.kind === "key") loadRedisKey(view.key, token, pageIndex)
    else loadRedisKeys(token, pageIndex)
  }

  const openRedisKeys = (): void => {
    setSearch("")
    redisKeysReturnRef.current = null
    redisTokensRef.current = [null]
    updateRedisPageIndex(0)
    updateRedisView({ kind: "keys" })
    setTableName("keys")
    setTableInfo(null)
    loadRedisKeys(null, 0)
  }

  const openRedisKey = (key: string): void => {
    /* Remember the keyspace page this key came from before resetting the
       per-view cursor stack. A key opened from a command/finder may not have a
       keyspace snapshot; Esc then starts at the first keys page. */
    if (redisViewRef.current?.kind === "keys") {
      const pageIndex = redisPageIndexRef.current
      redisKeysReturnRef.current = {
        token: redisTokensRef.current[pageIndex] ?? null,
        pageIndex,
        tokens: [...redisTokensRef.current],
      }
    }
    setSearch("")
    redisTokensRef.current = [null]
    updateRedisPageIndex(0)
    updateRedisView({ kind: "key", key })
    setTableName(key)
    setTableInfo(null)
    loadRedisKey(key, null, 0)
  }

  const backToRedisKeys = (): void => {
    const saved = redisKeysReturnRef.current
    redisKeysReturnRef.current = null
    if (!saved) {
      openRedisKeys()
      return
    }
    setSearch("")
    redisTokensRef.current = [...saved.tokens]
    updateRedisPageIndex(saved.pageIndex)
    updateRedisView({ kind: "keys" })
    setTableName("keys")
    setTableInfo(null)
    loadRedisKeys(saved.token, saved.pageIndex)
  }

  /** Load one page of `name` at `pageOffset`. The count is only re-read when
      `withCount` is set: paging does not change it, and re-counting a large
      table on every page turn is exactly the load we are trying to avoid. */
  const loadPage = (name: string, pageOffset: number, withCount: boolean): void => {
    const explorer = activeExplorer.current
    if (!explorer) return
    const gen = ++generation.current
    setLoading(true)
    setError(null)
    offsetRef.current = pageOffset
    setOffset(pageOffset)
    /* Sub-millisecond reads are common against a local file, so a millisecond
       clock would report every fetch as 0ms and read as a broken gauge. */
    const startedAt = performance.now()

    /* The whole page pipeline — rows, optional count, schema — as one Effect.
       Generation checks between stages drop stale pages the way the chained
       version did; the terminal `Effect.catch` reports, so this fork needs no
       promise and no `.catch`. */
    const timeoutMs = explorer.connection.queryTimeoutMs
    const program = Effect.gen(function* () {
      const result = yield* queryExecutor.loadTable(explorer.id, explorer.database, name, {
        limit: pageSize,
        offset: pageOffset,
      })
      if (gen !== generation.current) return
      setColumns(result.columns)
      setRows(result.rows)
      setTableName(name)
      setTableInfo(null)
      setResultKind("table")
      setLoading(false)
      noteQueryMs(startedAt)
      if (withCount) {
        const count = yield* queryExecutor.count(explorer.id, explorer.database, name)
        if (gen !== generation.current) return
        setTotal(count ?? null)
      }
      const info = yield* schemaInspector.describeTable(activeHandle.current!, name)
      if (gen !== generation.current) return
      setTableInfo(info !== undefined ? Option.getOrNull(info) : null)
    })
    const timed = timeoutMs ? program.pipe(Effect.timeout(timeoutMs)) : program
    const fiber = Effect.runFork(
      timed.pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            if (gen !== generation.current) return
            runningFiber.current = null
            setLoading(false)
            const message =
              (cause as { _tag?: string })._tag === "TimeoutError"
                ? `query timed out after ${timeoutMs}ms`
                : describeError(cause)
            reportError("explorer.openTable", message, cause)
          })
        ),
        Effect.ensuring(Effect.sync(() => {
          if (gen === generation.current) runningFiber.current = null
        }))
      )
    )
    runningFiber.current = fiber
  }

  /** Opening a table always starts at the first page. */
  const openTable = (name: string): void => {
    /* A new table invalidates the old page and any active filter, which only
       ever matched rows on the page that was loaded. */
    setSearch("")
    if (activeExplorer.current?.database.engine === "redis") {
      if (name === "keys") openRedisKeys()
      else openRedisKey(name)
      return
    }
    if (activeExplorer.current?.database.engine === "rabbitmq") return
    setResultKind("table")
    loadPage(name, 0, true)
  }

  const redisActive = active?.database.engine === "redis"
  const hasNextPage = redisActive
    ? redisNextToken !== null
    : resultKind === "table" && total !== null && offset + rows.length < total
  const hasPrevPage = redisActive ? redisPageIndex > 0 : offset > 0

  const nextPage = (): void => {
    if (activeExplorer.current?.database.engine === "redis") {
      const next = redisNextTokenRef.current
      if (!next) return
      const nextIndex = redisPageIndexRef.current + 1
      const tokens = redisTokensRef.current
      if (tokens.length <= nextIndex) tokens.push(next)
      const token = tokens[nextIndex] ?? next
      setSearch("")
      const view = redisViewRef.current
      if (view?.kind === "key") loadRedisKey(view.key, token, nextIndex)
      else loadRedisKeys(token, nextIndex)
      return
    }
    const from = offsetRef.current
    if (!tableName || total === null || from + pageSize >= total) return
    /* Filter matches are page-local, so a page turn starts clean. */
    setSearch("")
    loadPage(tableName, from + pageSize, false)
  }

  const prevPage = (): void => {
    if (activeExplorer.current?.database.engine === "redis") {
      const previousIndex = redisPageIndexRef.current - 1
      if (previousIndex < 0) return
      const token = redisTokensRef.current[previousIndex] ?? null
      setSearch("")
      const view = redisViewRef.current
      if (view?.kind === "key") loadRedisKey(view.key, token, previousIndex)
      else loadRedisKeys(token, previousIndex)
      return
    }
    const from = offsetRef.current
    if (!tableName || from <= 0) return
    setSearch("")
    loadPage(tableName, Math.max(0, from - pageSize), false)
  }

  const clearAgentQueryToast = (): void => {
    const id = agentQueryToast.current
    if (id === null) return
    agentQueryToast.current = null
    toasts.dismiss(id)
  }

  const clearAgentBannerTimer = (): void => {
    if (agentBannerTimer.current === null) return
    clearTimeout(agentBannerTimer.current)
    agentBannerTimer.current = null
  }

  const setAgentActivityState = (next: AgentActivity | null, autoHideMs = 0): void => {
    clearAgentBannerTimer()
    agentActivityRef.current = next
    setAgentActivity(next)
    if (next !== null && autoHideMs > 0) {
      agentBannerTimer.current = setTimeout(() => {
        agentBannerTimer.current = null
        if (agentActivityRef.current === next) {
          agentActivityRef.current = null
          setAgentActivity(null)
        }
      }, autoHideMs)
    }
  }

  const showAgentQueryStarted = (sql: string, readOnly: boolean): void => {
    clearAgentQueryToast()
    const previous = agentActivityRef.current
    if (previous?.phase !== "running" || previous.sql !== sql) {
      agentRunningSince.current = Date.now()
    }
    setAgentActivityState({ phase: "running", sql, readOnly })
    agentQueryToast.current = toasts.push(
      "info",
      `agent: running query — ${previewAgentQuerySql(sql, 56)}`,
      0
    )
  }

  const showAgentQueryFinished = (sql: string, readOnly: boolean, rowCount?: number): void => {
    agentRunningSince.current = null
    setAgentActivityState(
      {
        phase: "done",
        sql,
        readOnly,
        ...(rowCount !== undefined ? { rowCount } : {}),
      },
      AGENT_RESULT_VISIBLE_MS
    )
  }

  const showAgentQueryFailed = (query: AgentQueryDetail): void => {
    clearAgentQueryToast()
    agentRunningSince.current = null
    setAgentActivityState(
      {
        phase: "failed",
        sql: query.sql,
        readOnly: query.readOnly,
        ...(query.error !== undefined ? { error: query.error } : {}),
      },
      AGENT_RESULT_VISIBLE_MS
    )
    toasts.push(
      "error",
      `agent: query failed — ${previewAgentQuerySql(query.sql, 48)}: ${query.error ?? "query failed"}`,
      6000
    )
  }

  const clearAgentActionTimer = (): void => {
    if (agentActionTimer.current === null) return
    clearTimeout(agentActionTimer.current)
    agentActionTimer.current = null
  }

  const showAgentActionStarted = (action: string): void => {
    clearAgentActionTimer()
    agentActionSince.current = Date.now()
    setAgentActivityState({ phase: "running", sql: "", readOnly: true, action })
  }

  const showAgentActionTerminal = (event: {
    readonly phase: "done" | "failed"
    readonly action: string
    readonly error?: string
  }): void => {
    const current = agentActivityRef.current
    const liveRunning = current?.phase === "running" && current.action === event.action
    if (!liveRunning) {
      /* Fast commands can land started and terminal in the same poll batch;
         still paint the working state for a beat before the result. */
      agentActionSince.current = Date.now()
      setAgentActivityState({ phase: "running", sql: "", readOnly: true, action: event.action })
    }
    const since = agentActionSince.current ?? Date.now()
    const delay = Math.max(0, AGENT_MIN_WORKING_MS - (Date.now() - since))
    clearAgentActionTimer()
    agentActionTimer.current = setTimeout(() => {
      agentActionTimer.current = null
      const latest = agentActivityRef.current
      if (latest?.phase === "running" && latest.action === event.action) {
        setAgentActivityState(
          {
            phase: event.phase,
            sql: "",
            readOnly: true,
            action: event.action,
            ...(event.error !== undefined ? { error: event.error } : {}),
          },
          AGENT_ACTION_RESULT_VISIBLE_MS
        )
      }
    }, delay)
  }

  /** Show an agent CLI read-only query result in the grid. The result came
      from the CLI process itself, so the TUI does not re-run the statement. */
  const applyAgentQueryResult = (query: AgentQueryDetail): boolean => {
    const result = query.result
    if (!query.readOnly || result === null) return false
    clearAgentQueryToast()
    showAgentQueryFinished(query.sql, true, result.rowCount)
    const fiber = runningFiber.current
    runningFiber.current = null
    if (fiber) Effect.runFork(Fiber.interrupt(fiber))
    generation.current++
    setLoading(false)
    setError(null)
    setSearch("")
    setColumns(result.columns)
    setRows(result.rows)
    setTableName("query")
    setTableInfo(null)
    setResultKind("query")
    setTotal(result.rowCount)
    offsetRef.current = 0
    setOffset(0)
    setActiveColumnState(0)
    setLastQueryMs(result.durationMs)
    const count = result.rowCount
    toasts.push(
      "info",
      `agent: query · ${count} ${count === 1 ? "row" : "rows"} — ${previewAgentQuerySql(query.sql)}`,
      5000
    )
    return true
  }

  const selectActive = (
    index?: number,
    focusOnOpen: PanelFocus = "sidebar",
    tableOnOpen?: string
  ): void => {
    /* Read the *live* cursor and tree so a `j` → `Enter` chord pressed in one
       frame acts on the moved cursor, not the render snapshot. */
    const cursor = index ?? sidebar.cursorRef.current
    const target = sidebar.itemsRef.current[cursor]
    if (!target) return

    /* A table leaf opens straight into the data view. */
    if (target.kind === "table") {
      pendingAgentQuery.current = null
      if (target.table) openTable(target.table)
      setFocus("table")
      return
    }

    /* A database with no stored connection can't be browsed from here. */
    if (target.kind === "database") {
      pendingAgentQuery.current = null
      toasts.push("info", `"${target.label}" has no connection — add one from settings`)
      return
    }

    if (target.kind !== "connection") {
      pendingAgentQuery.current = null
      sidebar.open(index ?? sidebar.cursorRef.current)
      return
    }
    const node = target
    if (pendingAgentQuery.current?.connectionId !== node.refId) {
      pendingAgentQuery.current = null
    }
    const gen = ++generation.current
    setLoading(true)
    setError(null)
    resetRedis()

    const connectStartedAt = performance.now()
    const previous = activeExplorer.current
    if (previous && previous.id !== node.refId) {
      /* Best effort: a failed disconnect leaves nothing to report. */
      Effect.runFork(Effect.ignore(connectionManager.disconnect(previous.id)))
      activeExplorer.current = null
      activeHandle.current = null
    }

    /* Connect, then list tables, as one Effect: generation checks between the
       stages drop a superseded connect, and the terminal `Effect.catch` resets
       state, reports, and offers the retry — a single fork, no chain. */
    Effect.runFork(
      Effect.gen(function* () {
        const handle = yield* connectionManager.connect(node.refId as ConnectionId)
        if (gen !== generation.current) return

        activeHandle.current = handle
        activeExplorer.current = {
          id: node.refId as ConnectionId,
          connection: node.connection!,
          database: node.database!,
        }
        setActive(activeExplorer.current)
        noteQueryMs(connectStartedAt)

        /* Surface the tables under this connection right away. */
        sidebar.expandConnection(node.refId as ConnectionId)

        const tableList =
          handle.engine === "redis"
            ? ["keys"]
            : handle.engine === "rabbitmq"
              ? []
              : yield* schemaInspector.listTables(handle)
        if (gen !== generation.current) return
        setTables(tableList)
        const pendingQuery = pendingAgentQuery.current
        const applyPending = pendingQuery !== null && pendingQuery.connectionId === node.refId
        if (applyPending) pendingAgentQuery.current = null
        if (applyPending && applyAgentQueryResult(pendingQuery.query)) {
          /* The grid now shows the agent query result instead of the first table. */
        } else if (handle.engine === "redis") {
          openRedisKeys()
        } else if (tableOnOpen && tableList.includes(tableOnOpen)) {
          openTable(tableOnOpen)
        } else if (tableList.length > 0) {
          openTable(tableList[0]!)
        } else {
          setTableName(null)
          setRows([])
          setColumns([])
          setTableInfo(null)
          setTotal(null)
          setLoading(false)
        }
        /* A finder jump targets the data the user searched for, not the
           connection row they passed through to reach it. Move focus only
           after the connection and its first view are ready. */
        if (focusOnOpen === "table") setFocus("table")
      }).pipe(
        Effect.catch(cause =>
          Effect.gen(function* () {
            if (gen !== generation.current) return
            if (pendingAgentQuery.current?.connectionId === node.refId) {
              pendingAgentQuery.current = null
            }
            activeExplorer.current = null
            activeHandle.current = null
            setActive(null)
            setTables([])
            setTableName(null)
            setRows([])
            setColumns([])
            setTotal(null)
            setLoading(false)
            resetRedis()
            setStatusPoll(poll => poll + 1)
            reportError("explorer.connect", `connect failed: ${describeError(cause)}`, cause)
            /* Offer a retry so a transient failure (container still booting, host
               offline) recovers from the keyboard instead of forcing navigation. */
            const retryIndex = cursor
            const ok = yield* Effect.promise(() =>
              dialog.confirm({
                title: `Connection "${describeTarget(target)}" failed`,
                body: describeError(cause),
                okLabel: "retry",
                danger: true,
              })
            )
            if (ok) selectActive(retryIndex, focusOnOpen)
          })
        )
      )
    )
  }

  const cycleConnection = (): void => {
    const liveItems = sidebar.itemsRef.current
    const connNodes = liveItems.filter(node => node.kind === "connection")
    if (connNodes.length === 0) return
    const currentIndex = activeExplorer.current
      ? connNodes.findIndex(node => node.refId === activeExplorer.current!.id)
      : -1
    const next = connNodes[(currentIndex + 1) % connNodes.length]!
    const index = liveItems.indexOf(next)
    if (index >= 0) selectActive(index)
  }

  const jumpToConnection = (
    projectId: ProjectId,
    connectionId: ConnectionId,
    focusOnOpen: PanelFocus = "sidebar",
    tableOnOpen?: string
  ): void => {
    const liveItems = sidebar.itemsRef.current
    const reveal = (): void => {
      const index = sidebar.itemsRef.current.findIndex(
        node => node.kind === "connection" && node.refId === connectionId
      )
      if (index >= 0) {
        sidebar.goTo(index)
        selectActive(index, focusOnOpen, tableOnOpen)
      } else {
        toasts.push("error", "connection not found")
      }
    }
    if (liveItems.some(node => node.kind === "connection" && node.refId === connectionId)) {
      reveal()
      return
    }
    /* The project may be collapsed (its databases not loaded yet); expand it
       and select once its rows land in the tree — one Effect, one fork. */
    Effect.runFork(sidebar.expandProject(projectId).pipe(Effect.andThen(Effect.sync(reveal))))
  }

  const searchedRows = useMemo(
    () => (search.trim() ? rows.filter(row => rowMatches(row, search)) : rows),
    [rows, search]
  )

  /* The table keeps its own cursor, but the explorer drives navigation through
     Vim mode, so we advertise the vim cursor (0 default) as the active row. */
  const table = useTable(searchedRows, columns)

  /* Read the whole value, not the 64 KB preview, so editing a large string does
     not silently save only the visible prefix. */
  const readRedisText = (onReady: (text: string) => void, onError?: () => void): void => {
    const explorer = activeExplorer.current
    const handle = activeHandle.current
    if (!explorer || explorer.database.engine !== "redis" || !handle || !redisInfo) {
      toasts.push("error", "no Redis value open to edit")
      onError?.()
      return
    }
    const info = redisInfo
    Effect.runFork(
      Effect.gen(function* () {
        const value = yield* redisInspector.readValueText(handle, info)
        yield* Effect.sync(() => onReady(value))
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.redisRead", cause)
            toasts.push("error", `could not read ${info.key}: ${describeError(cause)}`)
            onError?.()
          })
        )
      )
    )
  }

  /* Replace a string/JSON value and reload the same view; the key and its TTL
     stay in place. */
  const saveRedisText = (value: string): void => {
    if (guardWrite("editing values")) return
    const explorer = activeExplorer.current
    const handle = activeHandle.current
    if (!explorer || explorer.database.engine !== "redis" || !handle || !redisInfo) {
      toasts.push("error", "no Redis value open to save")
      return
    }
    const info = redisInfo
    Effect.runFork(
      Effect.gen(function* () {
        yield* redisInspector.updateText(handle, info, value)
        yield* Effect.sync(() => {
          toasts.push("success", `saved ${info.key}`)
          reloadRedisCurrent()
        })
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.redisSaveText", cause)
            toasts.push("error", `save failed: ${describeError(cause)}`)
          })
        )
      )
    )
  }

  /* Apply the changed fields of a hash/list/set/zset row. Field and member
     renames are handled by the inspector as remove-old + add-new. */
  const saveRedisRow = (row: Record<string, unknown>, updates: ReadonlyArray<RedisRowUpdate>): void => {
    if (guardWrite("editing rows")) return
    const explorer = activeExplorer.current
    const handle = activeHandle.current
    if (!explorer || explorer.database.engine !== "redis" || !handle || !redisInfo) {
      toasts.push("error", "no Redis value open to save")
      return
    }
    if (updates.length === 0) {
      toasts.push("info", "no changes to save")
      return
    }
    const info = redisInfo
    Effect.runFork(
      Effect.gen(function* () {
        yield* redisInspector.updateRow(handle, info, row, updates)
        const changed = updates.length === 1 ? updates[0]!.column : `${updates.length} fields`
        yield* Effect.sync(() => {
          toasts.push("success", `saved ${info.key}.${changed}`)
          reloadRedisCurrent()
        })
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.redisSaveRow", cause)
            toasts.push("error", `save failed: ${describeError(cause)}`)
          })
        )
      )
    )
  }

  /* Rename from the keyspace. `RENAMENX` on the driver side refuses to clobber
     an existing key; the view reloads at the same cursor on success. */
  const renameRedisKey = (oldKey: string, newKey: string): void => {
    if (guardWrite("renaming keys")) return
    const explorer = activeExplorer.current
    const handle = activeHandle.current
    if (!explorer || explorer.database.engine !== "redis" || !handle) {
      toasts.push("error", "no Redis connection open to rename a key")
      return
    }
    if (oldKey === newKey) {
      toasts.push("info", "no changes to save")
      return
    }
    const view = redisViewRef.current
    const pageIndex = redisPageIndexRef.current
    const token = redisTokensRef.current[pageIndex] ?? null
    Effect.runFork(
      Effect.gen(function* () {
        yield* redisInspector.renameKey(handle, oldKey, newKey)
        yield* Effect.sync(() => {
          toasts.push("success", `renamed ${oldKey} → ${newKey}`)
          if (view?.kind === "key" && view.key === oldKey) {
            updateRedisView({ kind: "key", key: newKey })
            setTableName(newKey)
            loadRedisKey(newKey, token, pageIndex)
          } else {
            loadRedisKeys(token, pageIndex)
          }
        })
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.redisRenameKey", cause)
            toasts.push("error", `rename failed: ${describeError(cause)}`)
          })
        )
      )
    )
  }

  /* Create a key from the `a` form. The inspector refuses to overwrite an
     existing key, so a typo cannot clobber data. */
  const createRedisKey = (draft: RedisKeyDraft): void => {
    if (guardWrite("creating keys")) return
    const explorer = activeExplorer.current
    const handle = activeHandle.current
    if (!explorer || explorer.database.engine !== "redis" || !handle) {
      toasts.push("error", "no Redis connection open to create a key")
      return
    }
    Effect.runFork(
      Effect.gen(function* () {
        yield* redisInspector.createKey(handle, draft)
        yield* Effect.sync(() => {
          toasts.push("success", `created ${draft.key}`)
          const view = redisViewRef.current
          const pageIndex = redisPageIndexRef.current
          const token = redisTokensRef.current[pageIndex] ?? null
          if (view?.kind === "key") loadRedisKey(view.key, token, pageIndex)
          else loadRedisKeys(token, pageIndex)
        })
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.redisCreateKey", cause)
            toasts.push("error", `create failed: ${describeError(cause)}`)
          })
        )
      )
    )
  }

  const setRedisTtl = (key: string, ttl: number): void => {
    if (guardWrite("changing ttls")) return
    const explorer = activeExplorer.current
    const handle = activeHandle.current
    if (!explorer || explorer.database.engine !== "redis" || !handle) {
      toasts.push("error", "no Redis connection open to update a ttl")
      return
    }
    Effect.runFork(
      Effect.gen(function* () {
        yield* redisInspector.setTtl(handle, key, ttl)
        yield* Effect.sync(() => {
          toasts.push("success", ttl === -1 ? `${key} no longer expires` : `${key} expires in ${formatTtl(ttl)}`)
          const view = redisViewRef.current
          const pageIndex = redisPageIndexRef.current
          const token = redisTokensRef.current[pageIndex] ?? null
          if (view?.kind === "key" && view.key === key) loadRedisKey(key, token, pageIndex)
          else loadRedisKeys(token, pageIndex)
        })
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.redisSetTtl", cause)
            toasts.push("error", `ttl failed: ${describeError(cause)}`)
          })
        )
      )
    )
  }

  const runRedisCommand = (
    line: string,
    onResult: (title: string, text: string) => void,
    onError?: () => void
  ): void => {
    const explorer = activeExplorer.current
    const handle = activeHandle.current
    if (!explorer || explorer.database.engine !== "redis" || !handle) {
      toasts.push("error", "no Redis connection open for a command")
      onError?.()
      return
    }
    const parsed = parseRedisCommand(line)
    if (Result.isFailure(parsed)) {
      toasts.push("error", parsed.failure)
      onError?.()
      return
    }
    Effect.runFork(
      Effect.gen(function* () {
        const reply = yield* redisInspector.runCommand(handle, line)
        yield* Effect.sync(() => onResult(`redis · ${parsed.success.display}`, formatRedisReply(reply)))
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.redisCommand", cause)
            toasts.push("error", `command failed: ${describeError(cause)}`)
            onError?.()
          })
        )
      )
    )
  }

  /* Persist a whole edited row: one UPDATE with a SET clause per changed
     field, always keyed on the primary key from the schema inspector. */
  const saveRow = (
    row: Record<string, unknown>,
    updates: ReadonlyArray<{ readonly column: string; readonly param: unknown }>
  ): void => {
    if (guardWrite("editing rows")) return
    const explorer = activeExplorer.current
    if (!explorer || !tableName) {
      toasts.push("error", "nothing open to edit")
      return
    }
    if (explorer.database.engine === "redis") {
      saveRedisRow(
        row,
        updates.map(update => ({
          column: update.column,
          param: update.param === null || update.param === undefined ? "" : String(update.param),
        }))
      )
      return
    }
    if (!tableInfo) {
      toasts.push("error", `no schema info for ${tableName}`)
      return
    }
    const pk = tableInfo.primaryKey
    if (pk.length === 0) {
      toasts.push("error", `table ${tableName} has no primary key — can't edit rows`)
      return
    }
    if (updates.length === 0) {
      toasts.push("info", "no changes to save")
      return
    }
    const engine = explorer.database.engine
    /* Quoting, the UPDATE, the toast, and the same-page reload compose into
       one Effect: identifier refusal used to throw synchronously out of the
       key handler, now it lands in the same `Effect.catch` as a failed write. */
    Effect.runFork(
      Effect.gen(function* () {
        const sets = yield* Effect.all(
          updates.map(update => Effect.map(cleanIdentifier(engine, update.column), quoted => `${quoted} = ?`))
        )
        const where = yield* Effect.all(
          pk.map(column => Effect.map(cleanIdentifier(engine, column), quoted => `${quoted} = ?`))
        )
        const table = yield* cleanIdentifier(engine, tableName)
        const params = [...updates.map(update => update.param), ...pk.map(column => row[column])]
        yield* queryExecutor.execute(
          explorer.id,
          `UPDATE ${table} SET ${sets.join(", ")} WHERE ${where.join(" AND ")}`,
          params
        )
        const changed = updates.length === 1 ? updates[0]!.column : `${updates.length} columns`
        toasts.push("success", `saved ${tableName}.${changed}`)
        /* Reload the page we were on, not page 1: the UPDATE targeted this row
           by primary key, so a `openTable` reset would lose the reader's place
           in a long table. An UPDATE cannot change the row count, so the page
           is still valid and the count does not need re-reading. */
        loadPage(tableName, offset, false)
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.saveRow", cause)
            toasts.push("error", `save failed: ${describeError(cause)}`)
          })
        )
      )
    )
  }

  /* Insert one or more parameterized rows. The statements are built by the
     editor/import layer, so this only owns execution, the toast, and the
     reload (INSERT changes the row count, so the page count is re-read). */
  const insertRows = (
    statements: ReadonlyArray<{ readonly sql: string; readonly params: ReadonlyArray<unknown> }>
  ): void => {
    if (guardWrite("inserting rows")) return
    const explorer = activeExplorer.current
    if (!explorer || !tableName) {
      toasts.push("error", "nothing open to insert into")
      return
    }
    if (explorer.database.engine === "redis" || explorer.database.engine === "rabbitmq") {
      toasts.push("error", `inserting rows is not supported on a ${explorer.database.engine} connection`)
      return
    }
    if (statements.length === 0) {
      toasts.push("info", "no rows to insert")
      return
    }
    const table = tableName
    const count = statements.length
    Effect.runFork(
      Effect.gen(function* () {
        for (const statement of statements) {
          yield* queryExecutor.execute(explorer.id, statement.sql, statement.params)
        }
        toasts.push(
          "success",
          count === 1 ? `inserted into ${table}` : `inserted ${count} rows into ${table}`
        )
        loadPage(table, offsetRef.current, true)
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.insertRows", cause)
            toasts.push("error", `insert failed: ${describeError(cause)}`)
          })
        )
      )
    )
  }

  const insertRow = (statement: {
    readonly sql: string
    readonly params: ReadonlyArray<unknown>
  }): void => insertRows([statement])

  /* Ad-hoc SQL from the `Q` console. Results replace the grid but have no
     schema, so `resultKind` keeps edit/delete/paging from treating them as a
     table. History is written whether or not the statement succeeds. */
  const runQuery = (sql: string): void => {
    const explorer = activeExplorer.current
    if (!explorer) {
      toasts.push("error", "no connection open for a query")
      return
    }
    if (explorer.database.engine === "redis" || explorer.database.engine === "rabbitmq") {
      toasts.push("error", `SQL queries are not supported on a ${explorer.database.engine} connection`)
      return
    }
    const text = sql.trim()
    if (text === "") {
      toasts.push("info", "nothing to run")
      return
    }
    if (readOnly && !isReadOnlySql(text)) {
      toasts.push("error", "read-only connection — only SELECT/SHOW/EXPLAIN statements are allowed")
      return
    }

    const gen = ++generation.current
    setLoading(true)
    setError(null)
    setSearch("")
    const startedAt = performance.now()
    const timeoutMs = explorer.connection.queryTimeoutMs
    const remember = (duration: number) =>
      configStore.appendQueryHistory(explorer.id, text, Math.round(duration)).pipe(Effect.catch(() => Effect.void))

    const program = Effect.gen(function* () {
      const result = yield* queryExecutor.execute(explorer.id, text)
      const duration = performance.now() - startedAt
      yield* remember(duration)
      if (gen !== generation.current) return
      setColumns(result.columns)
      setRows(result.rows)
      setTableName("query")
      setTableInfo(null)
      setResultKind("query")
      setTotal(result.rows.length)
      offsetRef.current = 0
      setOffset(0)
      setLoading(false)
      noteQueryMs(startedAt)
      toasts.push("success", `query returned ${result.rows.length} row${result.rows.length === 1 ? "" : "s"}`)
    })
    const timed = timeoutMs ? program.pipe(Effect.timeout(timeoutMs)) : program
    const fiber = Effect.runFork(
      timed.pipe(
        Effect.catch(cause =>
          Effect.gen(function* () {
            yield* remember(performance.now() - startedAt)
            if (gen !== generation.current) return
            runningFiber.current = null
            setLoading(false)
            const message =
              (cause as { _tag?: string })._tag === "TimeoutError"
                ? `query timed out after ${timeoutMs}ms`
                : describeError(cause)
            reportError("explorer.runQuery", message, cause)
          })
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (gen === generation.current) runningFiber.current = null
          })
        )
      )
    )
    runningFiber.current = fiber
  }

  /* Esc while a page or query is in flight. Interrupting the fiber is what
     actually stops the driver call; the generation bump keeps any late result
     from painting over the cancelled screen. */
  const cancelQuery = (): void => {
    const fiber = runningFiber.current
    if (!fiber) return
    runningFiber.current = null
    generation.current++
    setLoading(false)
    Effect.runFork(Fiber.interrupt(fiber))
    toasts.push("info", "query cancelled")
  }

  /* Changes committed by the agent CLI (or another process) arrive through
     ConfigRevisionProvider. Reload the active view when the activity targets
     this connection, and adopt/refresh connection metadata when the config
     itself changed. */
  useEffect(() => {
    if (externalRevision === 0 || externalRevision === lastExternalRevision.current) return
    lastExternalRevision.current = externalRevision
    /* Agent queries arrive as a lifecycle: `query.started` (show a persistent
       running banner/toast), then `query` with the result or `query.failed`.
       The start is useful for slow statements; for fast ones both entries can
       land in one poll batch, so we still paint the running banner for a beat
       before applying the outcome. */
    type QueryEvent = {
      readonly action: string
      readonly connectionId: ConnectionId | null
      readonly query: AgentQueryDetail
    }
    const queryEvents: QueryEvent[] = []
    for (const activity of externalActivities) {
      if (activity.kind !== AGENT_QUERY_KIND) continue
      if (
        activity.action !== AGENT_QUERY_ACTION &&
        activity.action !== AGENT_QUERY_STARTED_ACTION &&
        activity.action !== AGENT_QUERY_FAILED_ACTION
      ) {
        continue
      }
      const query = decodeAgentQueryDetail(activity.detail)
      if (!query) continue
      queryEvents.push({
        action: activity.action,
        connectionId: activity.connectionId,
        query,
      })
    }
    const latestQueryEvent = queryEvents[queryEvents.length - 1] ?? null
    /* App-control actions announce themselves the same way: a running island
       while the action executes, then a short done/failed confirmation. The
       feed is chronological, so the last action event is the newest state. */
    type ActionEvent = {
      readonly phase: "started" | "done" | "failed"
      readonly action: string
      readonly error?: string
    }
    const actionEvents: ActionEvent[] = []
    for (const activity of externalActivities) {
      if (activity.kind !== AGENT_ACTION_KIND) continue
      const detail = decodeAgentActionDetail(activity.detail)
      if (!detail) continue
      const phase =
        activity.action === AGENT_ACTION_STARTED
          ? "started"
          : activity.action === AGENT_ACTION_DONE
            ? "done"
            : activity.action === AGENT_ACTION_FAILED
              ? "failed"
              : null
      if (!phase) continue
      actionEvents.push({ phase, action: detail.action, error: detail.error })
    }
    const showActionEvent = (event: ActionEvent): void => {
      if (event.phase === "started") {
        showAgentActionStarted(event.action)
        return
      }
      const phase: "done" | "failed" = event.phase
      showAgentActionTerminal({ phase, action: event.action, error: event.error })
    }
    const latestAction = actionEvents[actionEvents.length - 1]
    if (latestAction) showActionEvent(latestAction)
    let terminalDelayMs = 0
    if (latestQueryEvent && latestQueryEvent.action !== AGENT_QUERY_STARTED_ACTION) {
      const matchingStarted = queryEvents
        .filter(
          event =>
            event.action === AGENT_QUERY_STARTED_ACTION &&
            event.connectionId === latestQueryEvent.connectionId &&
            event.query.sql === latestQueryEvent.query.sql
        )
        .at(-1)
      const running = agentActivityRef.current
      const liveRunning =
        running?.phase === "running" && running.sql === latestQueryEvent.query.sql
      if (matchingStarted && !liveRunning) {
        showAgentQueryStarted(matchingStarted.query.sql, matchingStarted.query.readOnly)
      }
      if (matchingStarted || liveRunning) {
        const since = agentRunningSince.current ?? Date.now()
        terminalDelayMs = Math.max(0, AGENT_MIN_WORKING_MS - (Date.now() - since))
      }
    }
    /* A read-only CLI query carries its own result. If it targeted another
       connection, switch to that connection and apply the result once the
       connect finishes; otherwise the active-view path below handles it. */
    let agentQuery: { readonly connectionId: ConnectionId; readonly query: AgentQueryDetail } | null = null
    if (latestQueryEvent) {
      const { action, connectionId, query } = latestQueryEvent
      if (action === AGENT_QUERY_STARTED_ACTION) {
        showAgentQueryStarted(query.sql, query.readOnly)
      } else if (action === AGENT_QUERY_FAILED_ACTION) {
        const reportFailure = (): void => showAgentQueryFailed(query)
        if (terminalDelayMs > 0) {
          Effect.runFork(
            Effect.sleep(Duration.millis(terminalDelayMs)).pipe(
              Effect.andThen(Effect.sync(reportFailure))
            )
          )
        } else {
          reportFailure()
        }
      } else if (query.readOnly && query.result && connectionId) {
        agentQuery = { connectionId, query }
      } else {
        /* Write query (or a statement without an inline result): finish the
           progress notice and let the refresh paths below reload data. */
        const finish = (): void => {
          clearAgentQueryToast()
          showAgentQueryFinished(query.sql, query.readOnly)
        }
        if (terminalDelayMs > 0) {
          Effect.runFork(
            Effect.sleep(Duration.millis(terminalDelayMs)).pipe(
              Effect.andThen(Effect.sync(finish))
            )
          )
        } else {
          finish()
        }
      }
    }
    const target = activeExplorer.current
    if (agentQuery && target?.id !== agentQuery.connectionId) {
      const wanted = agentQuery
      const token = ++externalSyncToken.current
      Effect.runFork(
        Effect.gen(function* () {
          if (terminalDelayMs > 0) yield* Effect.sleep(Duration.millis(terminalDelayMs))
          const found = yield* configStore.findConnection(wanted.connectionId).pipe(
            Effect.map(value => value as { readonly connection: Connection; readonly database: Database }),
            Effect.orElseSucceed(() => null)
          )
          if (token !== externalSyncToken.current || found === null) return
          yield* Effect.sync(() => {
            if (token !== externalSyncToken.current) return
            pendingAgentQuery.current = { connectionId: wanted.connectionId, query: wanted.query }
            const items = sidebar.itemsRef.current
            const index = items.findIndex(
              node => node.kind === "connection" && node.refId === wanted.connectionId
            )
            if (index >= 0) selectActive(index, "table")
            else jumpToConnection(found.database.projectId, wanted.connectionId, "table")
          })
        }).pipe(
          Effect.catchCause(cause =>
            Effect.sync(() => {
              if (token !== externalSyncToken.current) return
              pendingAgentQuery.current = null
              reportError("explorer.externalSync", describeError(cause), cause)
            })
          )
        )
      )
      return
    }
    if (!target) return
    const token = ++externalSyncToken.current
    const snapshot = { tableName, resultKind, offset: offsetRef.current }

    const program = Effect.gen(function* () {
      if (terminalDelayMs > 0) yield* Effect.sleep(Duration.millis(terminalDelayMs))
      const found = yield* configStore.findConnection(target.id).pipe(
        Effect.map(value => value as { readonly connection: Connection; readonly database: Database }),
        Effect.orElseSucceed(() => null)
      )
      if (token !== externalSyncToken.current) return
      const live = activeExplorer.current
      if (!live || live.id !== target.id) return

      if (found === null) {
        yield* Effect.sync(() => {
          if (token !== externalSyncToken.current || activeExplorer.current?.id !== target.id) return
          generation.current++
          activeExplorer.current = null
          activeHandle.current = null
          Effect.runFork(connectionManager.disconnect(target.id).pipe(Effect.ignore))
          setActive(null)
          setTables([])
          setTableName(null)
          setRows([])
          setColumns([])
          setTableInfo(null)
          setTotal(null)
          setResultKind(null)
          setLoading(false)
          setSearch("")
          resetRedis()
          setStatusPoll(poll => poll + 1)
          toasts.push("info", `connection "${target.database.name}" was removed`)
        })
        return
      }

      const changed =
        connectionSignature(found.connection) !== connectionSignature(live.connection) ||
        found.database.name !== live.database.name ||
        found.database.engine !== live.database.engine ||
        found.database.projectId !== live.database.projectId

      if (!changed) {
        /* Started/failed notices were handled above and do not carry a data
           change that should reload the table. */
        const relevant = externalActivities.filter(
          activity =>
            activity.connectionId === target.id &&
            !(
              activity.kind === AGENT_QUERY_KIND &&
              (activity.action === AGENT_QUERY_STARTED_ACTION ||
                activity.action === AGENT_QUERY_FAILED_ACTION)
            )
        )
        if (relevant.length === 0) return
        if (found.database.engine === "redis") {
          yield* Effect.sync(() => {
            if (token !== externalSyncToken.current || activeExplorer.current?.id !== target.id) return
            reloadRedisCurrent()
            const last = relevant[relevant.length - 1]!
            toasts.push("info", activityToastText(last), 2500)
          })
          return
        }
        if (found.database.engine === "rabbitmq") {
          yield* Effect.sync(() => {
            if (token !== externalSyncToken.current || activeExplorer.current?.id !== target.id) return
            const last = relevant[relevant.length - 1]!
            toasts.push("info", activityToastText(last), 2500)
          })
          return
        }
        if (agentQuery && agentQuery.connectionId === target.id) {
          yield* Effect.sync(() => {
            if (token !== externalSyncToken.current || activeExplorer.current?.id !== target.id) return
            applyAgentQueryResult(agentQuery.query)
          })
          return
        }
        /* SQL: the agent may have changed rows or the table list (DDL through
           `query`), so refresh the table directory before reloading the open
           table on the same page. */
        const handle = activeHandle.current
        const tableList =
          handle && snapshot.resultKind === "table" && snapshot.tableName
            ? yield* schemaInspector.listTables(handle).pipe(Effect.orElseSucceed(() => null))
            : null
        if (token !== externalSyncToken.current || activeExplorer.current?.id !== target.id) return
        yield* Effect.sync(() => {
          if (token !== externalSyncToken.current || activeExplorer.current?.id !== target.id) return
          if (tableList !== null) setTables(tableList)
          if (snapshot.resultKind === "table" && snapshot.tableName) {
            if (tableList === null || tableList.includes(snapshot.tableName)) {
              loadPage(snapshot.tableName, snapshot.offset, true)
            } else if (tableList.length > 0) {
              openTable(tableList[0]!)
            } else {
              setLoading(false)
              setTableName(null)
              setRows([])
              setColumns([])
              setTableInfo(null)
              setTotal(null)
              setResultKind(null)
            }
          }
          const last = relevant[relevant.length - 1]!
          toasts.push("info", activityToastText(last), 2500)
        })
        return
      }

      /* Connection settings changed: reconnect with the fresh config, then
         restore the current table (or the first available view). */
      const gen = ++generation.current
      const updated: ActiveExplorer = {
        id: found.connection.id,
        connection: found.connection,
        database: found.database,
      }
      yield* Effect.sync(() => {
        if (token !== externalSyncToken.current) return
        activeExplorer.current = updated
        activeHandle.current = null
        setActive(updated)
        setLoading(true)
        setError(null)
        setTables([])
        setResultKind(null)
        setTableName(null)
        setRows([])
        setColumns([])
        setTableInfo(null)
        setTotal(null)
        setSearch("")
        resetRedis()
      })
      if (token !== externalSyncToken.current || gen !== generation.current) return

      yield* connectionManager.disconnect(target.id).pipe(Effect.catchCause(() => Effect.void))
      const handle = yield* connectionManager.connect(found.connection.id).pipe(
        Effect.map(value => value as ActiveConnection | null),
        Effect.catchCause(cause =>
          Effect.sync(() => {
            if (gen !== generation.current) return null
            activeExplorer.current = null
            activeHandle.current = null
            setActive(null)
            setLoading(false)
            setStatusPoll(poll => poll + 1)
            reportError("explorer.reconnect", `reconnect failed: ${describeError(cause)}`, cause)
            return null
          })
        )
      )
      if (handle === null || gen !== generation.current || token !== externalSyncToken.current) return
      activeHandle.current = handle

      const tableList =
        handle.engine === "redis"
          ? ["keys"]
          : handle.engine === "rabbitmq"
            ? []
            : yield* schemaInspector.listTables(handle).pipe(Effect.orElseSucceed(() => null))
      if (gen !== generation.current || token !== externalSyncToken.current) return
      yield* Effect.sync(() => {
        if (tableList !== null) setTables(tableList)
        const appliedAgentQuery =
          handle.engine !== "redis" &&
          handle.engine !== "rabbitmq" &&
          agentQuery !== null &&
          agentQuery.connectionId === found.connection.id &&
          applyAgentQueryResult(agentQuery.query)
        if (appliedAgentQuery) {
          /* Keep the query result visible after reconnecting. */
        } else if (handle.engine === "redis") {
          openRedisKeys()
        } else if (handle.engine === "rabbitmq") {
          setLoading(false)
          setTableName(null)
          setRows([])
          setColumns([])
          setTableInfo(null)
          setTotal(null)
          setResultKind(null)
        } else if (snapshot.tableName && snapshot.tableName !== "keys" && tableList?.includes(snapshot.tableName)) {
          setResultKind("table")
          loadPage(snapshot.tableName, snapshot.offset, true)
        } else if (tableList !== null && tableList.length > 0) {
          openTable(tableList[0]!)
        } else {
          setLoading(false)
          setTableName(null)
          setRows([])
          setColumns([])
          setTableInfo(null)
          setTotal(null)
          setResultKind(null)
        }
        toasts.push("info", `reconnected ${found.database.name}`, 2500)
      })
    })

    Effect.runFork(
      program.pipe(
        Effect.catchCause(cause =>
          Effect.sync(() => {
            if (token === externalSyncToken.current) {
              reportError("explorer.externalSync", describeError(cause), cause)
            }
          })
        )
      )
    )
  }, [externalRevision]) // eslint-disable-line react-hooks/exhaustive-deps

  const setSort = (next: SortState | null): void => {
    table.setSort(next)
  }

  const clampColumn = (index: number): number =>
    Math.max(0, Math.min(Math.max(columns.length - 1, 0), Math.floor(index)))

  const setActiveColumn = (next: number | ((current: number) => number)): void => {
    setActiveColumnState(current => clampColumn(typeof next === "function" ? next(current) : next))
  }

  const deleteRows = (rows: ReadonlyArray<Record<string, unknown>>): void => {
    if (guardWrite("deleting rows")) return
    const explorer = activeExplorer.current
    if (!explorer || !tableName) {
      toasts.push("error", "nothing open to delete from")
      return
    }
    if (explorer.database.engine === "redis") {
      deleteRedisRows(rows)
      return
    }
    if (rows.length === 0) {
      toasts.push("info", "no rows to delete")
      return
    }
    if (!tableInfo) {
      toasts.push("error", `no schema info for ${tableName}`)
      return
    }
    const pk = tableInfo.primaryKey
    if (pk.length === 0) {
      toasts.push("error", `table ${tableName} has no primary key — can't delete rows`)
      return
    }
    const engine = explorer.database.engine
    /* One DELETE per row, each keyed on its own primary-key values. Building
       the whole statement up front and running it as a single Effect keeps the
       success/failure reporting in one place. */
    Effect.runFork(
      Effect.gen(function* () {
        const table = yield* cleanIdentifier(engine, tableName)
        const where = yield* Effect.all(
          pk.map(column => Effect.map(cleanIdentifier(engine, column), quoted => `${quoted} = ?`))
        )
        const whereClause = where.join(" AND ")
        for (const row of rows) {
          const params = pk.map(column => row[column])
          yield* queryExecutor.execute(explorer.id, `DELETE FROM ${table} WHERE ${whereClause}`, params)
        }
        toasts.push("success", `deleted ${rows.length} row${rows.length === 1 ? "" : "s"} from ${tableName}`)
        /* Reload the page: DELETE changes the row count, so the count must be
           re-read and the page may now be shorter than the cursor. */
        loadPage(tableName, offset, true)
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.deleteRows", cause)
            toasts.push("error", `delete failed: ${describeError(cause)}`)
          })
        )
      )
    )
  }

  const deleteRedisRows = (rows: ReadonlyArray<Record<string, unknown>>): void => {
    if (guardWrite("deleting rows")) return
    const explorer = activeExplorer.current
    const handle = activeHandle.current
    if (!explorer || explorer.database.engine !== "redis" || !handle) {
      toasts.push("error", "no Redis connection open to delete from")
      return
    }
    if (rows.length === 0) {
      toasts.push("info", "no rows to delete")
      return
    }

    /* The keyspace rows are keys, not fields/members of an open value, so a
       visual selection there deletes the whole keys in one DEL. */
    if (redisViewRef.current?.kind === "keys") {
      const keys = rows.map(row => (typeof row.key === "string" ? row.key : "")).filter(key => key !== "")
      if (keys.length === 0) {
        toasts.push("info", "no keys to delete")
        return
      }
      Effect.runFork(
        Effect.gen(function* () {
          yield* redisInspector.deleteKeys(handle, keys)
          toasts.push("success", `deleted ${keys.length} key${keys.length === 1 ? "" : "s"}`)
          reloadRedisCurrent()
        }).pipe(
          Effect.catch(cause =>
            Effect.sync(() => {
              errorLog.append("explorer.deleteRedisKeys", cause)
              toasts.push("error", `delete failed: ${describeError(cause)}`)
            })
          )
        )
      )
      return
    }

    const info = redisInfo
    if (!info) {
      toasts.push("error", "no Redis value open to delete from")
      return
    }
    Effect.runFork(
      Effect.gen(function* () {
        yield* redisInspector.deleteRows(handle, info, rows)
        toasts.push("success", `deleted ${rows.length} row${rows.length === 1 ? "" : "s"} from ${info.key}`)
        reloadRedisCurrent()
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.deleteRedisRows", cause)
            toasts.push("error", `delete failed: ${describeError(cause)}`)
          })
        )
      )
    )
  }

  const deleteRedisKey = (): void => {
    if (guardWrite("deleting keys")) return
    const explorer = activeExplorer.current
    const handle = activeHandle.current
    if (!explorer || explorer.database.engine !== "redis" || !handle) {
      toasts.push("error", "no Redis connection open to delete a key")
      return
    }
    const info = redisInfo
    const key = info?.key ?? tableName
    if (!key) {
      toasts.push("error", "no Redis key open to delete")
      return
    }
    Effect.runFork(
      Effect.gen(function* () {
        yield* redisInspector.deleteKey(handle, key)
        toasts.push("success", `deleted ${key}`)
        /* If we were looking at this key, drop back to the keyspace. */
        if (redisViewRef.current?.kind === "key" && redisViewRef.current.key === key) {
          backToRedisKeys()
        } else {
          reloadRedisCurrent()
        }
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.deleteRedisKey", cause)
            toasts.push("error", `delete failed: ${describeError(cause)}`)
          })
        )
      )
    )
  }

  const deleteRedisKeyByName = (key: string): void => {
    if (guardWrite("deleting keys")) return
    const explorer = activeExplorer.current
    const handle = activeHandle.current
    if (!explorer || explorer.database.engine !== "redis" || !handle || !key) {
      toasts.push("error", "no Redis connection open to delete a key")
      return
    }
    Effect.runFork(
      Effect.gen(function* () {
        yield* redisInspector.deleteKey(handle, key)
        toasts.push("success", `deleted ${key}`)
        /* If we were looking at this key, drop back to the keyspace. */
        if (redisViewRef.current?.kind === "key" && redisViewRef.current.key === key) {
          backToRedisKeys()
        } else {
          reloadRedisCurrent()
        }
      }).pipe(
        Effect.catch(cause =>
          Effect.sync(() => {
            errorLog.append("explorer.deleteRedisKeyByName", cause)
            toasts.push("error", `delete failed: ${describeError(cause)}`)
          })
        )
      )
    )
  }

  /* Light session restore: remember the last connection/table and reopen it
     once the project tree has loaded. A missing or stale setting is silent. */
  const restoreAttempted = useRef(false)
  useEffect(() => {
    if (restoreAttempted.current || sidebar.items.length === 0) return
    restoreAttempted.current = true
    Effect.runFork(
      Effect.gen(function* () {
        const raw = yield* configStore.getSetting("session.last")
        if (!raw) return
        const parsed = yield* Effect.try(() => JSON.parse(raw) as {
          projectId?: string
          connectionId?: string
          table?: string
        })
        if (!parsed.connectionId) return
        const projectId = parsed.projectId ?? sidebar.items.find(
          node => node.kind === "connection" && node.refId === parsed.connectionId
        )?.project?.id
        if (!projectId) return
        yield* Effect.sync(() =>
          jumpToConnection(projectId as ProjectId, parsed.connectionId as ConnectionId, "sidebar", parsed.table)
        )
      }).pipe(Effect.catch(() => Effect.void))
    )
  }, [sidebar.items.length, configStore])

  useEffect(() => {
    if (!active || !tableName || resultKind !== "table") return
    const payload = JSON.stringify({
      projectId: active.database.projectId,
      connectionId: active.id,
      table: tableName,
    })
    Effect.runFork(configStore.setSetting("session.last", payload).pipe(Effect.catch(() => Effect.void)))
  }, [active, tableName, resultKind, configStore])

  /* Per-table view state: sort, filter, and active column. Redis views are
     page-local and RabbitMQ has no grid, so only SQL tables persist. */
  const viewKey =
    active && tableName && resultKind === "table" &&
    active.database.engine !== "redis" && active.database.engine !== "rabbitmq"
      ? tableViewKey(active.id, tableName)
      : null
  /* Null until the stored view for `viewKey` has been applied. The save effect
     checks it so the previous table's sort is not written under the new key
     between the table load and the restore. */
  const viewRestoredRef = useRef<string | null>(null)

  useEffect(() => {
    if (!viewKey) {
      viewRestoredRef.current = null
      return undefined
    }
    let cancelled = false
    viewRestoredRef.current = null
    Effect.runFork(
      Effect.gen(function* () {
        const raw = yield* configStore.getSetting(viewKey)
        if (cancelled) return
        const view = parseTableViewState(raw)
        table.setSort(view?.sort ?? null)
        setSearch(view?.search ?? "")
        setActiveColumnState(clampColumn(view?.activeColumn ?? 0))
        viewRestoredRef.current = viewKey
      }).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            if (cancelled) return
            table.setSort(null)
            setSearch("")
            setActiveColumnState(0)
            viewRestoredRef.current = viewKey
          })
        )
      )
    )
    return () => {
      cancelled = true
    }
    /* `table` and `clampColumn` are render closures; only the identity of the
       table being viewed should trigger a restore. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKey, configStore])

  useEffect(() => {
    if (!viewKey || viewRestoredRef.current !== viewKey) return
    const payload = serializeTableViewState({ sort: table.sort, search, activeColumn })
    Effect.runFork(configStore.setSetting(viewKey, payload).pipe(Effect.catch(() => Effect.void)))
  }, [viewKey, table.sort, search, activeColumn, configStore])

  const result = useMemo<UseExplorerResult>(
    () => ({
      sidebar,
      focus,
      setFocus,
      statuses,
      active,
      tables,
      loading,
      error,
      tableName,
      table,
      tableInfo,
      total,
      redisView,
      redisInfo,
      redisPage,
      openRedisKey,
      backToRedisKeys,
      lastQueryMs,
      readOnly,
      queryMode: resultKind === "query",
      agentActivity,
      sort: table.sort,
      offset,
      pageSize,
      hasNextPage,
      hasPrevPage,
      nextPage,
      prevPage,
      setPageSize,
      setSort,
      activeColumn,
      setActiveColumn,
      search,
      setSearch,
      searchCount: searchedRows.length,
      selectActive,
      openTable,
      cycleConnection,
      jumpToConnection,
      saveRow,
      deleteRows,
      deleteRedisRows,
      deleteRedisKey,
      deleteRedisKeyByName,
      renameRedisKey,
      createRedisKey,
      setRedisTtl,
      runRedisCommand,
      readRedisText,
      saveRedisText,
      saveRedisRow,
      insertRow,
      insertRows,
      runQuery,
      cancelQuery,
    }),
    [
      sidebar,
      focus,
      setFocus,
      statuses,
      active,
      tables,
      loading,
      error,
      tableName,
      table,
      tableInfo,
      total,
      redisView,
      redisInfo,
      redisPage,
      redisNextToken,
      redisPageIndex,
      lastQueryMs,
      readOnly,
      resultKind,
      agentActivity,
      table.sort,
      activeColumn,
      setActiveColumn,
      search,
      setSearch,
      offset,
      pageSize,
      hasNextPage,
      hasPrevPage,
      searchedRows.length,
      saveRow,
      deleteRows,
      deleteRedisRows,
      deleteRedisKey,
      deleteRedisKeyByName,
      renameRedisKey,
      createRedisKey,
      setRedisTtl,
      runRedisCommand,
      readRedisText,
      saveRedisText,
      saveRedisRow,
      insertRow,
      insertRows,
      runQuery,
      cancelQuery,
    ]
  )

  return result
}

export type { SidebarNode }
