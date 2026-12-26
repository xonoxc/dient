/**
 * TUI side of the app-operation interface.
 *
 * Screens register a live controller (snapshot + action handlers) with the
 * provider. The provider publishes the merged snapshot on a small heartbeat,
 * polls for commands targeted at this session, runs them, waits a beat for
 * React to commit, publishes the new snapshot, and acknowledges the command.
 */
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react"
import { Effect } from "effect"
import { useServices } from "@/app-context"
import type { AppCommandRecord } from "@/config"
import {
  AGENT_ACTION_DONE,
  AGENT_ACTION_FAILED,
  AGENT_ACTION_KIND,
  AGENT_ACTION_STARTED,
  encodeAgentActionDetail,
} from "@/query/agent-action"
import {
  APP_ACTION_ACK_DELAY_MS,
  APP_COMMAND_POLL_MS,
  APP_SESSION_HEARTBEAT_MS,
  actionMetadata,
  composeAppSnapshot,
  makeAppSessionId,
  redactAppValue,
  type AppActionArgs,
  type AppActionMetadata,
  type AppActionSpec,
} from "./protocol"

export interface AppControllerView {
  readonly snapshot: Record<string, unknown>
  readonly actions: ReadonlyArray<AppActionSpec>
}

interface AppControllerHandle {
  readonly id: string
  readonly read: () => AppControllerView
}

interface RegisteredAction {
  readonly controller: string
  readonly action: AppActionSpec
}

export interface AppControlRegistry {
  readonly register: (handle: AppControllerHandle) => () => void
  readonly snapshotControllers: () => Record<string, Record<string, unknown>>
  readonly actionsMetadata: () => ReadonlyArray<AppActionMetadata>
  readonly findAction: (name: string) => RegisteredAction | undefined
}

const AppControlContext = createContext<AppControlRegistry | null>(null)

export function useAppControl(): AppControlRegistry {
  const registry = useContext(AppControlContext)
  if (!registry) throw new Error("useAppControl() used outside of an <AppControlProvider>")
  return registry
}

/**
 * Register a controller for the lifetime of the calling component. The
 * latest snapshot and action closures are read through a ref, so screens can
 * pass fresh render state without re-registering every frame.
 */
export function useAppController(id: string, controller: AppControllerView): void {
  const registry = useAppControl()
  const latest = useRef(controller)
  latest.current = controller
  useEffect(
    () => registry.register({ id, read: () => latest.current }),
    [registry, id]
  )
}

const serializeResult = (value: unknown): unknown => {
  try {
    return JSON.parse(JSON.stringify(redactAppValue(value ?? null)))
  } catch {
    return String(value)
  }
}

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : typeof cause === "string" ? cause : String(cause)

