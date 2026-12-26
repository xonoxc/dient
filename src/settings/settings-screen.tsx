/**
 * Settings screen: the config tree (projects → databases) plus its keyboard
 * forms. An open form owns INSERT mode, so typed text never hits a NORMAL binding.
 */
import { useEffect, useRef, useState, type RefObject } from "react"
import { Effect, Option } from "effect"
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/react"
import { decodePasteBytes } from "@opentui/core"
import type { ScrollBoxRenderable } from "@opentui/core"
import { useTheme } from "@/theme-context"
import { useRouter, useCommandLine, useSessionStatus, useTextInput, useToasts, type RoutedKey } from "@/app-context"
import { useUpdateUi } from "@/update/update-provider"
import { useSettings, type SettingsForm, type SettingsListItem } from "@/settings/use-settings"
import { FIELD_LABEL, CONNECTION_FIELDS, ADD_CHOICES } from "@/settings/use-settings"
import type { Project } from "@/domain"
import { normalModeKey, resolveTypedChar } from "@/ui/text-entry"
import { paneIndexForKey } from "@/ui/pane-keys"
import { windowTail } from "@/ui/text-window"
import { LoadingIndicator } from "@/ui/loading-indicator"
import { readSystemClipboard } from "@/ui/clipboard"
import { ModalSurface } from "@/ui/modal-surface"
import type { ProjectId } from "@/domain"
import { useAppController } from "@/app-control/context"
import { redactAppValue, type AppActionArgs, type AppActionSpec } from "@/app-control/protocol"

const readStringArg = (args: AppActionArgs, key: string): string | undefined => {
  const value = args[key]
  if (value === undefined || value === null) return undefined
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  throw new Error(`${key} must be a string`)
}

const requireStringArg = (args: AppActionArgs, key: string): string => {
  const value = readStringArg(args, key)
  if (value === undefined) throw new Error(`${key} is required`)
  return value
}

const readIntegerArg = (args: AppActionArgs, key: string, fallback?: number): number => {
  const raw = args[key]
  if (raw === undefined || raw === null) {
    if (fallback !== undefined) return fallback
    throw new Error(`${key} is required`)
  }
  const value = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(value) || !Number.isInteger(value)) throw new Error(`${key} must be an integer`)
  return value
}

const requireEnumArg = <T extends string>(args: AppActionArgs, key: string, values: ReadonlyArray<T>): T => {
  const raw = requireStringArg(args, key)
  if (!(values as ReadonlyArray<string>).includes(raw)) {
    throw new Error(`${key} must be one of: ${values.join(", ")}`)
  }
  return raw as T
}

const maskSettingsDraft = (draft: string, activeField: string | null): string => {
  if (activeField === "password") return draft === "" ? "" : "***"
  return redactAppValue(draft) as string
}

