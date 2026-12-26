import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Effect, Result } from "effect"
import { stringifyJson, parseJson } from "@/effect/json"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react"
import type { ScrollBoxRenderable } from "@opentui/core"
import {
  useCommandLine,
  useConfigRevision,
  useDialog,
  useRouter,
  useServices,
  useSessionStatus,
  useTextInput,
  useToasts,
} from "@/app-context"
import type { ActiveExplorer } from "@/explorer/use-explorer"
import { useAppController } from "@/app-control/context"
import type { AppActionArgs, AppActionSpec } from "@/app-control/protocol"
import { editTextInEditor } from "@/editor/edit-text-in-editor"
import { normalModeKey } from "@/ui/text-entry"
import { LoadingIndicator } from "@/ui/loading-indicator"
import { writeSystemClipboard } from "@/ui/clipboard"
import type { ActiveConnection } from "@/drivers/types"
import type { RabbitBinding, RabbitConsumer, RabbitExchange, RabbitMessage, RabbitQueue } from "@/rabbitmq/driver"
import { useTheme } from "@/theme-context"
import { describeError } from "@/errors/describe"
import { wrapText } from "@/explorer/cell-viewer"

type WorkspaceTab = "queues" | "exchanges" | "bindings" | "messages"
type QueueSort = "manual" | "name" | "depth" | "consumers"

const TABS: ReadonlyArray<{ readonly id: WorkspaceTab; readonly label: string }> = [
  { id: "queues", label: "QUEUES" },
  { id: "exchanges", label: "EXCHANGES" },
  { id: "bindings", label: "ROUTES" },
  { id: "messages", label: "MESSAGES" },
]

const clampCursor = (cursor: number, length: number): number => Math.max(0, Math.min(cursor, length - 1))

const asJsonText = (value: unknown): string => {
  return Result.getOrElse(stringifyJson(value, 2), () => String(value))
}

const payloadPreview = (value: string): string => {
  const parsed = parseJson(value)
  if (Result.isFailure(parsed)) return value
  return Result.getOrElse(stringifyJson(parsed.success), () => value)
}

const payloadDocument = (value: string): string => {
  const parsed = parseJson(value)
  if (Result.isFailure(parsed)) return value
  return Result.getOrElse(stringifyJson(parsed.success, 2), () => value)
}

const parseEditorJson = (text: string): Record<string, unknown> => {
  const parsed = parseJson(text)
  if (Result.isFailure(parsed)) throw parsed.failure
  const value = parsed.success
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected a JSON object")
  }
  return value as Record<string, unknown>
}

const readStringArg = (args: AppActionArgs, key: string): string | undefined => {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string") throw new Error(`${key} must be a string`)
  return value
}

const readBooleanArg = (args: AppActionArgs, key: string): boolean | undefined => {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value === "boolean") return value
  if (value === "true") return true
  if (value === "false") return false
  throw new Error(`${key} must be a boolean`)
}

const readNumberArg = (args: AppActionArgs, key: string): number | undefined => {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  const parsed =
    typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN
  if (!Number.isFinite(parsed)) throw new Error(`${key} must be a number`)
  return parsed
}

const readJsonObjectArg = (args: AppActionArgs, key: string): Record<string, unknown> | undefined => {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  let resolved: unknown = value
  if (typeof value === "string") {
    const parsed = parseJson(value)
    if (Result.isFailure(parsed)) {
      throw new Error(`${key} must be a JSON object: ${describeError(parsed.failure)}`)
    }
    resolved = parsed.success
  }
  if (resolved === null || typeof resolved !== "object" || Array.isArray(resolved)) {
    throw new Error(`${key} must be a JSON object`)
  }
  return resolved as Record<string, unknown>
}

const isWorkspaceTab = (value: string): value is WorkspaceTab =>
  value === "queues" || value === "exchanges" || value === "bindings" || value === "messages"

const isQueueSort = (value: string): value is QueueSort =>
  value === "manual" || value === "name" || value === "depth" || value === "consumers"

const isExchangeType = (value: string): value is "direct" | "fanout" | "topic" | "headers" =>
  value === "direct" || value === "fanout" || value === "topic" || value === "headers"

const volumeBar = (value: number, max: number, width = 16): string => {
  const filled = Math.max(0, Math.min(width, Math.round((value / Math.max(max, 1)) * width)))
  return `${"▰".repeat(filled)}${"▱".repeat(width - filled)}`
}