export function AppControlProvider({ children }: { readonly children?: ReactNode }) {
  const { configStore } = useServices()
  const sessionId = useMemo(() => makeAppSessionId(), [])

  const registry = useMemo<AppControlRegistry>(() => {
    const controllers = new Map<string, AppControllerHandle>()
    const readController = (handle: AppControllerHandle): AppControllerView => handle.read()
    const all = (): ReadonlyArray<{ readonly id: string; readonly view: AppControllerView }> =>
      [...controllers.entries()].map(([id, handle]) => ({ id, view: readController(handle) }))
    const actionList = (): ReadonlyArray<RegisteredAction> => {
      const byName = new Map<string, RegisteredAction>()
      for (const { id, view } of all()) {
        for (const action of view.actions) {
          byName.set(action.name, { controller: id, action })
        }
      }
      return [...byName.values()]
    }
    return {
      register: handle => {
        controllers.set(handle.id, handle)
        return () => {
          if (controllers.get(handle.id) === handle) controllers.delete(handle.id)
        }
      },
      snapshotControllers: () => {
        const snapshots: Record<string, Record<string, unknown>> = {}
        for (const { id, view } of all()) snapshots[id] = view.snapshot
        return snapshots
      },
      actionsMetadata: () =>
        actionList().flatMap(entry => [actionMetadata(entry.controller, entry.action)]),
      findAction: name => actionList().find(entry => entry.action.name === name),
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let polling = false
    let lastJson = ""
    let lastPublishedAt = 0

    /** Publish an activity entry so the explorer's agent island shows that an
        agent is operating the app. Best-effort: a failed log write must never
        fail the command itself. */
    const recordAction = async (
      action: string,
      phase: "started" | "done" | "failed",
      error?: string
    ): Promise<void> => {
      try {
        await Effect.runPromise(
          configStore.recordActivity({
            kind: AGENT_ACTION_KIND,
            action:
              phase === "started"
                ? AGENT_ACTION_STARTED
                : phase === "done"
                  ? AGENT_ACTION_DONE
                  : AGENT_ACTION_FAILED,
            detail: encodeAgentActionDetail({ action, ...(error ? { error } : {}) }),
          })
        )
      } catch {
        /* Ignore activity log failures; the command result is the contract. */
      }
    }

    const buildSnapshot = (): Record<string, unknown> => {
        return composeAppSnapshot({
        sessionId,
        pid: process.pid,
        controllers: registry.snapshotControllers(),
        actions: registry.actionsMetadata(),
      })
    }

    const publish = async (force: boolean): Promise<void> => {
      if (cancelled) return
      const snapshot = buildSnapshot()
      /* Compare semantic content (without the publish timestamp) so an
         unchanged snapshot only writes its heartbeat once per interval. */
      const json = JSON.stringify(snapshot)
      const now = Date.now()
      if (!force && json === lastJson && now - lastPublishedAt < APP_SESSION_HEARTBEAT_MS) return
      const stamped = { ...snapshot, updatedAt: new Date().toISOString() }
      await Effect.runPromise(
        configStore.publishAppSession({
          sessionId,
          pid: process.pid,
          screen: typeof snapshot.screen === "string" ? snapshot.screen : null,
          snapshot: stamped,
        })
      )
      lastJson = json
      lastPublishedAt = Date.now()
    }

    const complete = async (
      command: AppCommandRecord,
      input: Parameters<typeof configStore.completeAppCommand>[1]
    ): Promise<void> => {
      try {
        await Effect.runPromise(configStore.completeAppCommand(command.id, input))
      } catch {
        /* A deleted session cascades the command; nothing left to acknowledge. */
      }
    }

    const runCommand = async (command: AppCommandRecord): Promise<void> => {
      const found = registry.findAction(command.action)
      if (!found) {
        await recordAction(command.action, "failed", `unknown action: ${command.action}`)
        await complete(command, { status: "failed", error: `unknown action: ${command.action}` })
        return
      }
      await recordAction(command.action, "started")
      try {
        const args: AppActionArgs = command.args
        const result = await Promise.resolve(found.action.run(args))
        /* Let React commit the new snapshot before acknowledging. */
        await new Promise(resolve => setTimeout(resolve, APP_ACTION_ACK_DELAY_MS))
        await publish(true)
        await recordAction(command.action, "done")
        await complete(command, { status: "done", result: serializeResult(result) })
      } catch (cause) {
        const error = errorMessage(cause)
        await recordAction(command.action, "failed", error)
        await complete(command, { status: "failed", error })
      }
    }

    const tick = async (): Promise<void> => {
      if (cancelled || polling) return
      polling = true
      try {
        const pending = await Effect.runPromise(configStore.listPendingAppCommands(sessionId, 20))
        for (const command of pending) {
          if (cancelled) break
          await runCommand(command)
        }
        await publish(false)
      } catch {
        /* Keep polling through transient SQLite contention. */
      } finally {
        polling = false
      }
    }

    const schedule = (): void => {
      if (cancelled) return
      timer = setTimeout(() => {
        timer = null
        void tick().finally(schedule)
      }, APP_COMMAND_POLL_MS)
    }

    /* Publish immediately so a CLI started right after the TUI appears does
       not race the first heartbeat. */
    void publish(true)
      .catch(() => {})
      .finally(schedule)

    return () => {
      cancelled = true
      if (timer !== null) clearTimeout(timer)
      try {
        void Effect.runPromise(configStore.removeAppSession(sessionId)).catch(() => {})
      } catch {
        /* Store already gone while the app is tearing down. */
      }
    }
  }, [configStore, registry, sessionId])

  return <AppControlContext.Provider value={registry}>{children}</AppControlContext.Provider>
}