export function SettingsScreen() {
  const theme = useTheme()
  const c = theme.colors
  const router = useRouter()
  const commandLine = useCommandLine()
  const session = useSessionStatus()
  const toasts = useToasts()
  const settings = useSettings()
  const { width, height } = useTerminalDimensions()

  const {
    items,
    cursor,
    form,
    draft,
    field,
    move,
    jump,
    toggle,
    add,
    addProject,
    addByUri,
    addByFields,
    addChoiceMove,
    addChoiceSubmit,
    moveDatabase,
    moveChoiceMove,
    moveChoiceSubmit,
    projects,
    remove,
    rename,
    edit,
    clearField,
    toggleTls,
    testConnection,
    submitForm,
    cancelForm,
    tab,
    cycleEngine,
    typeChar,
    backspace,
    testing,
    completions,
    formNow,
    pasteText,
  } = settings

  const textInput = useTextInput()
  const update = useUpdateUi()
  const selectedItem = items[cursor]
  const showDetails = width >= 100
  const listWidth = Math.min(48, Math.floor(width * 0.38))

  /* Panes left to right: 1 = workspaces, 2 = details (wide terminals only). */
  const [pane, setPane] = useState<"list" | "details">("list")
  const detailsRef = useRef<ScrollBoxRenderable | null>(null)
  const activePane = showDetails ? pane : "list"

  const detailsMaxScroll = (): number => {
    const box = detailsRef.current
    return box ? Math.max(0, box.scrollHeight - box.height) : 0
  }
  const scrollDetails = (delta: number) => {
    const box = detailsRef.current
    if (!box) return
    box.scrollTop = Math.max(0, Math.min(detailsMaxScroll(), box.scrollTop + delta))
  }
  const scrollDetailsTo = (position: "first" | "last") => {
    const box = detailsRef.current
    if (!box) return
    box.scrollTop = position === "first" ? 0 : detailsMaxScroll()
  }

  const fieldLabel = field
    ? field === "uri"
      ? "connection string"
      : field === "defaultDatabase" && settings.engine === "redis"
        ? "db index"
        : field === "defaultDatabase" && settings.engine === "rabbitmq"
          ? "vhost"
          : (FIELD_LABEL[field as keyof typeof FIELD_LABEL] ?? "value")
    : ""

  const pasteConnectionString = () => {
    const item = items[cursor]
    const projectId = item?.kind === "project" ? item.refId : (item?.parentId ?? projects[0]?.id)
    if (!projectId) {
      toasts.push("info", "create a project with P before adding a database")
      return
    }
    addByUri(projectId as ProjectId)
    Effect.runFork(
      Effect.gen(function* () {
        const text = yield* readSystemClipboard.pipe(
          Effect.catch(() =>
            Effect.sync(() => {
              const activeForm = formNow()
              if (activeForm?.kind === "connect" && activeForm.mode === "uri") {
                toasts.push("warning", "could not read system clipboard; paste the URI into the field")
              }
              return Option.none()
            })
          )
        )
        const activeForm = formNow()
        if (!activeForm || activeForm.kind !== "connect" || activeForm.mode !== "uri") return
        if (Option.isSome(text)) pasteText(text.value)
        else toasts.push("info", "clipboard is empty or unavailable; paste the URI into the field")
      })
    )
  }

  usePaste(event => {
    if (!form) return
    event.preventDefault()
    pasteText(decodePasteBytes(event.bytes))
  })

  useEffect(() => {
    /* A pending update prepends its own command, even inside settings. */
    const idle: string[] = [
      "a db",
      "p paste URI",
      "Shift+P project",
      "e edit",
      "r rename",
      "m move db",
      "Shift+E explorer",
      "j/k move",
      "Enter expand",
      ...(showDetails ? ["1/2 panes"] : []),
      "? help",
    ]
    if (update.phase === "available" && update.release) idle.unshift(`${update.release.tag} :upgrade`)
    session.setStatus({
      mode: textInput.active ? "insert" : "normal",
      table: "settings",
      hints: form
        ? form.kind === "moveChoice"
          ? ["j/k move", "Enter move", "Esc cancel"]
          : form.kind === "addChoice"
            ? ["j/k move", "Enter open", "Esc cancel"]
            : form.kind === "connect" && form.mode === "uri"
              ? ["paste connection string", "Tab complete", "Ctrl+n credentials", "Enter add", "Esc cancel"]
              : form.kind === "connect"
                ? [
                    `type ${fieldLabel}`,
                    "Tab/Shift+Tab field",
                    "Ctrl+n engine",
                    ...(form.engine === "redis" || form.engine === "rabbitmq" ? ["Ctrl+t TLS"] : []),
                    "Ctrl+u clear",
                    form.editing ? "Enter save" : "Enter add",
                    "Esc cancel",
                  ]
                : form.kind === "connectName"
                  ? form.suggestedName
                    ? ["optional name", "Enter add", "Esc cancel"]
                    : ["database name missing", "Enter add", "Esc cancel"]
                  : form.kind === "rename"
                    ? ["new name", "Enter save", "Esc cancel"]
                    : form.kind === "project"
                      ? [form.projectId ? "project name" : "new project", "Enter save", "Esc cancel"]
                      : ["type name", "Enter save", "Esc cancel"]
        : idle,
    })
  }, [session.setStatus, form, field, testing, completions.length, textInput.active, showDetails]) // eslint-disable-line react-hooks/exhaustive-deps

  /* INSERT mode: while a form is open it is the sole keyboard owner, so a
     connection string arrives verbatim. */
  const handleFormKey = (e: RoutedKey): boolean => {
    const current = formNow()
    if (current === null) return true
    const key = e.name

    /* The add-database chooser is a two-key menu, not a text field: every key
       is swallowed so nothing leaks to a NORMAL binding. */
    if (current.kind === "addChoice" || current.kind === "moveChoice") {
      if (key === "j" || key === "down") {
        if (current.kind === "addChoice") addChoiceMove(1)
        else moveChoiceMove(1)
      } else if (key === "k" || key === "up") {
        if (current.kind === "addChoice") addChoiceMove(-1)
        else moveChoiceMove(-1)
      } else if (key === "return" || key === "enter" || key === "\r") {
        if (current.kind === "addChoice") addChoiceSubmit()
        else moveChoiceSubmit()
      } else if (current.kind === "addChoice" && key === "1") addByUri(current.projectId)
      else if (current.kind === "addChoice" && key === "2") addByFields(current.projectId)
      else if (key === "escape" || key === "Escape" || key === "\u001b") cancelForm()
      return true
    }

    if (key === "return" || key === "enter" || key === "\r") {
      submitForm()
      return true
    }
    if (key === "escape" || key === "Escape" || key === "\u001b") {
      cancelForm()
      return true
    }
    if (key === "tab") {
      tab(e.shift === true ? -1 : 1)
      return true
    }
    if (key === "backspace") {
      backspace()
      return true
    }
    /* Chords: a modified key is never text. */
    if (e.ctrl === true) {
      if (key === "n" && current.kind === "connect") cycleEngine()
      else if (key === "t") toggleTls()
      else if (key === "u") clearField()
      else if (key === "v") {
        Effect.runFork(
          Effect.gen(function* () {
            const text = yield* readSystemClipboard.pipe(
              Effect.catch(() =>
                Effect.sync(() => {
                  toasts.push("warning", "could not read system clipboard")
                  return Option.none()
                })
              )
            )
            if (Option.isSome(text) && formNow()) pasteText(text.value)
            else if (Option.isNone(text)) toasts.push("info", "clipboard is empty or unavailable")
          })
        )
      }
      return true
    }
    const char = resolveTypedChar(e)
    if (char !== null) typeChar(char)
    return true
  }

  /* A trampoline keeps the claim running the newest closure: it outlives the
     render that created it, and a fast typist can outrun a render. */
  const liveFormKeyRef = useRef(handleFormKey)
  liveFormKeyRef.current = handleFormKey
  /* `claim` lives in a ref so the effect keys on the form alone; depending on
     the provider object would bounce ownership depth forever. */
  const claimRef = useRef(textInput.claim)
  claimRef.current = textInput.claim
  useEffect(() => {
    if (form === null) return
    return claimRef.current(e => liveFormKeyRef.current(e))
  }, [form])

  useKeyboard(e => {
    /* NORMAL mode only: `route` would consume the key if a form is open. */
    if (textInput.route(e)) return
    if (router.helpOpen || commandLine.open) return
    const key = normalModeKey(e)

    /* Number keys focus panes left to right; 2 is ignored on a single-column layout. */
    const paneIndex = paneIndexForKey(e, showDetails ? 2 : 1)
    if (paneIndex !== null) {
      e.preventDefault()
      setPane(paneIndex === 0 ? "list" : "details")
      return
    }

    /* Ctrl+H / Ctrl+L switch panes (vim-style). */
    if (e.ctrl === true && (key === "h" || key === "H" || key === "backspace")) {
      e.preventDefault()
      setPane("list")
      return
    }
    if (e.ctrl === true && (key === "l" || key === "L" || key === "\f" || key === "formfeed" || key === "clear")) {
      e.preventDefault()
      setPane("details")
      return
    }

    if (key === "P" && !e.ctrl && !e.meta) {
      addProject()
      return
    }

    switch (key) {
      case "E":
        router.setScreen("explorer")
        return
      case "j":
      case "down":
        if (activePane === "details") scrollDetails(1)
        else move(1)
        return
      case "k":
      case "up":
        if (activePane === "details") scrollDetails(-1)
        else move(-1)
        return
      case "g":
      case "G":
        if (activePane === "details") scrollDetailsTo(key === "G" ? "last" : "first")
        else jump(key === "G" ? "last" : "first")
        return
      case "enter":
      case "return":
      case "\r":
        toggle()
        return
      case "a":
        add()
        return
      case "p":
        pasteConnectionString()
        return
      case "e":
        edit()
        return
      case "r":
        rename()
        return
      case "d":
        remove()
        return
      case "m":
        moveDatabase()
        return
      case "t":
        testConnection()
        return
    }
  })

  const editableFormOrThrow = (): SettingsForm => {
    const current = formNow()
    if (!current) throw new Error("no settings form is open")
    if (current.kind === "addChoice" || current.kind === "moveChoice") {
      throw new Error("the open form is a menu; use the addChoice or moveChoice actions")
    }
    return current
  }

  const requireFormKind = <K extends SettingsForm["kind"]>(
    kind: K
  ): Extract<SettingsForm, { readonly kind: K }> => {
    const current = formNow()
    if (!current || current.kind !== kind) throw new Error(`no ${kind} form is open`)
    return current as Extract<SettingsForm, { readonly kind: K }>
  }

  /** Replace the active editable text. Connection field values live in the form
   * state rather than the draft alone, so clear and retype through the same
   * hooks the keyboard uses. */
  const setEditableText = (text: string): void => {
    const current = editableFormOrThrow()
    if (current.kind === "connect") {
      clearField()
      for (const char of Array.from(text)) typeChar(char)
      return
    }
    settings.setDraft(text)
  }

  const resolveProjectIdArg = (raw: string | undefined): ProjectId => {
    if (raw !== undefined) {
      const project = projects.find(candidate => candidate.id === raw)
      if (!project) throw new Error(`unknown projectId: ${raw}`)
      return project.id
    }
    const projectId =
      selectedItem?.kind === "project"
        ? selectedItem.refId
        : (selectedItem?.parentId ?? projects[0]?.id ?? null)
    if (!projectId) throw new Error("no project available; add a project first")
    return projectId as ProjectId
  }

  const safeItems = redactAppValue(items) as ReadonlyArray<Record<string, unknown>>
  const safeSelectedIndex = Math.min(cursor, items.length - 1)
  const safeSelected = safeSelectedIndex >= 0 ? (safeItems[safeSelectedIndex] ?? null) : null
  const safeForm = form === null ? null : (redactAppValue(form) as Record<string, unknown>)
  const expanded = items
    .filter(item => item.kind === "project" && item.expanded)
    .map(item => item.refId)

  const settingsActions: ReadonlyArray<AppActionSpec> = [
    {
      name: "settings.move",
      summary: "Move the settings list cursor by delta rows",
      args: {
        delta: {
          type: "number",
          description: "Row delta, positive moves down and negative moves up (default 1)",
        },
      },
      run: args => {
        const delta = readIntegerArg(args, "delta", 1)
        const direction = delta < 0 ? -1 : 1
        for (let step = 0; step < Math.min(Math.abs(delta), items.length + 1); step += 1) {
          move(direction)
        }
        return { delta }
      },
    },
    {
      name: "settings.jump",
      summary: "Move the settings list cursor to the first or last visible row",
      args: {
        position: { type: "string", required: true, enum: ["first", "last"] },
      },
      run: args => {
        const position = requireEnumArg(args, "position", ["first", "last"] as const)
        jump(position)
        return { position }
      },
    },
    {
      name: "settings.toggleExpand",
      summary: "Expand or collapse the selected project",
      run: () => {
        toggle()
        return { toggled: selectedItem?.id ?? null }
      },
    },
    {
      name: "settings.setPane",
      summary: "Focus the list or details pane in the settings screen",
      args: {
        pane: { type: "string", required: true, enum: ["list", "details"] },
      },
      run: args => {
        const nextPane = requireEnumArg(args, "pane", ["list", "details"] as const)
        setPane(nextPane)
        return { pane: nextPane, activePane: showDetails ? nextPane : "list", showDetails }
      },
    },
    {
      name: "settings.add",
      summary: "Open the context-aware add flow (add-database choice or new project)",
      run: () => {
        add()
        return { form: formNow()?.kind ?? null }
      },
    },
    {
      name: "settings.addProject",
      summary: "Open the new-project form",
      run: () => {
        addProject()
        return { form: formNow()?.kind ?? null }
      },
    },
    {
      name: "settings.addByUri",
      summary: "Open the add-database URI form for a project",
      args: {
        projectId: {
          type: "string",
          description: "Target project id; defaults to the selected project or the first project",
        },
      },
      run: args => {
        const projectId = resolveProjectIdArg(readStringArg(args, "projectId"))
        addByUri(projectId)
        return { projectId, form: formNow()?.kind ?? null }
      },
    },
    {
      name: "settings.addByFields",
      summary: "Open the add-database credentials form for a project",
      args: {
        projectId: {
          type: "string",
          description: "Target project id; defaults to the selected project or the first project",
        },
      },
      run: args => {
        const projectId = resolveProjectIdArg(readStringArg(args, "projectId"))
        addByFields(projectId)
        return { projectId, form: formNow()?.kind ?? null }
      },
    },
    {
      name: "settings.addChoiceMove",
      summary: "Move the cursor in the add-database method chooser",
      args: {
        delta: {
          type: "number",
          description: "Choice delta, positive moves down and negative moves up (default 1)",
        },
      },
      run: args => {
        requireFormKind("addChoice")
        const delta = readIntegerArg(args, "delta", 1)
        addChoiceMove(delta)
        return { delta }
      },
    },
    {
      name: "settings.addChoiceSubmit",
      summary: "Choose the highlighted add-database method and open its form",
      run: () => {
        requireFormKind("addChoice")
        addChoiceSubmit()
        const next = formNow()
        return {
          form: next?.kind ?? null,
          mode: next?.kind === "connect" ? next.mode : null,
        }
      },
    },
    {
      name: "settings.moveDatabase",
      summary: "Open the project picker to move the selected database",
      run: () => {
        moveDatabase()
        const next = formNow()
        return { form: next?.kind ?? null }
      },
    },
    {
      name: "settings.moveChoiceMove",
      summary: "Move the cursor in the move-database project picker",
      args: {
        delta: {
          type: "number",
          description: "Project delta, positive moves down and negative moves up (default 1)",
        },
      },
      run: args => {
        requireFormKind("moveChoice")
        const delta = readIntegerArg(args, "delta", 1)
        moveChoiceMove(delta)
        return { delta }
      },
    },
    {
      name: "settings.moveChoiceSubmit",
      summary: "Move the selected database to the highlighted project",
      mutating: true,
      run: () => {
        requireFormKind("moveChoice")
        moveChoiceSubmit()
        return { submitted: true }
      },
    },
    {
      name: "settings.edit",
      summary: "Open the edit form for the selected project or database",
      run: () => {
        edit()
        const next = formNow()
        return {
          form: next?.kind ?? null,
          mode: next?.kind === "connect" ? next.mode : null,
        }
      },
    },
    {
      name: "settings.rename",
      summary: "Open the rename form for the selected project or database",
      run: () => {
        rename()
        return { form: formNow()?.kind ?? null }
      },
    },
    {
      name: "settings.remove",
      summary: "Delete the selected project or database",
      mutating: true,
      requiresConfirmation: true,
      run: () => {
        remove()
        return { invoked: true }
      },
    },
    {
      name: "settings.testConnection",
      summary: "Test the selected database connection",
      run: () => {
        testConnection()
        return { invoked: true }
      },
    },
    {
      name: "settings.form.type",
      summary: "Type text into the active form field",
      args: {
        text: { type: "string", required: true, description: "Text to type" },
      },
      run: args => {
        const text = requireStringArg(args, "text")
        editableFormOrThrow()
        const chars = Array.from(text)
        for (const char of chars) typeChar(char)
        return { characters: chars.length }
      },
    },
    {
      name: "settings.form.backspace",
      summary: "Delete characters from the active form field",
      args: {
        count: { type: "number", description: "Number of characters to delete (default 1)" },
      },
      run: args => {
        const count = readIntegerArg(args, "count", 1)
        if (count < 0) throw new Error("count must be zero or greater")
        editableFormOrThrow()
        for (let step = 0; step < count; step += 1) backspace()
        return { deleted: count }
      },
    },
    {
      name: "settings.form.setDraft",
      summary: "Set the active form field text directly",
      args: {
        text: { type: "string", required: true, description: "Replacement field text" },
      },
      run: args => {
        const text = requireStringArg(args, "text")
        editableFormOrThrow()
        setEditableText(text)
        return { characters: Array.from(text).length }
      },
    },
    {
      name: "settings.form.setField",
      summary: "Set a named field in a connection form (or the name/draft field of another form)",
      args: {
        field: {
          type: "string",
          required: true,
          description: "Field name, such as name, host, port, user, password, filename, defaultDatabase, tlsCa, tlsCert, tlsKey, or uri",
        },
        value: { type: "string", required: true, description: "New field value" },
      },
      run: args => {
        const field = requireStringArg(args, "field")
        const value = requireStringArg(args, "value")
        const current = editableFormOrThrow()
        if (current.kind === "connect") {
          if (current.mode === "uri") {
            if (field !== "uri") throw new Error('field must be "uri" in URI mode')
          } else {
            const fields: ReadonlyArray<string> = ["name", ...CONNECTION_FIELDS[current.engine]]
            const targetIndex = fields.indexOf(field)
            if (targetIndex < 0) {
              throw new Error(`unknown field "${field}"; expected one of: ${fields.join(", ")}`)
            }
            let guard = 0
            while (guard <= fields.length) {
              const now = formNow()
              if (now?.kind === "connect" && now.mode === "fields" && now.fieldIndex === targetIndex) break
              tab(1)
              guard += 1
            }
            const focused = formNow()
            if (
              focused?.kind !== "connect" ||
              focused.mode !== "fields" ||
              focused.fieldIndex !== targetIndex
            ) {
              throw new Error(`could not focus field "${field}"`)
            }
          }
          setEditableText(value)
          return { field, characters: Array.from(value).length }
        }
        if (field !== "name" && field !== "text" && field !== "draft" && field !== "value") {
          throw new Error('field must be "name", "text", or "draft" for this form')
        }
        setEditableText(value)
        return { field, characters: Array.from(value).length }
      },
    },
    {
      name: "settings.form.paste",
      summary: "Paste text into the active form field (uses the system clipboard when text is omitted)",
      args: {
        text: { type: "string", description: "Text to paste; when omitted the system clipboard is read" },
      },
      run: async args => {
        editableFormOrThrow()
        let text = readStringArg(args, "text")
        if (text === undefined) {
          const clipboard = await Effect.runPromise(
            readSystemClipboard.pipe(Effect.orElseSucceed(() => Option.none()))
          )
          if (Option.isNone(clipboard)) {
            throw new Error("clipboard is empty or unavailable; pass text explicitly")
          }
          text = clipboard.value
        }
        editableFormOrThrow()
        pasteText(text)
        return { pasted: true, characters: Array.from(text).length }
      },
    },
    {
      name: "settings.form.tab",
      summary: "Move between connection form fields or complete a path",
      args: {
        direction: {
          type: "string",
          enum: ["next", "prev"],
          description: 'Field direction: "next" (default) or "prev"',
        },
      },
      run: args => {
        const raw = readStringArg(args, "direction") ?? "next"
        let direction: 1 | -1
        if (raw === "next" || raw === "1" || raw === "forward") direction = 1
        else if (raw === "prev" || raw === "previous" || raw === "-1" || raw === "back") direction = -1
        else throw new Error('direction must be "next" or "prev"')
        editableFormOrThrow()
        tab(direction)
        return { direction: direction === 1 ? "next" : "prev" }
      },
    },
    {
      name: "settings.form.cycleEngine",
      summary: "Switch between URI and credential fields, or cycle the connection engine",
      run: () => {
        requireFormKind("connect")
        cycleEngine()
        const next = formNow()
        return {
          engine: next?.kind === "connect" ? next.engine : null,
          mode: next?.kind === "connect" ? next.mode : null,
        }
      },
    },
    {
      name: "settings.form.clearField",
      summary: "Clear the active form field",
      run: () => {
        editableFormOrThrow()
        clearField()
        return { cleared: true }
      },
    },
    {
      name: "settings.form.toggleTls",
      summary: "Toggle TLS on the connection form",
      run: () => {
        requireFormKind("connect")
        toggleTls()
        const next = formNow()
        return { tls: next?.kind === "connect" ? next.tls === true : false }
      },
    },
    {
      name: "settings.form.submit",
      summary: "Submit the open form, creating or updating the project, database, or connection",
      mutating: true,
      run: () => {
        const current = formNow()
        if (!current) throw new Error("no settings form is open")
        if (current.kind === "addChoice") addChoiceSubmit()
        else if (current.kind === "moveChoice") moveChoiceSubmit()
        else submitForm()
        return { submitted: true, form: formNow()?.kind ?? null }
      },
    },
    {
      name: "settings.form.cancel",
      summary: "Cancel and close the open form",
      run: () => {
        cancelForm()
        return { form: null }
      },
    },
  ]

  useAppController("settings", {
    snapshot: {
      items: safeItems,
      projects: redactAppValue(projects),
      cursor,
      selected: safeSelected,
      pane,
      activePane,
      showDetails,
      expanded,
      form: safeForm,
      draft: maskSettingsDraft(draft, field),
      engine: settings.engine,
      field,
      fieldIndex: settings.fieldIndex,
      fieldCount: settings.fieldCount,
      testing,
      completions: [...completions],
    },
    actions: settingsActions,
  })

  return (
    <box flexGrow={1} flexDirection="column" overflow="hidden">
      <box height={3} flexDirection="row" alignItems="center" paddingX={1}>
        <box flexDirection="column">
          <text fg={c.accent}>SETTINGS</text>
          <text fg={c.textMuted}>Projects and database connections</text>
        </box>
        <box flexGrow={1} />
        <text fg={c.textMuted}>
          {projects.length} project{projects.length === 1 ? "" : "s"}
        </text>
      </box>

      <box flexGrow={1} flexDirection="row" overflow="hidden">
        <box width={showDetails ? listWidth : "100%"} flexDirection="column" overflow="hidden">
          <box height={1} paddingX={1} flexDirection="row">
            <text fg={activePane === "list" ? c.accent : c.textMuted}>1 </text>
            <text fg={c.textMuted}>WORKSPACES</text>
          </box>
          <box flexGrow={1} flexDirection="column" paddingX={1} paddingTop={1} overflow="hidden">
            {items.length === 0 ? (
              <box flexDirection="column">
                <text fg={c.textBright}>No workspaces yet</text>
                <text fg={c.textMuted}>Press Shift+P to create a project, then add a database.</text>
              </box>
            ) : (
              items.map((item, index) => (
                <SettingsRow
                  key={item.id}
                  item={item}
                  index={index}
                  cursor={cursor}
                  testing={testing}
                  showSummary={!showDetails}
                  focus={activePane === "list"}
                />
              ))
            )}
          </box>
        </box>

        {showDetails ? (
          <>
            <box width={1} height="100%">
              <text fg={c.border}>{"│\n".repeat(Math.max(1, height))}</text>
            </box>
            <SettingsDetails
              item={selectedItem}
              projectCount={projects.length}
              scrollRef={detailsRef}
              focused={activePane === "details"}
            />
          </>
        ) : null}
      </box>

      <FormStatus testing={testing} />
      {form ? (
        <SettingsFormDialog
          form={form}
          field={field}
          draft={draft}
          completions={completions}
          projects={projects}
          items={items}
          projectName={
            form.kind === "addChoice" ? (projects.find(p => p.id === form.projectId)?.name ?? "project") : ""
          }
          terminalWidth={width}
          terminalHeight={height}
        />
      ) : null}
    </box>
  )
}