export function RabbitMqWorkspace({ active, focused }: { readonly active: ActiveExplorer; readonly focused: boolean }) {
  const theme = useTheme()
  const c = theme.colors
  const { connectionManager, rabbitmqDriver } = useServices()
  const { setStatus } = useSessionStatus()
  const { externalRevision, externalActivities } = useConfigRevision()
  const toasts = useToasts()
  const dialog = useDialog()
  const router = useRouter()
  const commandLine = useCommandLine()
  const textInput = useTextInput()
  const renderer = useRenderer()
  const { width, height } = useTerminalDimensions()

  const [handle, setHandle] = useState<ActiveConnection | null>(null)
  const [queues, setQueues] = useState<ReadonlyArray<RabbitQueue>>([])
  const [exchanges, setExchanges] = useState<ReadonlyArray<RabbitExchange>>([])
  const [bindings, setBindings] = useState<ReadonlyArray<RabbitBinding>>([])
  const [consumers, setConsumers] = useState<ReadonlyArray<RabbitConsumer>>([])
  const [messages, setMessages] = useState<ReadonlyArray<RabbitMessage>>([])
  const [tab, setTab] = useState<WorkspaceTab>("queues")
  const [queueSort, setQueueSort] = useState<QueueSort>("manual")
  const [queueOrder, setQueueOrder] = useState<ReadonlyArray<string>>([])
  const [cursor, setCursor] = useState(0)
  const [messageCursor, setMessageCursor] = useState(0)
  const [messageQueue, setMessageQueue] = useState("")
  const [reverseMessages, setReverseMessages] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const editorBusyRef = useRef(false)
  const scrollRef = useRef<ScrollBoxRenderable | null>(null)

  useEffect(() => {
    let cancelled = false
    setHandle(null)
    setQueues([])
    setExchanges([])
    setBindings([])
    setConsumers([])
    setMessages([])
    setQueueOrder([])
    setQueueSort("manual")
    setTab("queues")
    setCursor(0)
    setMessageCursor(0)
    setMessageQueue("")
    setError(null)
    Effect.runPromise(connectionManager.connect(active.id)).then(
      connected => {
        if (!cancelled) setHandle(connected)
      },
      cause => {
        if (!cancelled) setError(describeError(cause))
      }
    )
    return () => {
      cancelled = true
    }
  }, [active.id, active.connection, connectionManager])

  const refresh = useCallback(async () => {
    if (!handle) return
    setLoading(true)
    setError(null)
    try {
      const [nextQueues, nextExchanges, nextBindings, nextConsumers] = await Effect.runPromise(
        Effect.all(
          [
            rabbitmqDriver.listQueues(handle),
            rabbitmqDriver.listExchanges(handle),
            rabbitmqDriver.listBindings(handle),
            rabbitmqDriver.listConsumers(handle).pipe(Effect.orElseSucceed(() => [])),
          ],
          { concurrency: 4 }
        )
      )
      setQueues(nextQueues)
      setExchanges(nextExchanges)
      setBindings(nextBindings.filter(binding => binding.destination_type === "queue"))
      setConsumers(nextConsumers)
      setQueueOrder(current => {
        const names = nextQueues.map(queue => queue.name).sort((a, b) => a.localeCompare(b))
        return [...current.filter(name => names.includes(name)), ...names.filter(name => !current.includes(name))]
      })
    } catch (cause) {
      const message = describeError(cause)
      setError(message)
      toasts.push("error", `RabbitMQ refresh failed: ${message}`)
    } finally {
      setLoading(false)
    }
  }, [handle, rabbitmqDriver, toasts])

  useEffect(() => {
    if (handle) void refresh()
  }, [handle, refresh])

  const currentQueues = useMemo(() => {
    const byName = new Map(queues.map(queue => [queue.name, queue]))
    if (queueSort === "name") return [...queues].sort((a, b) => a.name.localeCompare(b.name))
    if (queueSort === "depth") return [...queues].sort((a, b) => (b.messages ?? 0) - (a.messages ?? 0))
    if (queueSort === "consumers") return [...queues].sort((a, b) => (b.consumers ?? 0) - (a.consumers ?? 0))
    return [
      ...queueOrder.map(name => byName.get(name)).filter((queue): queue is RabbitQueue => queue !== undefined),
      ...queues.filter(queue => !queueOrder.includes(queue.name)),
    ]
  }, [queues, queueOrder, queueSort])

  const selectedQueue = tab === "queues" ? (currentQueues[clampCursor(cursor, currentQueues.length)] ?? null) : null
  const currentExchanges = exchanges.filter(exchange => exchange.name !== "")
  const selectedExchange =
    tab === "exchanges" ? (currentExchanges[clampCursor(cursor, currentExchanges.length)] ?? null) : null
  const currentBindings = bindings
  const selectedBinding =
    tab === "bindings" ? (currentBindings[clampCursor(cursor, currentBindings.length)] ?? null) : null
  const shownMessages = reverseMessages ? [...messages].reverse() : messages
  const selectedMessage = shownMessages[clampCursor(messageCursor, shownMessages.length)]
  const headerContext =
    tab === "queues" && selectedQueue
      ? `QUEUE · ${selectedQueue.name}`
      : tab === "exchanges" && selectedExchange
        ? `EXCHANGE · ${selectedExchange.name}`
        : tab === "bindings" && selectedBinding
          ? `ROUTE · ${selectedBinding.source || "default"} → ${selectedBinding.destination}`
          : tab === "messages" && messageQueue
            ? `QUEUE · ${messageQueue}`
            : null
  const readyCount = queues.reduce((total, queue) => total + (queue.messages_ready ?? 0), 0)
  const unackedCount = queues.reduce((total, queue) => total + (queue.messages_unacknowledged ?? 0), 0)
  const maxDepth = Math.max(1, ...queues.map(queue => queue.messages_ready ?? 0))
  const contentWidth = Math.max(16, width - 2 - 2 - 32 - 1)
  const headerContextWidth = Math.max(8, Math.min(48, contentWidth - 58))
  const showInspector = contentWidth >= 88
  const listWidth = showInspector ? Math.floor(contentWidth * 0.46) : contentWidth
  const inspectorWidth = Math.max(18, contentWidth - listWidth - 3)

  useEffect(() => {
    const box = scrollRef.current
    if (!box) return
    const index = tab === "messages" ? messageCursor : cursor
    const max = Math.max(0, box.scrollHeight - box.height)
    const rowHeight = tab === "queues" ? 1 : 2
    box.scrollTop = Math.max(0, Math.min(max, index * rowHeight - Math.floor(box.height / 2)))
  }, [
    tab,
    cursor,
    messageCursor,
    currentQueues.length,
    currentExchanges.length,
    currentBindings.length,
    shownMessages.length,
  ])

  const reloadMessages = useCallback(async () => {
    if (!handle || !messageQueue) return
    setLoading(true)
    try {
      const next = await Effect.runPromise(rabbitmqDriver.peekMessages(handle, messageQueue, 40))
      setMessages(next)
      setMessageCursor(current => clampCursor(current, next.length))
    } catch (cause) {
      toasts.push("error", `could not peek ${messageQueue}: ${describeError(cause)}`)
    } finally {
      setLoading(false)
    }
  }, [handle, messageQueue, rabbitmqDriver, toasts])

  /* An agent CLI command mutated this broker: refresh queues/exchanges/bindings
     and the open message list in place. */
  useEffect(() => {
    if (externalRevision === 0) return
    if (!externalActivities.some(activity => activity.connectionId === active.id)) return
    void refresh()
    if (tab === "messages" && messageQueue !== "") void reloadMessages()
  }, [externalRevision]) // eslint-disable-line react-hooks/exhaustive-deps

  const run = useCallback(
    <A,>(effect: Effect.Effect<A, unknown>, success?: (value: A) => void, successText = "broker updated") => {
      if (!handle) return
      Effect.runPromise(effect).then(
        value => {
          success?.(value)
          if (successText) toasts.push("success", successText)
          void refresh()
          if (tab === "messages") void reloadMessages()
        },
        cause => toasts.push("error", describeError(cause))
      )
    },
    [handle, refresh, reloadMessages, tab, toasts]
  )

  const actionError = (label: string, message: string): Error => {
    const full = `${label}: ${message}`
    toasts.push("error", full)
    return new Error(full)
  }

  const requireHandle = (label: string): ActiveConnection => {
    if (!handle) throw actionError(label, "RabbitMQ is not connected")
    return handle
  }

  const runBrokerAction = async <A,>(
    label: string,
    effect: (conn: ActiveConnection) => Effect.Effect<A, unknown>,
    successText?:
      string | ((value: A) => { readonly kind: "info" | "success" | "warning"; readonly text: string } | null)
  ): Promise<A> => {
    const conn = requireHandle(label)
    try {
      const value = await Effect.runPromise(effect(conn))
      if (typeof successText === "string") toasts.push("success", successText)
      else if (typeof successText === "function") {
        const feedback = successText(value)
        if (feedback) toasts.push(feedback.kind, feedback.text)
      }
      await refresh()
      if (tab === "messages" && messageQueue !== "") await reloadMessages()
      return value
    } catch (cause) {
      const message = describeError(cause)
      toasts.push("error", `${label}: ${message}`)
      throw new Error(`${label}: ${message}`)
    }
  }

  const runEditor = (label: string, content: string, onSave: (text: string) => void, extension = ".json"): void => {
    if (editorBusyRef.current) return
    editorBusyRef.current = true
    editTextInEditor({
      renderer,
      label,
      filename: label.replace(/[^A-Za-z0-9_-]+/g, "-").toLowerCase(),
      extension,
      content,
      callbacks: {
        notice: message => toasts.push("info", message),
        error: message => toasts.push("error", message),
        done: () => {
          editorBusyRef.current = false
        },
        onSave,
      },
    })
  }

  const createQueue = (): void => {
    runEditor("New queue", asJsonText({ name: "jobs", durable: true, arguments: {} }), text => {
      try {
        const draft = parseEditorJson(text)
        const name = typeof draft.name === "string" ? draft.name.trim() : ""
        if (!name) throw new Error("queue name is required")
        if (
          draft.arguments !== undefined &&
          (draft.arguments === null || typeof draft.arguments !== "object" || Array.isArray(draft.arguments))
        ) {
          throw new Error("arguments must be a JSON object")
        }
        run(
          rabbitmqDriver.declareQueue(handle!, name, {
            durable: draft.durable !== false,
            arguments: draft.arguments as Record<string, unknown> | undefined,
          }),
          undefined,
          `declared queue ${name}`
        )
      } catch (cause) {
        toasts.push("error", `queue form: ${describeError(cause)}`)
      }
    })
  }

  const createExchange = (): void => {
    runEditor("New exchange", asJsonText({ name: "events", type: "topic", durable: true }), text => {
      try {
        const draft = parseEditorJson(text)
        const name = typeof draft.name === "string" ? draft.name.trim() : ""
        const type = draft.type
        if (!name) throw new Error("exchange name is required")
        if (type !== "direct" && type !== "fanout" && type !== "topic" && type !== "headers") {
          throw new Error("type must be direct, fanout, topic, or headers")
        }
        run(
          rabbitmqDriver.declareExchange(handle!, name, type, {
            durable: draft.durable !== false,
            autoDelete: draft.autoDelete === true,
          }),
          undefined,
          `declared exchange ${name}`
        )
      } catch (cause) {
        toasts.push("error", `exchange form: ${describeError(cause)}`)
      }
    })
  }

  const publish = (queue?: RabbitQueue, exchange?: RabbitExchange, message?: RabbitMessage): void => {
    const targetExchange = message?.exchange ?? exchange?.name ?? ""
    const initial = message
      ? asJsonText({ routingKey: message.routing_key, payload: message.payload, properties: message.properties ?? {} })
      : asJsonText({ routingKey: queue?.name ?? "", payload: "", properties: {} })
    runEditor(message ? "Edit and republish message" : "Publish message", initial, text => {
      try {
        const draft = parseEditorJson(text)
        if (typeof draft.payload !== "string") throw new Error("payload must be a string")
        const route = typeof draft.routingKey === "string" ? draft.routingKey : (queue?.name ?? "")
        const properties = draft.properties
        if (
          properties !== undefined &&
          (properties === null || typeof properties !== "object" || Array.isArray(properties))
        ) {
          throw new Error("properties must be a JSON object")
        }
        run(
          rabbitmqDriver.publish(
            handle!,
            targetExchange,
            route,
            draft.payload,
            properties as Record<string, unknown> | undefined
          ),
          routed =>
            toasts.push(
              routed ? "success" : "warning",
              routed ? "published · routed to a queue" : "published · unrouted"
            ),
          ""
        )
      } catch (cause) {
        toasts.push("error", `message form: ${describeError(cause)}`)
      }
    })
  }

  const bindQueue = (queue: RabbitQueue): void => {
    runEditor("Bind queue", asJsonText({ exchange: "", routingKey: "" }), text => {
      try {
        const draft = parseEditorJson(text)
        const exchange = typeof draft.exchange === "string" ? draft.exchange.trim() : ""
        if (!exchange) throw new Error("exchange name is required")
        const routingKey = typeof draft.routingKey === "string" ? draft.routingKey : ""
        const args = draft.arguments
        if (args !== undefined && (args === null || typeof args !== "object" || Array.isArray(args))) {
          throw new Error("arguments must be a JSON object")
        }
        run(
          rabbitmqDriver.bindQueue(
            handle!,
            exchange,
            queue.name,
            routingKey,
            args as Record<string, unknown> | undefined
          ),
          undefined,
          `bound ${queue.name} to ${exchange}`
        )
      } catch (cause) {
        toasts.push("error", `binding form: ${describeError(cause)}`)
      }
    })
  }

  const peekQueueNow = async (queueName: string): Promise<ReadonlyArray<RabbitMessage>> => {
    if (!handle) throw new Error("RabbitMQ is not connected")
    setMessageQueue(queueName)
    setMessages([])
    setMessageCursor(0)
    setReverseMessages(false)
    setTab("messages")
    setLoading(true)
    try {
      const result = await Effect.runPromise(rabbitmqDriver.peekMessages(handle, queueName, 40))
      setMessages(result)
      setLoading(false)
      if (result.length === 0) toasts.push("info", `${queueName} has no ready messages`)
      return result
    } catch (cause) {
      setLoading(false)
      const message = describeError(cause)
      toasts.push("error", `could not peek ${queueName}: ${message}`)
      throw new Error(`could not peek ${queueName}: ${message}`)
    }
  }

  const peek = (queue: RabbitQueue): void => {
    void peekQueueNow(queue.name).catch(() => {})
  }

  const confirmDelete = async (kind: "queue" | "exchange", name: string): Promise<void> => {
    const ok = await dialog.confirm({
      title: `Delete ${kind} ${name}?`,
      body:
        kind === "queue" ? "This removes the queue and its messages." : "This removes the exchange and its bindings.",
      okLabel: `delete ${kind}`,
      danger: true,
    })
    if (!ok) return
    run(
      kind === "queue" ? rabbitmqDriver.deleteQueue(handle!, name) : rabbitmqDriver.deleteExchange(handle!, name),
      undefined,
      `deleted ${kind} ${name}`
    )
  }

  const purgeQueue = async (queue: RabbitQueue): Promise<void> => {
    const ok = await dialog.confirm({
      title: `Purge ${queue.name}?`,
      body: `Remove ${queue.messages_ready ?? 0} ready messages from this queue? Unacknowledged messages are not purged.`,
      okLabel: "purge ready",
      danger: true,
    })
    if (ok) run(rabbitmqDriver.purgeQueue(handle!, queue.name), undefined, `purged ${queue.name}`)
  }

  /* The management API can pop one ready message at a time, but it cannot move
     a message by delivery tag. "Move next" is therefore explicit: it consumes
     the head of the source queue and republishes it through the default
     exchange. The destination is verified before the pop so a typo cannot eat
     the source message. */
  const moveNextMessage = (queueName: string): void => {
    if (!handle) return
    runEditor("Move next message", `${JSON.stringify({ source: queueName, target: "" }, null, 2)}\n`, text => {
      try {
        const draft = parseEditorJson(text)
        const source = typeof draft.source === "string" ? draft.source.trim() : queueName
        const target = typeof draft.target === "string" ? draft.target.trim() : ""
        if (!target) throw new Error("target queue is required")
        if (target === source) throw new Error("target must differ from the source queue")
        void dialog
          .confirm({
            title: `Move head of ${source} to ${target}?`,
            body: `This consumes the next ready message from "${source}" and republishes it to "${target}". If the publish fails after the consume, the message cannot be restored.`,
            okLabel: "move message",
            danger: true,
          })
          .then(ok => {
            if (!ok) return
            run(
              rabbitmqDriver.moveMessage(handle!, source, target),
              result => {
                if (result.moved) {
                  toasts.push("success", `moved one message to ${target}`)
                } else {
                  toasts.push("info", `${source} has no ready messages to move`)
                }
              },
              ""
            )
          })
      } catch (cause) {
        toasts.push("error", `move form: ${describeError(cause)}`)
      }
    })
  }

  const selectTab = (next: WorkspaceTab): void => {
    setTab(next)
    setCursor(0)
  }

  const moveQueuePosition = (delta: -1 | 1): void => {
    const from = clampCursor(cursor, currentQueues.length)
    const to = Math.max(0, Math.min(currentQueues.length - 1, from + delta))
    if (from === to) return
    const names = currentQueues.map(queue => queue.name)
    const [moved] = names.splice(from, 1)
    names.splice(to, 0, moved!)
    setQueueOrder(names)
    setQueueSort("manual")
    setCursor(to)
  }

  const selectedCount =
    tab === "queues"
      ? queues.length
      : tab === "exchanges"
        ? currentExchanges.length
        : tab === "bindings"
          ? currentBindings.length
          : shownMessages.length
  const hints = useMemo(
    () =>
      tab === "queues"
        ? [
            "j/k select",
            "[/] reorder view",
            "s sort",
            "a queue",
            "m peek",
            "p publish",
            "b bind",
            "x purge",
            "M move next",
            "d delete",
            "r refresh",
          ]
        : tab === "exchanges"
          ? ["j/k select", "a exchange", "p publish", "d delete", "r refresh"]
          : tab === "bindings"
            ? ["j/k select", "u unbind", "r refresh"]
            : ["j/k select", "y copy", "o flip view", "i edit & republish", "M move next", "Esc queues"],
    [tab]
  )

  useEffect(() => {
    setStatus({
      engine: "rabbitmq",
      database: active.database.name,
      table: tab === "messages" ? `messages · ${messageQueue}` : tab,
      rows: selectedCount,
      total: selectedCount,
      hints: focused ? hints : ["2 focus RabbitMQ", "j/k sidebar", "Enter connect", "S settings"],
      mode: textInput.active ? "insert" : "normal",
    })
  }, [setStatus, active.database.name, tab, messageQueue, selectedCount, hints, focused, textInput.active])

  useKeyboard(event => {
    if (!focused || textInput.route(event) || commandLine.open || router.helpOpen || dialog.dialog) return
    const key = normalModeKey(event)
    /* The shared help lists `q` as quit, and the sidebar already honours it;
       the workspace must too, or the key dies silently on this screen. */
    if (key === "q" || key === "Q") {
      router.exit(0)
      return
    }
    if (key === "tab") selectTab(TABS[(TABS.findIndex(item => item.id === tab) + 1) % TABS.length]!.id)
    else if (key === "r") {
      void refresh()
      if (tab === "messages") void reloadMessages()
    } else if (key === "j" || key === "down") {
      if (tab === "messages") setMessageCursor(current => clampCursor(current + 1, shownMessages.length))
      else setCursor(current => clampCursor(current + 1, selectedCount))
    } else if (key === "k" || key === "up") {
      if (tab === "messages") setMessageCursor(current => clampCursor(current - 1, shownMessages.length))
      else setCursor(current => clampCursor(current - 1, selectedCount))
    } else if (key === "g") {
      if (tab === "messages") setMessageCursor(0)
      else setCursor(0)
    } else if (key === "G") {
      if (tab === "messages") setMessageCursor(Math.max(0, shownMessages.length - 1))
      else setCursor(Math.max(0, selectedCount - 1))
    } else if (key === "[" && tab === "queues") moveQueuePosition(-1)
    else if (key === "]" && tab === "queues") moveQueuePosition(1)
    else if (key === "s" && tab === "queues") {
      setQueueSort(current =>
        current === "manual" ? "depth" : current === "depth" ? "consumers" : current === "consumers" ? "name" : "manual"
      )
      setCursor(0)
    } else if ((key === "m" || key === "enter" || key === "return") && tab === "queues" && selectedQueue)
      peek(selectedQueue)
    else if (key === "a" && tab === "queues") createQueue()
    else if (key === "a" && tab === "exchanges") createExchange()
    else if (key === "p" && tab === "queues" && selectedQueue) publish(selectedQueue)
    else if (key === "p" && tab === "exchanges" && selectedExchange) publish(undefined, selectedExchange)
    else if (key === "b" && tab === "queues" && selectedQueue) bindQueue(selectedQueue)
    else if (key === "x" && tab === "queues" && selectedQueue) void purgeQueue(selectedQueue)
    else if (key === "M" && tab === "queues" && selectedQueue) moveNextMessage(selectedQueue.name)
    else if (key === "M" && tab === "messages" && messageQueue) moveNextMessage(messageQueue)
    else if (key === "d" && tab === "queues" && selectedQueue) void confirmDelete("queue", selectedQueue.name)
    else if (key === "d" && tab === "exchanges" && selectedExchange)
      void confirmDelete("exchange", selectedExchange.name)
    else if (key === "u" && tab === "bindings" && selectedBinding) {
      if (selectedBinding.source === "") {
        toasts.push("info", "default-exchange routes are implicit and cannot be removed")
      } else {
        run(rabbitmqDriver.unbindQueue(handle!, selectedBinding), undefined, "binding removed")
      }
    } else if (key === "o" && tab === "messages") setReverseMessages(current => !current)
    else if (key === "y" && tab === "messages" && selectedMessage) {
      Effect.runPromise(writeSystemClipboard(selectedMessage.payload, renderer)).then(result => {
        toasts.push(result.ok ? "success" : "warning", result.ok ? "message payload copied" : "clipboard unavailable")
      })
    } else if (key === "i" && tab === "messages" && selectedMessage) {
      if (selectedMessage.payload_encoding === "base64") {
        toasts.push("warning", "binary payloads can be viewed as base64, but editing them as text is disabled")
      } else {
        publish(undefined, undefined, selectedMessage)
      }
    } else if (key === "escape" || key === "Escape" || key === "\u001b") {
      if (tab === "messages") setTab("queues")
    } else if (key === "S") {
      router.setScreen("settings")
    }
  })

  const selectedIndex = clampCursor(tab === "messages" ? messageCursor : cursor, selectedCount)
  const safeConnection = {
    id: active.connection.id,
    databaseId: active.connection.databaseId,
    host: active.connection.host ?? null,
    port: active.connection.port ?? null,
    user: active.connection.user ?? null,
    defaultDatabase: active.connection.defaultDatabase ?? null,
    tls: active.connection.tls === true,
    readOnly: active.connection.readOnly === true,
    queryTimeoutMs: active.connection.queryTimeoutMs ?? null,
    hasPassword: Boolean(active.connection.password),
  }
  const rabbitmqActions: ReadonlyArray<AppActionSpec> = [
    {
      name: "rabbitmq.tab.select",
      summary: "Select a workspace tab (queues, exchanges, bindings, messages)",
      args: {
        tab: {
          type: "string",
          required: true,
          enum: ["queues", "exchanges", "bindings", "messages"],
          description: "Tab to display",
        },
      },
      run: args => {
        const next = readStringArg(args, "tab")
        if (next === undefined || !isWorkspaceTab(next)) {
          throw actionError("select tab", "tab must be queues, exchanges, bindings, or messages")
        }
        selectTab(next)
        return { tab: next }
      },
    },
    {
      name: "rabbitmq.tab.next",
      summary: "Advance to the next workspace tab (Tab key behavior)",
      run: () => {
        const index = TABS.findIndex(item => item.id === tab)
        const next = TABS[(index + 1) % TABS.length]!.id
        selectTab(next)
        return { tab: next }
      },
    },
    {
      name: "rabbitmq.tab.back",
      summary: "Handle Esc: leave the messages tab and return to queues",
      run: () => {
        if (tab === "messages") {
          selectTab("queues")
          return { tab: "queues" }
        }
        return { tab }
      },
    },
    {
      name: "rabbitmq.refresh",
      summary: "Refresh queues, exchanges, bindings, consumers, and open messages",
      run: async () => {
        requireHandle("refresh")
        await refresh()
        if (tab === "messages") await reloadMessages()
        return { refreshed: true, tab }
      },
    },
    {
      name: "rabbitmq.cursor.move",
      summary: "Move the selection cursor up or down (j/k) in the current tab",
      args: {
        delta: {
          type: "number",
          required: true,
          description: "Number of rows to move; negative moves up",
        },
      },
      run: args => {
        const delta = readNumberArg(args, "delta")
        if (delta === undefined) throw actionError("move cursor", "delta is required")
        const step = Math.trunc(delta)
        if (tab === "messages") {
          const next = clampCursor(messageCursor + step, shownMessages.length)
          setMessageCursor(next)
          return { tab, cursor, messageCursor: next, count: shownMessages.length }
        }
        const next = clampCursor(cursor + step, selectedCount)
        setCursor(next)
        return { tab, cursor: next, messageCursor, count: selectedCount }
      },
    },
    {
      name: "rabbitmq.cursor.jump",
      summary: "Jump the selection cursor to the first or last row (g/G)",
      args: {
        to: {
          type: "string",
          required: true,
          enum: ["first", "last"],
          description: "Jump target: first (g) or last (G)",
        },
      },
      run: args => {
        const to = readStringArg(args, "to")
        if (to !== "first" && to !== "last") {
          throw actionError("jump cursor", 'to must be "first" or "last"')
        }
        if (tab === "messages") {
          const next = to === "first" ? 0 : Math.max(0, shownMessages.length - 1)
          setMessageCursor(next)
          return { tab, cursor, messageCursor: next, count: shownMessages.length }
        }
        const next = to === "first" ? 0 : Math.max(0, selectedCount - 1)
        setCursor(next)
        return { tab, cursor: next, messageCursor, count: selectedCount }
      },
    },
    {
      name: "rabbitmq.cursor.set",
      summary: "Set the selection cursor to a zero-based index in the current tab",
      args: {
        index: {
          type: "number",
          required: true,
          description: "Zero-based row index; clamped to the visible range",
        },
      },
      run: args => {
        const index = readNumberArg(args, "index")
        if (index === undefined) throw actionError("set cursor", "index is required")
        const target = Math.max(0, Math.trunc(index))
        if (tab === "messages") {
          const next = clampCursor(target, shownMessages.length)
          setMessageCursor(next)
          return { tab, cursor, messageCursor: next, count: shownMessages.length }
        }
        const next = clampCursor(target, selectedCount)
        setCursor(next)
        return { tab, cursor: next, messageCursor, count: selectedCount }
      },
    },
    {
      name: "rabbitmq.queue.reorder",
      summary: "Move the selected queue up or down in manual order ([ / ])",
      args: {
        delta: {
          type: "number",
          required: true,
          description: "-1 moves the selected queue up, 1 moves it down",
        },
      },
      run: args => {
        const delta = readNumberArg(args, "delta")
        if (delta === undefined) throw actionError("reorder queue", "delta is required")
        if (tab !== "queues") throw actionError("reorder queue", "select the queues tab first")
        const from = clampCursor(cursor, currentQueues.length)
        const selected = currentQueues[from]
        if (!selected) throw actionError("reorder queue", "no queues available")
        if (delta === 0) {
          return { moved: false, queue: selected.name, from, to: from, queueSort, queueOrder }
        }
        const step = delta < 0 ? -1 : 1
        const to = Math.max(0, Math.min(currentQueues.length - 1, from + step))
        if (to === from) {
          return { moved: false, queue: selected.name, from, to, queueSort, queueOrder }
        }
        const names = currentQueues.map(queue => queue.name)
        const [moved] = names.splice(from, 1)
        names.splice(to, 0, moved!)
        setQueueOrder(names)
        setQueueSort("manual")
        setCursor(to)
        return { moved: true, queue: moved!, from, to, queueSort: "manual", queueOrder: names }
      },
    },
    {
      name: "rabbitmq.queue.sort.cycle",
      summary: "Cycle queue sorting (s): manual → depth → consumers → name",
      run: () => {
        const next: QueueSort =
          queueSort === "manual"
            ? "depth"
            : queueSort === "depth"
              ? "consumers"
              : queueSort === "consumers"
                ? "name"
                : "manual"
        setQueueSort(next)
        setCursor(0)
        return { queueSort: next }
      },
    },
    {
      name: "rabbitmq.queue.sort.set",
      summary: "Set the queue sort order directly",
      args: {
        sort: {
          type: "string",
          required: true,
          enum: ["manual", "name", "depth", "consumers"],
          description: "Queue ordering mode",
        },
      },
      run: args => {
        const sort = readStringArg(args, "sort")
        if (sort === undefined || !isQueueSort(sort)) {
          throw actionError("sort queues", "sort must be manual, name, depth, or consumers")
        }
        setQueueSort(sort)
        setCursor(0)
        return { queueSort: sort }
      },
    },
    {
      name: "rabbitmq.queue.peek",
      summary: "Peek at messages in a queue and open the messages tab (m/Enter)",
      args: {
        queue: {
          type: "string",
          description: "Queue name; defaults to the selected queue in the queues tab",
        },
      },
      run: async args => {
        const requested = (readStringArg(args, "queue") ?? readStringArg(args, "name") ?? "").trim()
        const name = requested || (tab === "queues" ? (selectedQueue?.name ?? "") : "")
        if (!name) {
          throw actionError("peek queue", "no queue selected; pass queue or select one in the queues tab")
        }
        const result = await peekQueueNow(name)
        return { queue: name, tab: "messages", count: result.length, messages: result }
      },
    },
    {
      name: "rabbitmq.messages.reverse",
      summary: "Toggle or set the message list view order (o)",
      args: {
        reverse: {
          type: "boolean",
          description: "Explicit reversed state; omit to toggle",
        },
      },
      run: args => {
        const explicit = readBooleanArg(args, "reverse")
        const next = explicit === undefined ? !reverseMessages : explicit
        setReverseMessages(next)
        return { reverseMessages: next }
      },
    },
    {
      name: "rabbitmq.messages.copy",
      summary: "Copy the selected message payload to the system clipboard (y)",
      run: async () => {
        if (!selectedMessage) {
          throw actionError("copy message", "no message selected; peek a queue first")
        }
        const result = await Effect.runPromise(writeSystemClipboard(selectedMessage.payload, renderer))
        if (!result.ok) {
          toasts.push("warning", "clipboard unavailable")
          throw new Error("clipboard unavailable")
        }
        toasts.push("success", "message payload copied")
        return {
          copied: true,
          queue: messageQueue || null,
          bytes: selectedMessage.payload.length,
          clipboard: result,
        }
      },
    },
    {
      name: "rabbitmq.settings.open",
      summary: "Open the settings screen (S)",
      run: () => {
        router.setScreen("settings")
        return { screen: "settings" }
      },
    },
    {
      name: "rabbitmq.queue.declare",
      summary: "Declare a queue directly on the broker",
      mutating: true,
      args: {
        name: { type: "string", required: true, description: "Queue name" },
        durable: { type: "boolean", description: "Whether the queue is durable; defaults to true" },
        arguments: { type: "json", description: "Queue arguments as a JSON object" },
      },
      run: async args => {
        const name = (readStringArg(args, "name") ?? "").trim()
        if (!name) throw actionError("declare queue", "queue name is required")
        const durable = readBooleanArg(args, "durable") ?? true
        const queueArguments = readJsonObjectArg(args, "arguments") ?? {}
        await runBrokerAction(
          "declare queue",
          conn => rabbitmqDriver.declareQueue(conn, name, { durable, arguments: queueArguments }),
          `declared queue ${name}`
        )
        return { declared: "queue", name, durable, arguments: queueArguments }
      },
    },
    {
      name: "rabbitmq.queue.delete",
      summary: "Delete a queue and its messages (requires confirmation)",
      mutating: true,
      requiresConfirmation: true,
      args: {
        name: {
          type: "string",
          description: "Queue name; defaults to the selected queue in the queues tab",
        },
      },
      run: async args => {
        const name = (
          readStringArg(args, "name") ??
          readStringArg(args, "queue") ??
          (tab === "queues" ? selectedQueue?.name : undefined) ??
          ""
        ).trim()
        if (!name) {
          throw actionError("delete queue", "queue name is required; pass name or select a queue")
        }
        await runBrokerAction("delete queue", conn => rabbitmqDriver.deleteQueue(conn, name), `deleted queue ${name}`)
        return { deleted: "queue", name }
      },
    },
    {
      name: "rabbitmq.queue.purge",
      summary: "Purge ready messages from a queue (requires confirmation)",
      mutating: true,
      requiresConfirmation: true,
      args: {
        name: {
          type: "string",
          description: "Queue name; defaults to the selected queue in the queues tab",
        },
      },
      run: async args => {
        const name = (
          readStringArg(args, "name") ??
          readStringArg(args, "queue") ??
          (tab === "queues" ? selectedQueue?.name : undefined) ??
          ""
        ).trim()
        if (!name) {
          throw actionError("purge queue", "queue name is required; pass name or select a queue")
        }
        await runBrokerAction("purge queue", conn => rabbitmqDriver.purgeQueue(conn, name), `purged ${name}`)
        return { purged: "queue", name }
      },
    },
    {
      name: "rabbitmq.exchange.declare",
      summary: "Declare an exchange directly on the broker",
      mutating: true,
      args: {
        name: { type: "string", required: true, description: "Exchange name" },
        type: {
          type: "string",
          required: true,
          enum: ["direct", "fanout", "topic", "headers"],
          description: "Exchange type",
        },
        durable: { type: "boolean", description: "Whether the exchange is durable; defaults to true" },
        autoDelete: { type: "boolean", description: "Auto-delete when unused; defaults to false" },
      },
      run: async args => {
        const name = (readStringArg(args, "name") ?? "").trim()
        if (!name) throw actionError("declare exchange", "exchange name is required")
        const typeRaw = readStringArg(args, "type") ?? ""
        if (!isExchangeType(typeRaw)) {
          throw actionError("declare exchange", "type must be direct, fanout, topic, or headers")
        }
        const durable = readBooleanArg(args, "durable") ?? true
        const autoDelete = readBooleanArg(args, "autoDelete") ?? false
        await runBrokerAction(
          "declare exchange",
          conn => rabbitmqDriver.declareExchange(conn, name, typeRaw, { durable, autoDelete }),
          `declared exchange ${name}`
        )
        return { declared: "exchange", name, type: typeRaw, durable, autoDelete }
      },
    },
    {
      name: "rabbitmq.exchange.delete",
      summary: "Delete an exchange and its bindings (requires confirmation)",
      mutating: true,
      requiresConfirmation: true,
      args: {
        name: {
          type: "string",
          description: "Exchange name; defaults to the selected exchange in the exchanges tab",
        },
      },
      run: async args => {
        const name = (
          readStringArg(args, "name") ??
          readStringArg(args, "exchange") ??
          (tab === "exchanges" ? selectedExchange?.name : undefined) ??
          ""
        ).trim()
        if (!name) {
          throw actionError("delete exchange", "exchange name is required; pass name or select an exchange")
        }
        await runBrokerAction(
          "delete exchange",
          conn => rabbitmqDriver.deleteExchange(conn, name),
          `deleted exchange ${name}`
        )
        return { deleted: "exchange", name }
      },
    },
    {
      name: "rabbitmq.binding.bind",
      summary: "Bind a queue to an exchange",
      mutating: true,
      args: {
        exchange: { type: "string", required: true, description: "Source exchange name" },
        queue: {
          type: "string",
          description: "Destination queue name; defaults to the selected queue in the queues tab",
        },
        routingKey: { type: "string", description: "Routing key; defaults to an empty string" },
        arguments: { type: "json", description: "Binding arguments as a JSON object" },
      },
      run: async args => {
        const exchange = (readStringArg(args, "exchange") ?? "").trim()
        if (!exchange) throw actionError("bind queue", "exchange name is required")
        const queue = (
          readStringArg(args, "queue") ??
          readStringArg(args, "name") ??
          (tab === "queues" ? selectedQueue?.name : undefined) ??
          ""
        ).trim()
        if (!queue) throw actionError("bind queue", "queue name is required; pass queue or select a queue")
        const routingKey = readStringArg(args, "routingKey") ?? ""
        const bindingArguments = readJsonObjectArg(args, "arguments") ?? {}
        await runBrokerAction(
          "bind queue",
          conn => rabbitmqDriver.bindQueue(conn, exchange, queue, routingKey, bindingArguments),
          `bound ${queue} to ${exchange}`
        )
        return { bound: true, exchange, queue, routingKey, arguments: bindingArguments }
      },
    },
    {
      name: "rabbitmq.binding.unbind",
      summary: "Remove a queue binding (requires confirmation)",
      mutating: true,
      requiresConfirmation: true,
      args: {
        source: {
          type: "string",
          description: "Source exchange; defaults to the selected binding in the bindings tab",
        },
        destination: {
          type: "string",
          description: "Destination queue; defaults to the selected binding",
        },
        type: {
          type: "string",
          enum: ["queue", "exchange"],
          description: "Destination type (destinationType is accepted as an alias); defaults to selected binding",
        },
        routingKey: { type: "string", description: "Routing key; defaults to the selected binding" },
        propertiesKey: {
          type: "string",
          description: "Binding properties key; defaults to the selected or matching binding",
        },
        arguments: { type: "json", description: "Binding arguments as a JSON object" },
      },
      run: async args => {
        const source = readStringArg(args, "source") ?? selectedBinding?.source
        const destination = readStringArg(args, "destination") ?? selectedBinding?.destination
        if (source === undefined || destination === undefined) {
          throw actionError(
            "unbind binding",
            "binding source and destination are required; pass them or select a binding in the bindings tab"
          )
        }
        if (source === "") {
          throw actionError("unbind binding", "default-exchange routes are implicit and cannot be removed")
        }
        const typeRaw =
          readStringArg(args, "type") ??
          readStringArg(args, "destinationType") ??
          selectedBinding?.destination_type ??
          "queue"
        if (typeRaw !== "queue" && typeRaw !== "exchange") {
          throw actionError("unbind binding", 'type must be "queue" or "exchange"')
        }
        const routingKey = readStringArg(args, "routingKey") ?? selectedBinding?.routing_key ?? ""
        const match = bindings.find(
          binding =>
            binding.source === source &&
            binding.destination === destination &&
            binding.destination_type === typeRaw &&
            binding.routing_key === routingKey
        )
        let propertiesKey = readStringArg(args, "propertiesKey") ?? selectedBinding?.properties_key
        let bindingArguments = readJsonObjectArg(args, "arguments")
        if ((propertiesKey === undefined || propertiesKey === "") && match) {
          propertiesKey = match.properties_key
          if (bindingArguments === undefined && match.arguments !== undefined) {
            bindingArguments = match.arguments as Record<string, unknown>
          }
        }
        if (propertiesKey === undefined || propertiesKey === "") {
          throw actionError("unbind binding", "propertiesKey is required when no matching binding is selected")
        }
        if (
          bindingArguments === undefined &&
          selectedBinding !== null &&
          propertiesKey === selectedBinding.properties_key &&
          selectedBinding.arguments !== undefined
        ) {
          bindingArguments = selectedBinding.arguments as Record<string, unknown>
        }
        const binding: RabbitBinding = {
          source,
          destination,
          destination_type: typeRaw,
          routing_key: routingKey,
          properties_key: propertiesKey,
          ...(bindingArguments === undefined ? {} : { arguments: bindingArguments }),
        }
        await runBrokerAction("unbind binding", conn => rabbitmqDriver.unbindQueue(conn, binding), "binding removed")
        return { unbound: true, binding }
      },
    },
    {
      name: "rabbitmq.message.publish",
      summary: "Publish a message to an exchange or queue",
      mutating: true,
      args: {
        exchange: {
          type: "string",
          description: "Exchange name; empty or omitted uses the default exchange",
        },
        queue: {
          type: "string",
          description: "Target queue name; used as the routing key when routingKey is omitted",
        },
        routingKey: {
          type: "string",
          description: "Routing key; defaults to queue when provided, otherwise empty",
        },
        payload: { type: "string", required: true, description: "Message payload text" },
        properties: { type: "json", description: "Message properties as a JSON object" },
      },
      run: async args => {
        const payload = args.payload
        if (typeof payload !== "string") throw actionError("publish message", "payload must be a string")
        const exchange = (readStringArg(args, "exchange") ?? "").trim()
        const queue = (readStringArg(args, "queue") ?? "").trim()
        const routingKey = readStringArg(args, "routingKey") ?? queue
        const properties = readJsonObjectArg(args, "properties") ?? {}
        const routed = await runBrokerAction(
          "publish message",
          conn => rabbitmqDriver.publish(conn, exchange, routingKey, payload, properties),
          value =>
            value
              ? { kind: "success", text: "published · routed to a queue" }
              : { kind: "warning", text: "published · unrouted" }
        )
        return {
          published: true,
          routed,
          exchange,
          routingKey,
          queue: queue || null,
          payloadBytes: payload.length,
          properties,
        }
      },
    },
    {
      name: "rabbitmq.message.move",
      summary: "Move the next ready message between queues (requires confirmation)",
      mutating: true,
      requiresConfirmation: true,
      args: {
        source: {
          type: "string",
          description: "Source queue; defaults to the selected queue or the currently open message queue",
        },
        target: { type: "string", required: true, description: "Destination queue name" },
      },
      run: async args => {
        const source = (
          readStringArg(args, "source") ??
          selectedQueue?.name ??
          (tab === "messages" ? messageQueue : "") ??
          ""
        ).trim()
        const target = (readStringArg(args, "target") ?? "").trim()
        if (!source) {
          throw actionError("move message", "source queue is required; pass source or select a queue")
        }
        if (!target) throw actionError("move message", "target queue is required")
        if (source === target) throw actionError("move message", "target must differ from the source queue")
        const result = await runBrokerAction(
          "move message",
          conn => rabbitmqDriver.moveMessage(conn, source, target),
          value =>
            value.moved
              ? { kind: "success", text: `moved one message to ${target}` }
              : { kind: "info", text: `${source} has no ready messages to move` }
        )
        return {
          source,
          target,
          moved: result.moved,
          ...(result.message === undefined ? {} : { message: result.message }),
        }
      },
    },
    {
      name: "rabbitmq.editor.declareQueue",
      summary: "Open the external editor form to declare a queue (human a-key flow)",
      run: () => {
        requireHandle("declare queue editor")
        createQueue()
        return { opened: true, form: "declareQueue" }
      },
    },
    {
      name: "rabbitmq.editor.declareExchange",
      summary: "Open the external editor form to declare an exchange (human a-key flow)",
      run: () => {
        requireHandle("declare exchange editor")
        createExchange()
        return { opened: true, form: "declareExchange" }
      },
    },
    {
      name: "rabbitmq.editor.publish",
      summary: "Open the external publish editor for the selected queue or exchange (human p-key flow)",
      run: () => {
        requireHandle("publish editor")
        const queue = tab === "queues" ? (selectedQueue ?? undefined) : undefined
        const exchange = tab === "exchanges" ? (selectedExchange ?? undefined) : undefined
        if (!queue && !exchange) {
          throw actionError("publish editor", "select a queue or exchange first")
        }
        publish(queue, exchange)
        return {
          opened: true,
          form: "publish",
          target: queue ? { kind: "queue", name: queue.name } : { kind: "exchange", name: exchange!.name },
        }
      },
    },
    {
      name: "rabbitmq.editor.bindQueue",
      summary: "Open the external bind editor for the selected queue (human b-key flow)",
      run: () => {
        requireHandle("bind editor")
        if (!selectedQueue) throw actionError("bind editor", "select a queue in the queues tab first")
        bindQueue(selectedQueue)
        return { opened: true, form: "bindQueue", queue: selectedQueue.name }
      },
    },
    {
      name: "rabbitmq.editor.moveMessage",
      summary: "Open the external move-next-message editor (human M-key flow)",
      run: () => {
        requireHandle("move editor")
        const source = selectedQueue?.name ?? (tab === "messages" ? messageQueue : "")
        if (!source) {
          throw actionError("move editor", "select a queue or open a queued message view first")
        }
        moveNextMessage(source)
        return { opened: true, form: "moveMessage", source }
      },
    },
    {
      name: "rabbitmq.editor.republish",
      summary: "Open the edit-and-republish form for the selected message (human i-key flow)",
      run: () => {
        requireHandle("republish editor")
        if (!selectedMessage) throw actionError("republish editor", "no message selected; peek a queue first")
        if (selectedMessage.payload_encoding === "base64") {
          const message = "binary payloads can be viewed as base64, but editing them as text is disabled"
          toasts.push("warning", message)
          throw new Error(message)
        }
        publish(undefined, undefined, selectedMessage)
        return { opened: true, form: "republish", queue: messageQueue || null }
      },
    },
  ]

  useAppController("rabbitmq", {
    snapshot: {
      connectionId: active.id,
      vhost: active.connection.defaultDatabase || "/",
      connection: safeConnection,
      active: {
        id: active.id,
        database: {
          id: active.database.id,
          projectId: active.database.projectId,
          name: active.database.name,
          engine: active.database.engine,
        },
        connection: safeConnection,
      },
      connected: handle !== null,
      handle: handle !== null,
      handleId: handle?.id ?? null,
      loading,
      error,
      focused,
      tab,
      tabs: TABS.map(item => ({ id: item.id, label: item.label })),
      queueSort,
      queueOrder,
      cursor,
      messageCursor,
      messageQueue,
      reverseMessages,
      selectedCount,
      selectedIndex,
      selected: {
        queue: selectedQueue,
        exchange: selectedExchange,
        binding: selectedBinding,
        message: selectedMessage ?? null,
      },
      selectedQueue,
      selectedExchange,
      selectedBinding,
      selectedMessage: selectedMessage ?? null,
      queues,
      exchanges,
      currentExchanges,
      bindings,
      consumers,
      messages,
      shownMessages,
      readyCount,
      unackedCount,
      counts: {
        queues: queues.length,
        exchanges: currentExchanges.length,
        bindings: bindings.length,
        consumers: consumers.length,
        messages: messages.length,
      },
    },
    actions: rabbitmqActions,
  })

  return (
    <box flexGrow={1} flexDirection="column" overflow="hidden" backgroundColor={c.bg}>
      <box height={1} flexDirection="row" alignItems="center" paddingX={1}>
        <text fg={c.warning}>RABBITMQ</text>
        <text fg={c.accent}> / </text>
        <text fg={c.textBright}>WORKSPACE</text>
        {headerContext ? (
          <>
            <text fg={c.border}> │ </text>
            <text fg={c.textBright} width={headerContextWidth} truncate>
              {headerContext}
            </text>
          </>
        ) : null}
        <box flexGrow={1} />
        <text fg={c.textMuted}>{`  │  vhost ${active.connection.defaultDatabase || "/"}  │  `}</text>
        <text fg={handle ? c.success : c.warning}>{handle ? "● LIVE" : "○ CONNECTING"}</text>
      </box>
      <box height={1} />

      {!handle ? (
        <box flexGrow={1} alignItems="center" justifyContent="center">
          {error ? (
            <text fg={c.error}>{error}</text>
          ) : (
            <LoadingIndicator label="opening RabbitMQ management channel…" />
          )}
        </box>
      ) : (
        <>
          <box height={3} flexDirection="row" alignItems="center" paddingX={1}>
            <box
              height={3}
              flexDirection="row"
              alignItems="center"
              paddingX={1}
              border
              borderStyle="rounded"
              borderColor={c.border}
            >
              {TABS.map((item, index) => (
                <box key={item.id} flexDirection="row" alignItems="center">
                  <box width={10} alignItems="center" justifyContent="center">
                    <text fg={tab === item.id ? c.accent : c.textMuted}>{item.label}</text>
                  </box>
                  {index < TABS.length - 1 ? (
                    <box width={3} alignItems="center" justifyContent="center">
                      <text fg={c.border}>│</text>
                    </box>
                  ) : null}
                </box>
              ))}
            </box>
            <box flexGrow={1} />
            {tab === "messages" ? (
              messageQueue ? (
                <>
                  <text fg={c.textMuted}>{`${messages.length} msgs · `}</text>
                  <text fg={c.warning}>PEEK</text>
                  <text fg={c.textMuted}> requeues; order may shift</text>
                </>
              ) : (
                <text fg={c.textMuted}>NO QUEUE SELECTED · choose a queue to peek</text>
              )
            ) : (
              <text fg={c.textMuted}>
                {tab === "queues"
                  ? `${queues.length} queues · ${readyCount.toLocaleString()} ready · ${unackedCount.toLocaleString()} in flight · ${queueSort} order`
                  : tab === "exchanges"
                    ? `${currentExchanges.length} exchanges · ${bindings.length} queue routes`
                    : `${bindings.length} queue routes`}
              </text>
            )}
          </box>

          <box flexGrow={1} flexDirection="row" overflow="hidden">
            <box width={showInspector ? listWidth : undefined} flexGrow={showInspector ? 0 : 1} flexDirection="column">
              <scrollbox ref={scrollRef} flexGrow={1} scrollY verticalScrollbarOptions={{ visible: false }}>
                <box flexDirection="column" paddingX={1} paddingY={1}>
                  {loading ? <LoadingIndicator label="synchronizing broker state…" /> : null}
                  {error ? <text fg={c.error}>{error}</text> : null}

                  {tab === "queues"
                    ? currentQueues.map((queue, index) => {
                        const selected = index === clampCursor(cursor, currentQueues.length)
                        const ready = queue.messages_ready ?? 0
                        const ratio = volumeBar(
                          ready,
                          maxDepth,
                          Math.min(12, Math.max(6, Math.floor(listWidth * 0.16)))
                        )
                        const kind = queue.type ?? String(queue.arguments?.["x-queue-type"] ?? "classic")
                        return (
                          <box
                            key={queue.name}
                            flexDirection="column"
                            backgroundColor={selected && focused ? c.bgHighlight : undefined}
                          >
                            <box
                              height={1}
                              flexDirection="row"
                              backgroundColor={selected && focused ? c.bgHighlight : undefined}
                            >
                              <text fg={selected ? c.warning : c.textMuted} width={2}>
                                {selected ? "▶" : " "}
                              </text>
                              <text fg={selected ? c.textBright : c.text} width={Math.max(12, listWidth - 32)} truncate>
                                {queue.name}
                              </text>
                              <text
                                fg={kind === "quorum" ? c.info : kind === "stream" ? c.success : c.text}
                                width={8}
                                truncate
                              >
                                {kind === "classic" ? "CLASSIC" : kind.toUpperCase()}
                              </text>
                              <text fg={c.warning} width={12}>
                                {`${ready.toLocaleString()} ready`}
                              </text>
                            </box>
                            {selected ? (
                              <box
                                height={1}
                                flexDirection="row"
                                paddingLeft={3}
                                backgroundColor={focused ? c.bgHighlight : undefined}
                              >
                                <text
                                  fg={c.textBright}
                                  width={Math.max(12, listWidth - 11)}
                                  truncate
                                >{`${ratio}  ${(queue.messages ?? 0).toLocaleString()} total · ${(queue.consumers ?? 0).toLocaleString()} consumers · ${queue.durable ? "durable" : "transient"}${queue.auto_delete ? " · auto-delete" : ""}`}</text>
                                <text fg={c.textMuted} width={6}>
                                  {queue.state ?? "up"}
                                </text>
                              </box>
                            ) : null}
                          </box>
                        )
                      })
                    : null}

                  {tab === "exchanges"
                    ? currentExchanges.map((exchange, index) => {
                        const selected = index === clampCursor(cursor, currentExchanges.length)
                        const outRate = exchange.message_stats?.publish_out_details?.rate ?? 0
                        return (
                          <box
                            key={exchange.name}
                            height={2}
                            flexDirection="column"
                            backgroundColor={selected && focused ? c.bgHighlight : undefined}
                          >
                            <box height={1} flexDirection="row">
                              <text fg={selected ? c.warning : c.textMuted} width={2}>
                                {selected ? "▶" : " "}
                              </text>
                              <text fg={selected ? c.textBright : c.text} width={Math.max(12, listWidth - 36)} truncate>
                                {exchange.name}
                              </text>
                              <text fg={c.info} width={10}>
                                {exchange.type.toUpperCase()}
                              </text>
                              <text
                                fg={outRate > 0 ? c.success : c.textMuted}
                                width={19}
                                truncate
                              >{`${outRate.toFixed(2)} msg/s  ${exchange.durable ? "◆" : "◇"}`}</text>
                            </box>
                            <box
                              height={1}
                              paddingLeft={3}
                              backgroundColor={selected && focused ? c.bgHighlight : undefined}
                            >
                              <text
                                fg={c.text}
                              >{`${bindings.filter(binding => binding.source === exchange.name).length} outgoing routes · ${exchange.auto_delete ? "auto-delete" : "persistent"}`}</text>
                            </box>
                          </box>
                        )
                      })
                    : null}

                  {tab === "bindings"
                    ? currentBindings.map((binding, index) => {
                        const selected = index === clampCursor(cursor, currentBindings.length)
                        const source = binding.source || "(default exchange)"
                        return (
                          <box
                            key={`${binding.source}:${binding.destination}:${binding.properties_key}`}
                            height={2}
                            flexDirection="column"
                            backgroundColor={selected && focused ? c.bgHighlight : undefined}
                          >
                            <box height={1} flexDirection="row">
                              <text fg={selected ? c.warning : c.textMuted} width={2}>
                                {selected ? "▶" : " "}
                              </text>
                              <text fg={c.accent} width={Math.max(8, Math.floor((listWidth - 4) * 0.44))} truncate>
                                {source}
                              </text>
                              <text fg={c.textMuted} width={3}>
                                →
                              </text>
                              <text
                                fg={c.success}
                                width={Math.max(8, listWidth - Math.floor((listWidth - 4) * 0.44) - 10)}
                                truncate
                              >
                                {binding.destination}
                              </text>
                            </box>
                            <box height={1} paddingLeft={2}>
                              <text
                                fg={selected ? c.textBright : c.text}
                                width={Math.max(8, listWidth - 4)}
                                truncate
                              >{`key  ${binding.routing_key || "*"}`}</text>
                            </box>
                          </box>
                        )
                      })
                    : null}

                  {tab === "messages"
                    ? shownMessages.map((message, index) => {
                        const selected = index === clampCursor(messageCursor, shownMessages.length)
                        const preview = payloadPreview(message.payload)
                        const display =
                          preview.length > listWidth - 8 ? `${preview.slice(0, Math.max(0, listWidth - 9))}…` : preview
                        return (
                          <box
                            key={`${message.exchange}:${message.routing_key}:${index}`}
                            height={2}
                            flexDirection="column"
                            backgroundColor={selected && focused ? c.bgHighlight : undefined}
                          >
                            <box
                              height={1}
                              flexDirection="row"
                              backgroundColor={selected && focused ? c.bgHighlight : undefined}
                            >
                              <text fg={selected ? c.warning : c.textMuted} width={2}>
                                {selected ? "▶" : " "}
                              </text>
                              <text fg={message.redelivered ? c.warning : c.success} width={8}>
                                {message.redelivered ? "REPLAY" : "READY"}
                              </text>
                              <text
                                fg={c.info}
                                width={Math.max(12, listWidth - 16)}
                                truncate
                              >{`${message.exchange || "(default)"} → ${message.routing_key || "∅"}`}</text>
                            </box>
                            <box
                              height={1}
                              paddingLeft={3}
                              backgroundColor={selected && focused ? c.bgHighlight : undefined}
                            >
                              <text fg={c.text} truncate>
                                {display}
                              </text>
                            </box>
                          </box>
                        )
                      })
                    : null}

                  {!loading && selectedCount === 0 ? (
                    <box flexGrow={1} alignItems="center" justifyContent="center" paddingY={2}>
                      <text fg={c.textMuted}>
                        {tab === "messages"
                          ? "peek a queue to beam messages into this view"
                          : `no ${tab} in this vhost`}
                      </text>
                    </box>
                  ) : null}
                </box>
              </scrollbox>
            </box>
            {showInspector ? (
              <>
                <box width={1} height="100%">
                  <text fg={c.border}>{"│\n".repeat(100)}</text>
                </box>
                <box flexGrow={1} flexDirection="column" paddingX={2} paddingY={1}>
                  <box height={1} flexDirection="row">
                    <text fg={c.accent}>INSPECTOR</text>
                    <box flexGrow={1} />
                    <text
                      fg={c.text}
                    >{`${selectedCount ? `${clampCursor(tab === "messages" ? messageCursor : cursor, selectedCount) + 1} / ${selectedCount}` : "0 items"}`}</text>
                  </box>
                  <box height={1} />
                  <RabbitInspector
                    tab={tab}
                    queue={selectedQueue}
                    exchange={selectedExchange}
                    binding={selectedBinding}
                    message={selectedMessage}
                    bindings={bindings}
                    consumers={consumers}
                    width={inspectorWidth}
                    height={height}
                  />
                </box>
              </>
            ) : null}
          </box>
        </>
      )}
    </box>
  )
}