function SettingsDetails({
  item,
  projectCount,
  scrollRef,
  focused,
}: {
  item?: SettingsListItem
  projectCount: number
  scrollRef: RefObject<ScrollBoxRenderable | null>
  focused: boolean
}) {
  const { colors: c } = useTheme()
  const connection = item?.connection
  const isRedis = item?.meta === "redis"
  const isRabbitMq = item?.meta === "rabbitmq"
  const location = connection?.filename
    ? connection.filename
    : connection
      ? `${connection.user ? `${connection.user}@` : ""}${connection.host ?? "localhost"}${connection.port ? `:${connection.port}` : ""}${
          isRedis ? `/${connection.defaultDatabase || "0"}` : ""
        }`
      : null

  return (
    <scrollbox ref={scrollRef} flexGrow={1} scrollY verticalScrollbarOptions={{ visible: false }}>
      <box flexDirection="column" paddingX={3} paddingY={1}>
        <box height={1} flexDirection="row">
          <text fg={focused ? c.accent : c.textMuted}>2 </text>
          <text fg={c.textMuted}>SELECTION</text>
        </box>
        {item ? (
          <>
            <box height={1} />
            <text fg={c.textBright}>{item.label}</text>
            <text fg={item.kind === "database" ? c.accent : c.textMuted}>
              {item.kind === "database" ? (item.meta ?? "database").toUpperCase() : "PROJECT"}
            </text>
            <box height={1} />
            {item.kind === "project" ? (
              <>
                <text fg={c.textMuted}>Project workspace</text>
                <text fg={c.textMuted}>Press Enter to view its databases.</text>
              </>
            ) : (
              <>
                <text fg={c.textMuted}>{connection ? "CONNECTION" : "CONNECTION MISSING"}</text>
                <text fg={connection ? c.text : c.warning}>{location ?? "Add connection details with a."}</text>
                {connection && (connection.defaultDatabase || isRedis || isRabbitMq) ? (
                  <text fg={c.textMuted}>
                    {isRedis ? "db index" : isRabbitMq ? "vhost" : "default database"} ·{" "}
                    {connection.defaultDatabase || (isRabbitMq ? "/" : "0")}
                  </text>
                ) : null}
                {connection?.tls ? (
                  <text fg={c.textMuted}>
                    {isRedis ? "TLS" : isRabbitMq ? "management TLS" : "TLS"} · enabled
                    {connection.tlsCa ? " · custom CA" : ""}
                  </text>
                ) : null}
              </>
            )}
            <box height={2} />
            <text fg={c.textMuted}>
              {item.kind === "project" ? "e  edit name   r  rename" : "e  edit settings   r  rename"}
            </text>
            <text fg={c.textMuted}>
              {item.kind === "project" ? "a  add database   p  paste URI" : "t  test   d  remove   m  move"}
            </text>
          </>
        ) : (
          <>
            <box height={1} />
            <text fg={c.textBright}>Your database workspaces</text>
            <box height={1} />
            <text fg={c.textMuted}>
              {projectCount === 0 ? "Create a project to get started." : "Select a project or database to see details."}
            </text>
            <text fg={c.textMuted}>Press ? for all keyboard shortcuts.</text>
          </>
        )}
      </box>
    </scrollbox>
  )
}

function FormStatus({ testing }: { testing: string | null }) {
  const theme = useTheme()
  const c = theme.colors

  if (testing) {
    return (
      <box height={1} flexDirection="row" paddingX={1} overflow="hidden">
        <LoadingIndicator label={`testing connection ${testing}…`} />
      </box>
    )
  }

  return null
}

function SettingsFormDialog({
  form,
  field,
  draft,
  completions,
  projects,
  items,
  projectName,
  terminalWidth,
  terminalHeight,
}: {
  form: SettingsForm
  field: string | null
  draft: string
  completions: ReadonlyArray<string>
  projects: ReadonlyArray<Project>
  items: ReadonlyArray<SettingsListItem>
  projectName: string
  terminalWidth: number
  terminalHeight: number
}) {
  const { colors: c } = useTheme()
  const menuForm = form.kind === "addChoice" || form.kind === "moveChoice"
  const panelWidth = menuForm
    ? Math.max(36, Math.min(62, terminalWidth - 4))
    : Math.max(40, Math.min(76, terminalWidth - 4))
  const title =
    form.kind === "moveChoice"
      ? `Move database · ${form.databaseName}`
      : form.kind === "addChoice"
        ? `Add database · ${projectName}`
        : form.kind === "connect"
          ? `${form.editing ? "Edit" : "Add"} database · ${form.mode === "uri" ? "connection string" : form.engine}`
          : form.kind === "connectName"
            ? form.suggestedName
              ? form.pending.engine === "redis"
                ? "Name this Redis connection"
                : form.pending.engine === "rabbitmq"
                  ? "Name this RabbitMQ connection"
                  : "Name this database"
              : "Choose a database name"
            : form.kind === "rename"
              ? "Rename database"
              : form.kind === "project" && form.projectId
                ? "Edit project"
                : "New project"
  /* Content width inside `ModalSurface`: outer padding plus `paddingX={2}`. */
  const contentWidth = panelWidth - 4
  const formLabel =
    form.kind === "connect"
      ? `${form.editing ? "edit" : "new"} database · connection string: `
      : form.kind === "connectName"
        ? form.suggestedName
          ? "name (optional): "
          : "the URL has no database name · name: "
        : form.kind === "rename"
          ? "rename to: "
          : form.kind === "project" && form.projectId
            ? "project name: "
            : "new project: "

  return (
    <box
      position="absolute"
      width="100%"
      height="100%"
      alignItems="center"
      justifyContent="center"
      backgroundColor={c.bg}
    >
      <ModalSurface width={panelWidth} paddingX={2} paddingY={1} maxHeight={Math.max(10, terminalHeight - 2)}>
        <text fg={c.accent}>{title}</text>
        <box height={1} />
        {form.kind === "moveChoice" ? (
          <>
            <text fg={c.text}>Move to which project?</text>
            <box height={1} />
            {projects.map((project, index) => {
              const selected = form.cursor === index
              const current = items.find(item => item.kind === "database" && item.refId === form.databaseId)
              const isCurrent = current?.parentId === project.id
              return (
                <box
                  key={project.id}
                  height={1}
                  flexDirection="row"
                  alignItems="center"
                  backgroundColor={selected ? c.bgHighlight : undefined}
                  paddingX={1}
                >
                  <text fg={selected ? c.accent : c.textMuted}>{selected ? "›" : " "}</text>
                  <text fg={selected ? c.textBright : c.text} paddingLeft={1}>
                    {project.name}
                  </text>
                  {isCurrent ? <text fg={c.textMuted}> (current)</text> : null}
                </box>
              )
            })}
            <box height={1} />
            <text fg={c.text}>↑/↓ or j/k move Enter move Esc cancel</text>
          </>
        ) : form.kind === "addChoice" ? (
          <>
            <text fg={c.text}>Choose a connection method</text>
            <box height={1} />
            {ADD_CHOICES.map((choice, index) => {
              const selected = form.cursor === index
              return (
                <box key={choice.label} flexDirection="column">
                  <box
                    height={1}
                    flexDirection="row"
                    alignItems="center"
                    backgroundColor={selected ? c.bgHighlight : undefined}
                    paddingX={1}
                  >
                    <text fg={selected ? c.accent : c.textMuted}>{selected ? "›" : " "}</text>
                    <text fg={selected ? c.textBright : c.text} paddingLeft={1}>
                      {choice.label}
                    </text>
                  </box>
                  <box height={1} paddingLeft={3}>
                    <text fg={c.textMuted}>{choice.hint}</text>
                  </box>
                </box>
              )
            })}
            <box height={1} />
            <text fg={c.text}>↑/↓ or j/k move Enter open Esc cancel</text>
          </>
        ) : form.kind === "connect" && form.mode === "fields" ? (
          <CredentialsFields form={form} field={field} draft={draft} contentWidth={contentWidth} />
        ) : (
          <>
            <box height={1} flexDirection="row" backgroundColor={c.bgHighlight} paddingX={1}>
              <text fg={c.info}>{formLabel}</text>
              <text fg={c.textBright}>{windowTail(draft || " ", contentWidth - 2 - formLabel.length - 1)}</text>
              <text fg={c.accent}>▍</text>
            </box>
            {form.kind === "connect" && form.mode === "uri" ? (
              <>
                <box height={1} />
                <text fg={c.textMuted}>Ctrl+V paste · Enter add</text>
                {draft.length > 0 && completions.length > 0 ? (
                  <text fg={c.textMuted} truncate>
                    {completions.slice(0, 5).join("  ")}
                  </text>
                ) : null}
              </>
            ) : null}
            {form.kind === "connectName" && form.suggestedName ? (
              <>
                <box height={1} />
                <text fg={c.textMuted}>Enter keeps {form.suggestedName} · type a new name to rename</text>
              </>
            ) : null}
          </>
        )}
        {!menuForm ? (
          <>
            <box height={1} />
            <text fg={c.textMuted}>
              {form.kind === "connect" && form.mode === "fields"
                ? "Tab/Shift+Tab field · Ctrl+n engine · Ctrl+u clear · Enter save · Esc cancel"
                : form.kind === "connect" && form.mode === "uri"
                  ? "Ctrl+V paste · Ctrl+N credentials · Enter add · Esc cancel"
                  : "Enter save · Esc cancel"}
            </text>
          </>
        ) : null}
      </ModalSurface>
    </box>
  )
}