function RabbitInspector({
  tab,
  queue,
  exchange,
  binding,
  message,
  bindings,
  consumers,
  width,
  height,
}: {
  readonly tab: WorkspaceTab
  readonly queue: RabbitQueue | null
  readonly exchange: RabbitExchange | null
  readonly binding: RabbitBinding | null
  readonly message?: RabbitMessage
  readonly bindings: ReadonlyArray<RabbitBinding>
  readonly consumers: ReadonlyArray<RabbitConsumer>
  readonly width: number
  readonly height: number
}) {
  const { colors: c } = useTheme()
  if (
    !(tab === "queues" && queue) &&
    !(tab === "exchanges" && exchange) &&
    !(tab === "bindings" && binding) &&
    !(tab === "messages" && message)
  ) {
    return (
      <box flexGrow={1} flexDirection="column" justifyContent="center" paddingX={1}>
        <text fg={c.textBright}>Nothing selected</text>
        <box height={1} />
        <text fg={c.text}>Use j/k to choose an item. Its details will appear here.</text>
      </box>
    )
  }

  if (tab === "queues" && queue) {
    const kind = queue.type ?? String(queue.arguments?.["x-queue-type"] ?? "classic")
    const args = Object.entries(queue.arguments ?? {})
    const queueConsumers = consumers.filter(consumer => consumer.queue.name === queue.name)
    return (
      <box flexDirection="column" paddingX={1}>
        <text fg={c.accent}>QUEUE</text>
        <text fg={c.textBright}>{queue.name}</text>
        <text fg={c.text}>{`${kind} · ${queue.durable ? "durable" : "transient"} · ${queue.state ?? "running"}`}</text>
        <box height={1} />
        <DetailField label="Messages" value={(queue.messages ?? 0).toLocaleString()} tone={c.info} />
        <DetailField label="Ready" value={(queue.messages_ready ?? 0).toLocaleString()} tone={c.warning} />
        <DetailField
          label="Unacknowledged"
          value={(queue.messages_unacknowledged ?? 0).toLocaleString()}
          tone={c.info}
        />
        <DetailField label="Consumers" value={(queue.consumers ?? 0).toLocaleString()} tone={c.success} />
        <DetailField label="Auto-delete" value={queue.auto_delete ? "yes" : "no"} />
        <box height={1} />
        <text fg={c.accent}>CONSUMERS</text>
        {queueConsumers.length ? (
          queueConsumers.slice(0, 8).map(consumer => (
            <text key={consumer.consumer_tag} fg={c.text}>
              {`${consumer.consumer_tag}  ${consumer.ack_required === false ? "auto-ack" : `prefetch ${consumer.prefetch_count ?? 0}`}${
                consumer.active === false ? " · inactive" : ""
              }`}
            </text>
          ))
        ) : (
          <text fg={c.text}>none attached</text>
        )}
        <box height={1} />
        <text fg={c.accent}>ARGUMENTS</text>
        {args.length ? (
          args.map(([key, value]) => (
            <text
              key={key}
              fg={c.text}
            >{`${key}  ${typeof value === "string" ? value : Result.getOrElse(stringifyJson(value), () => String(value))}`}</text>
          ))
        ) : (
          <text fg={c.text}>none</text>
        )}
      </box>
    )
  }

  if (tab === "exchanges" && exchange) {
    const routes = bindings.filter(item => item.source === exchange.name)
    return (
      <box flexDirection="column" paddingX={1}>
        <text fg={c.accent}>EXCHANGE</text>
        <text fg={c.textBright}>{exchange.name}</text>
        <text fg={c.info}>{exchange.type.toUpperCase()}</text>
        <box height={1} />
        <DetailField
          label="Publish rate"
          value={`${(exchange.message_stats?.publish_out_details?.rate ?? 0).toFixed(2)} msg/s`}
          tone={c.success}
        />
        <DetailField label="Outgoing routes" value={routes.length.toLocaleString()} tone={c.info} />
        <DetailField label="Durable" value={exchange.durable ? "yes" : "no"} />
        <DetailField label="Auto-delete" value={exchange.auto_delete ? "yes" : "no"} />
        <DetailField label="Internal" value={exchange.internal ? "yes" : "no"} />
        <box height={1} />
        <text fg={c.accent}>ROUTED TO</text>
        {routes.length ? (
          routes
            .slice(0, 12)
            .map(item => (
              <text
                key={`${item.destination}:${item.properties_key}`}
                fg={c.text}
              >{`${item.destination}  ·  ${item.routing_key || "*"}`}</text>
            ))
        ) : (
          <text fg={c.text}>no queue bindings</text>
        )}
      </box>
    )
  }

  if (tab === "bindings" && binding) {
    const args = Object.entries(binding.arguments ?? {})
    return (
      <box flexDirection="column" paddingX={1}>
        <text fg={c.accent}>BINDING</text>
        <text fg={c.textBright}>{binding.source || "default exchange"}</text>
        <text fg={c.warning}>{`─ ${binding.routing_key || "*"} ─▶`}</text>
        <text fg={c.success}>{binding.destination}</text>
        <box height={1} />
        <DetailField label="Destination" value={binding.destination_type} />
        <DetailField label="Binding id" value={binding.properties_key} />
        <box height={1} />
        <text fg={c.accent}>ARGUMENTS</text>
        {args.length ? (
          args.map(([key, value]) => (
            <text
              key={key}
              fg={c.text}
            >{`${key}  ${typeof value === "string" ? value : Result.getOrElse(stringifyJson(value), () => String(value))}`}</text>
          ))
        ) : (
          <text fg={c.text}>none</text>
        )}
        {binding.source === "" ? <text fg={c.textMuted}>Default exchange routes are implicit.</text> : null}
      </box>
    )
  }

  if (tab === "messages" && message) {
    const payloadLines = wrapText(payloadDocument(message.payload), Math.max(12, width - 4))
    const visibleLines = payloadLines.slice(0, Math.max(4, height - 21))
    return (
      <box flexDirection="column" paddingX={1} overflow="hidden">
        <text fg={c.accent}>MESSAGE PAYLOAD</text>
        <text fg={c.textBright}>{`${message.exchange || "default exchange"} → ${message.routing_key || "∅"}`}</text>
        <box height={1} />
        <DetailField
          label="State"
          value={message.redelivered ? "redelivered" : "ready"}
          tone={message.redelivered ? c.warning : c.success}
        />
        <DetailField label="Size" value={`${message.payload_bytes ?? message.payload.length} bytes`} />
        <DetailField label="Content type" value={String(message.properties?.content_type ?? "not set")} />
        {message.message_count !== undefined ? (
          <DetailField label="Remaining" value={message.message_count.toLocaleString()} />
        ) : null}
        <box height={1} />
        <text fg={c.accent}>BODY</text>
        {visibleLines.map((line, index) => (
          <text key={index} fg={c.text}>
            {line || " "}
          </text>
        ))}
        {payloadLines.length > visibleLines.length ? (
          <text fg={c.textMuted}>{`… ${payloadLines.length - visibleLines.length} more lines`}</text>
        ) : null}
      </box>
    )
  }

  return <text fg={c.text}>{tab.toUpperCase()}</text>
}

function DetailField({
  label,
  value,
  tone,
}: {
  readonly label: string
  readonly value: string
  readonly tone?: import("@opentui/core").RGBA
}) {
  const { colors: c } = useTheme()
  return (
    <box height={1} flexDirection="row">
      <text fg={c.text} width={16}>
        {label}
      </text>
      <text fg={tone ?? c.textBright} truncate>
        {value}
      </text>
    </box>
  )
}