function CredentialsFields({
  form,
  field,
  draft,
  contentWidth,
}: {
  form: Extract<SettingsForm, { kind: "connect" }>
  field: string | null
  draft: string
  contentWidth: number
}) {
  const { colors: c } = useTheme()
  const fields = ["name", ...CONNECTION_FIELDS[form.engine]]
  return (
    <box flexDirection="column">
      {fields.map(key => {
        const active = key === field
        const value = active ? draft : (form.values[key as keyof typeof form.values] ?? "")
        const display =
          key === "password" && value ? "•".repeat(Math.min(value.length, 32)) : value || (active ? " " : "—")
        const label =
          key === "name"
            ? "name (optional)"
            : key === "defaultDatabase"
              ? form.engine === "redis"
                ? "db index"
                : form.engine === "rabbitmq"
                  ? "vhost"
                  : "database"
              : key === "port" && form.engine === "rabbitmq"
                ? "mgmt port"
                : (FIELD_LABEL[key as keyof typeof FIELD_LABEL] ?? key)
        return (
          <box
            key={key}
            height={1}
            flexDirection="row"
            backgroundColor={active ? c.bgHighlight : undefined}
            paddingX={1}
          >
            <text fg={active ? c.accent : c.textMuted} width={18}>
              {active ? "› " : "  "}
              {label}
            </text>
            <text fg={active ? c.textBright : c.text}>
              {windowTail(display, contentWidth - 2 - 18 - (active ? 1 : 0))}
            </text>
            {active ? <text fg={c.accent}>▍</text> : null}
          </box>
        )
      })}
      {form.engine !== "sqlite" ? (
        <>
          <box height={1} />
          <box height={1} paddingX={1}>
            <text fg={form.tls ? c.accent : c.textMuted}>
              TLS · {form.tls ? "enabled" : "disabled"} · Ctrl+t toggle
            </text>
          </box>
        </>
      ) : null}
    </box>
  )
}

function SettingsRow({
  item,
  index,
  cursor,
  testing,
  showSummary,
  focus,
}: {
  item: SettingsListItem
  index: number
  cursor: number
  testing: string | null
  showSummary: boolean
  focus: boolean
}) {
  const theme = useTheme()
  const c = theme.colors
  const selected = index === cursor
  const fg = selected ? c.textBright : c.text
  /* The selection band shows only while the list owns the keyboard. */
  const bg = selected && focus ? c.bgHighlight : undefined
  const indent = "  ".repeat(item.depth)

  const glyph = item.kind === "project" ? (item.expanded ? "▾ " : "▸ ") : "○ "
  const conn = item.connection

  const summary = conn
    ? conn.filename
      ? ` · ${conn.filename}`
      : ` · ${conn.user ? `${conn.user}@` : ""}${conn.host ?? "localhost"}${conn.port ? `:${conn.port}` : ""}`
    : " · no connection"

  return (
    <box height={1} flexDirection="row" backgroundColor={bg} paddingX={1}>
      <text fg={fg}>
        {indent}
        {glyph}
        {item.label}
        {item.meta ? ` <${item.meta}>` : ""}
      </text>
      <box flexGrow={1} />
      {showSummary ? <text fg={conn ? c.textMuted : c.warning}>{summary}</text> : null}
      {testing && selected ? <text fg={c.info}> … testing</text> : null}
    </box>
  )
}
