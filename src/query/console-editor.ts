/**
 * Modal (Vim-style) editing state for the SQL console.
 *
 * The raw buffer transitions live in `@/query/console`; this layer adds the
 * mode machine: INSERT for typing, NORMAL for motions/operators, and VISUAL
 * for selecting text. Keeping it pure means every editing key and undo step is
 * testable without a terminal.
 */
import { normalModeKey, resolveTypedChar, type TypedKeyEvent } from "@/ui/text-entry"
import {
  EMPTY_CONSOLE,
  backspaceConsole,
  consoleFromText,
  consoleText,
  currentLine,
  deleteConsole,
  insertConsoleText,
  moveConsole,
  newlineConsole,
  type ConsoleState,
} from "@/query/console"

export type ConsoleEditorMode = "normal" | "insert" | "visual"

export interface ConsoleRegister {
  readonly text: string
  readonly linewise: boolean
}

export interface ConsoleEditorState {
  readonly buffer: ConsoleState
  readonly mode: ConsoleEditorMode
  readonly undo: ReadonlyArray<ConsoleState>
  readonly redo: ReadonlyArray<ConsoleState>
  /** Snapshot at the start of the current INSERT session, coalescing typing
      into a single undo step. */
  readonly insertBase: ConsoleState | null
  readonly pending: string
  readonly register: ConsoleRegister | null
  readonly visualAnchor: number | null
  readonly visualLinewise: boolean
}

export type ConsoleEditorAction =
  | { readonly _tag: "none" }
  | { readonly _tag: "run" }
  | { readonly _tag: "close" }
  | { readonly _tag: "external-editor" }
  | { readonly _tag: "paste-clipboard" }
  | { readonly _tag: "paste-clipboard-pending"; readonly after: boolean }
  | { readonly _tag: "history"; readonly direction: -1 | 1 }

export interface ConsoleEditorKey extends TypedKeyEvent {
  readonly name: string
}

export interface ConsoleEditorKeyResult {
  readonly state: ConsoleEditorState
  readonly action: ConsoleEditorAction
}

export const EMPTY_CONSOLE_EDITOR: ConsoleEditorState = {
  buffer: EMPTY_CONSOLE,
  mode: "insert",
  undo: [],
  redo: [],
  insertBase: null,
  pending: "",
  register: null,
  visualAnchor: null,
  visualLinewise: false,
}

const NONE: ConsoleEditorAction = { _tag: "none" }

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)

const sameBuffer = (a: ConsoleState, b: ConsoleState): boolean =>
  a.row === b.row &&
  a.col === b.col &&
  a.lines.length === b.lines.length &&
  a.lines.every((line, index) => line === b.lines[index])

const normalizeNormal = (buffer: ConsoleState): ConsoleState => {
  const row = clamp(buffer.row, 0, Math.max(0, buffer.lines.length - 1))
  const line = buffer.lines[row] ?? ""
  const col = clamp(buffer.col, 0, Math.max(0, line.length - 1))
  if (row === buffer.row && col === buffer.col) return buffer
  return { ...buffer, row, col }
}

const normalizeInsert = (buffer: ConsoleState): ConsoleState => {
  const row = clamp(buffer.row, 0, Math.max(0, buffer.lines.length - 1))
  const line = buffer.lines[row] ?? ""
  const col = clamp(buffer.col, 0, line.length)
  if (row === buffer.row && col === buffer.col) return buffer
  return { ...buffer, row, col }
}

const offsetOf = (buffer: ConsoleState): number => {
  let offset = 0
  for (let row = 0; row < buffer.row; row += 1) offset += (buffer.lines[row]?.length ?? 0) + 1
  return offset + buffer.col
}

const lineStartOffset = (buffer: ConsoleState): number => offsetOf({ ...buffer, col: 0 })
const lineEndOffset = (buffer: ConsoleState): number => lineStartOffset(buffer) + currentLine(buffer).length

const bufferAtOffset = (lines: ReadonlyArray<string>, offset: number, normal: boolean): ConsoleState => {
  const safeLines = lines.length > 0 ? lines : [""]
  const textLength = safeLines.reduce((sum, line) => sum + line.length, 0) + safeLines.length - 1
  let remaining = clamp(offset, 0, textLength)
  for (let row = 0; row < safeLines.length; row += 1) {
    const length = safeLines[row]?.length ?? 0
    if (remaining <= length) {
      const col = normal ? clamp(remaining, 0, Math.max(0, length - 1)) : remaining
      return { lines: safeLines, row, col }
    }
    remaining -= length + 1
  }
  const row = safeLines.length - 1
  const length = safeLines[row]?.length ?? 0
  return { lines: safeLines, row, col: normal ? Math.max(0, length - 1) : length }
}

const charClass = (char: string | undefined): 0 | 1 | 2 => {
  if (char === undefined || /\s/.test(char)) return 0
  return /[A-Za-z0-9_$]/.test(char) ? 1 : 2
}

const nextWordStart = (text: string, from: number): number => {
  if (from >= text.length) return text.length
  let index = from
  const initial = charClass(text[index])
  if (initial === 0) {
    while (index < text.length && charClass(text[index]) === 0) index += 1
    return index
  }
  while (index < text.length && charClass(text[index]) === initial) index += 1
  while (index < text.length && charClass(text[index]) === 0) index += 1
  return index
}

const wordEnd = (text: string, from: number): number => {
  if (text.length === 0) return 0
  let index = Math.min(from + 1, text.length - 1)
  while (index < text.length && charClass(text[index]) === 0) index += 1
  if (index >= text.length) return text.length - 1
  const kind = charClass(text[index])
  while (index + 1 < text.length && charClass(text[index + 1]) === kind) index += 1
  return index
}

const previousWordStart = (text: string, from: number): number => {
  if (text.length === 0) return 0
  let index = Math.max(0, from - 1)
  while (index > 0 && charClass(text[index]) === 0) index -= 1
  const kind = charClass(text[index])
  while (index > 0 && charClass(text[index - 1]) === kind) index -= 1
  return index
}

const firstNonBlank = (line: string): number => {
  const match = /\S/.exec(line)
  return match ? match.index : 0
}

/** Start a fresh editor at the end of `text` (or with a supplied buffer). */
export const consoleEditorFromText = (
  text: string,
  mode: ConsoleEditorMode = "insert"
): ConsoleEditorState => {
  const buffer = consoleFromText(text)
  return {
    ...EMPTY_CONSOLE_EDITOR,
    /* INSERT opens at the end (where the user continues typing), while
       NORMAL opens at the first character like Vim after loading a buffer. */
    buffer: mode === "insert" ? buffer : normalizeNormal({ ...buffer, row: 0, col: 0 }),
    mode,
  }
}

export const createConsoleEditor = (
  buffer: ConsoleState = EMPTY_CONSOLE,
  mode: ConsoleEditorMode = "insert"
): ConsoleEditorState => ({
  ...EMPTY_CONSOLE_EDITOR,
  buffer: mode === "normal" ? normalizeNormal(buffer) : normalizeInsert(buffer),
  mode,
})

export const consoleEditorText = (state: ConsoleEditorState): string => consoleText(state.buffer)

const clearTransient = (state: ConsoleEditorState): ConsoleEditorState => ({
  ...state,
  pending: "",
  visualAnchor: null,
  visualLinewise: false,
})

const commitInsert = (state: ConsoleEditorState): ConsoleEditorState => {
  if (state.insertBase === null) return state
  if (sameBuffer(state.insertBase, state.buffer)) return { ...state, insertBase: null }
  return {
    ...state,
    undo: [...state.undo, state.insertBase],
    redo: [],
    insertBase: null,
  }
}

/** Close an in-progress INSERT undo group (e.g. before running the query). */
export const commitConsoleEditor = commitInsert

const withCursor = (state: ConsoleEditorState, buffer: ConsoleState, normal = state.mode !== "insert"): ConsoleEditorState => ({
  ...clearTransient(state),
  buffer: normal ? normalizeNormal(buffer) : normalizeInsert(buffer),
})

const mutate = (state: ConsoleEditorState, nextBuffer: ConsoleState): ConsoleEditorState => {
  if (sameBuffer(state.buffer, nextBuffer)) return state
  if (state.mode === "insert") {
    return {
      ...state,
      buffer: normalizeInsert(nextBuffer),
      insertBase: state.insertBase ?? state.buffer,
      redo: [],
    }
  }
  return {
    ...state,
    buffer: normalizeNormal(nextBuffer),
    undo: [...state.undo, state.buffer],
    redo: [],
    pending: "",
    visualAnchor: null,
    visualLinewise: false,
  }
}

const mutateInsert = (state: ConsoleEditorState, nextBuffer: ConsoleState): ConsoleEditorState => {
  if (sameBuffer(state.buffer, nextBuffer)) return state
  return {
    ...state,
    buffer: normalizeInsert(nextBuffer),
    insertBase: state.insertBase ?? state.buffer,
    redo: [],
  }
}

const replaceNormal = (
  state: ConsoleEditorState,
  nextBuffer: ConsoleState,
  register?: ConsoleRegister
): ConsoleEditorState => {
  const buffer = normalizeNormal(nextBuffer)
  const changed = !sameBuffer(state.buffer, buffer)
  return {
    ...clearTransient(state),
    buffer,
    undo: changed ? [...state.undo, state.buffer] : state.undo,
    redo: changed ? [] : state.redo,
    register: register ?? state.register,
  }
}

const beginInsert = (state: ConsoleEditorState, buffer: ConsoleState): ConsoleEditorState => {
  const next = normalizeInsert(buffer)
  const changed = !sameBuffer(state.buffer, next)
  return {
    ...clearTransient(state),
    buffer: next,
    mode: "insert",
    /* A normal-mode command that changes the buffer (o/O/cc/cw/C) joins the
       text typed afterwards into one undo step. */
    insertBase: changed ? state.buffer : null,
    redo: changed ? [] : state.redo,
  }
}

const enterInsertAt = (state: ConsoleEditorState, col: number): ConsoleEditorState => {
  const buffer = normalizeNormal(state.buffer)
  const line = currentLine(buffer)
  return {
    ...clearTransient(state),
    mode: "insert",
    insertBase: null,
    buffer: { ...buffer, col: clamp(col, 0, line.length) },
  }
}

const toNormal = (state: ConsoleEditorState): ConsoleEditorState => {
  const committed = commitInsert(state)
  const line = currentLine(committed.buffer)
  const col = line.length === 0 ? 0 : Math.max(0, Math.min(committed.buffer.col - 1, line.length - 1))
  return {
    ...clearTransient(committed),
    mode: "normal",
    insertBase: null,
    buffer: normalizeNormal({ ...committed.buffer, col }),
  }
}

/** Replace the whole buffer from an external edit (history, `$EDITOR`, etc.). */
export const replaceConsoleEditorBuffer = (
  state: ConsoleEditorState,
  buffer: ConsoleState,
  mode: ConsoleEditorMode = state.mode
): ConsoleEditorState => {
  const committed = commitInsert(state)
  const normalized = mode === "insert" ? normalizeInsert(buffer) : normalizeNormal(buffer)
  if (sameBuffer(committed.buffer, normalized) && committed.mode === mode) {
    return { ...clearTransient(committed), mode }
  }
  return {
    ...clearTransient(committed),
    buffer: normalized,
    mode,
    undo: sameBuffer(committed.buffer, normalized) ? committed.undo : [...committed.undo, committed.buffer],
    redo: sameBuffer(committed.buffer, normalized) ? committed.redo : [],
    insertBase: null,
  }
}

export const replaceConsoleEditorText = (
  state: ConsoleEditorState,
  text: string,
  mode: ConsoleEditorMode = state.mode
): ConsoleEditorState => replaceConsoleEditorBuffer(state, consoleFromText(text), mode)

const deleteCharAtCursor = (state: ConsoleEditorState): ConsoleEditorState => {
  const buffer = normalizeNormal(state.buffer)
  const line = currentLine(buffer)
  if (line.length === 0) return state
  const removed = line[buffer.col] ?? ""
  const nextLines = buffer.lines.map((value, index) =>
    index === buffer.row ? line.slice(0, buffer.col) + line.slice(buffer.col + 1) : value
  )
  const nextBuffer = normalizeNormal({ lines: nextLines, row: buffer.row, col: buffer.col })
  return replaceNormal(state, nextBuffer, removed === "" ? undefined : { text: removed, linewise: false })
}

const deleteBeforeCursor = (state: ConsoleEditorState): ConsoleEditorState => {
  const buffer = normalizeNormal(state.buffer)
  const line = currentLine(buffer)
  if (buffer.col === 0) return state
  const removed = line[buffer.col - 1] ?? ""
  const nextLines = buffer.lines.map((value, index) =>
    index === buffer.row ? line.slice(0, buffer.col - 1) + line.slice(buffer.col) : value
  )
  const nextBuffer = normalizeNormal({ lines: nextLines, row: buffer.row, col: buffer.col - 1 })
  return replaceNormal(state, nextBuffer, removed === "" ? undefined : { text: removed, linewise: false })
}

const deleteToLineEnd = (state: ConsoleEditorState): ConsoleEditorState => {
  const buffer = normalizeNormal(state.buffer)
  const line = currentLine(buffer)
  const removed = line.slice(buffer.col)
  if (removed === "") return state
  const nextBuffer = normalizeNormal({
    lines: buffer.lines.map((value, index) => (index === buffer.row ? line.slice(0, buffer.col) : value)),
    row: buffer.row,
    col: buffer.col,
  })
  return replaceNormal(state, nextBuffer, { text: removed, linewise: false })
}

const deleteLines = (
  state: ConsoleEditorState,
  startRow: number,
  endRow: number,
  edit: "delete" | "change" | "insert" = "delete"
): ConsoleEditorState => {
  const buffer = state.mode === "insert" ? normalizeInsert(state.buffer) : normalizeNormal(state.buffer)
  const first = clamp(startRow, 0, buffer.lines.length - 1)
  const last = clamp(endRow, first, buffer.lines.length - 1)
  const removed = buffer.lines.slice(first, last + 1).join("\n")
  const remaining = [...buffer.lines.slice(0, first), ...buffer.lines.slice(last + 1)]
  const lines = remaining.length > 0 ? remaining : [""]
  const row = clamp(first, 0, lines.length - 1)
  const nextBuffer = edit === "insert"
    ? normalizeInsert({ lines, row, col: 0 })
    : normalizeNormal({ lines, row, col: 0 })
  const register: ConsoleRegister = { text: removed, linewise: true }
  if (edit === "insert") {
    return {
      ...beginInsert(state, nextBuffer),
      register,
    }
  }
  return replaceNormal(state, nextBuffer, register)
}

const changeLine = (state: ConsoleEditorState, yank = true): ConsoleEditorState => {
  const buffer = normalizeNormal(state.buffer)
  const removed = currentLine(buffer)
  const nextLines = buffer.lines.map((value, index) => (index === buffer.row ? "" : value))
  const nextBuffer = normalizeInsert({ lines: nextLines, row: buffer.row, col: 0 })
  const next = beginInsert(state, nextBuffer)
  return yank && removed !== "" ? { ...next, register: { text: removed, linewise: false } } : next
}

const pasteRegister = (
  state: ConsoleEditorState,
  register: ConsoleRegister,
  after: boolean
): ConsoleEditorState => {
  if (register.text === "") return state
  const buffer = normalizeNormal(state.buffer)
  if (register.linewise) {
    const pasted = register.text.split("\n")
    const lines = [...buffer.lines]
    if (lines.length === 1 && lines[0] === "") {
      lines.splice(0, 1, ...pasted)
      return replaceNormal(state, normalizeNormal({ lines, row: 0, col: 0 }))
    }
    const insertAt = clamp(buffer.row + (after ? 1 : 0), 0, buffer.lines.length)
    lines.splice(insertAt, 0, ...pasted)
    return replaceNormal(state, normalizeNormal({ lines, row: insertAt, col: firstNonBlank(pasted[0] ?? "") }))
  }
  const line = currentLine(buffer)
  const col = after ? Math.min(line.length, buffer.col + 1) : buffer.col
  const nextBuffer = insertConsoleText({ ...buffer, col }, register.text)
  return replaceNormal(state, normalizeNormal(nextBuffer))
}

/** Insert text from the clipboard / yank register in whichever mode we are in. */
export const pasteConsoleEditorText = (
  state: ConsoleEditorState,
  text: string,
  options: { readonly after?: boolean; readonly linewise?: boolean } = {}
): ConsoleEditorState => {
  if (text === "") return state
  if (state.mode === "insert") return mutateInsert(state, insertConsoleText(state.buffer, text))
  if (state.mode === "visual") {
    const next = deleteVisualSelection(state, false)
    return pasteConsoleEditorText(next, text, { ...options, after: false })
  }
  return pasteRegister(
    state,
    { text, linewise: options.linewise ?? false },
    options.after ?? true
  )
}

export interface ConsoleSelectionRange {
  readonly start: number
  readonly end: number
  readonly linewise: boolean
}

/** Absolute-text selection range for VISUAL rendering and assertions. */
export const consoleEditorSelection = (state: ConsoleEditorState): ConsoleSelectionRange | null => {
  if (state.mode !== "visual" || state.visualAnchor === null) return null
  const buffer = normalizeNormal(state.buffer)
  const cursor = offsetOf(buffer)
  const anchor = state.visualAnchor
  if (state.visualLinewise) {
    const anchorRow = bufferAtOffset(buffer.lines, anchor, true).row
    const firstRow = Math.min(anchorRow, buffer.row)
    const lastRow = Math.max(anchorRow, buffer.row)
    const start = lineStartOffset({ ...buffer, row: firstRow, col: 0 })
    const endLine = { ...buffer, row: lastRow, col: Math.max(0, (buffer.lines[lastRow]?.length ?? 1) - 1) }
    return { start, end: lineEndOffset(endLine), linewise: true }
  }
  const start = Math.min(anchor, cursor)
  const end = Math.max(anchor, cursor)
  return { start, end, linewise: false }
}

const deleteVisualSelection = (state: ConsoleEditorState, yank = true): ConsoleEditorState => {
  if (state.mode !== "visual" || state.visualAnchor === null) return state
  const buffer = normalizeNormal(state.buffer)
  const cursor = offsetOf(buffer)
  const anchor = state.visualAnchor
  if (state.visualLinewise) {
    const anchorRow = bufferAtOffset(buffer.lines, anchor, true).row
    const result = deleteLines(state, Math.min(anchorRow, buffer.row), Math.max(anchorRow, buffer.row), "delete")
    return { ...result, mode: "normal", visualAnchor: null, visualLinewise: false }
  }
  const start = Math.min(anchor, cursor)
  const end = Math.max(anchor, cursor)
  const text = consoleText(buffer)
  const removed = text.slice(start, end + 1)
  if (removed === "") return { ...clearTransient(state), mode: "normal", buffer }
  const nextText = text.slice(0, start) + text.slice(end + 1)
  const lines = nextText.split("\n")
  const nextBuffer = bufferAtOffset(lines, start, true)
  return {
    ...replaceNormal(state, nextBuffer, yank ? { text: removed, linewise: false } : undefined),
    mode: "normal",
    visualAnchor: null,
    visualLinewise: false,
  }
}

const visualSelectionText = (state: ConsoleEditorState): string => {
  const range = consoleEditorSelection(state)
  if (!range) return ""
  const text = consoleText(state.buffer)
  return text.slice(range.start, range.end + (range.linewise ? 0 : 1))
}

const deleteVisualLinesForChange = (state: ConsoleEditorState): ConsoleEditorState => {
  const buffer = normalizeNormal(state.buffer)
  const range = consoleEditorSelection(state)
  if (!range) return state
  if (range.linewise) {
    const anchorRow = state.visualAnchor === null ? buffer.row : bufferAtOffset(buffer.lines, state.visualAnchor, true).row
    const first = Math.min(anchorRow, buffer.row)
    const last = Math.max(anchorRow, buffer.row)
    const removed = buffer.lines.slice(first, last + 1).join("\n")
    /* Changing whole lines leaves one empty replacement line, so following
       text stays on the next line while the user types the new content. */
    const lines = [...buffer.lines.slice(0, first), "", ...buffer.lines.slice(last + 1)]
    const row = clamp(first, 0, lines.length - 1)
    const next = beginInsert(state, normalizeInsert({ lines, row, col: 0 }))
    return { ...next, register: { text: removed, linewise: true } }
  }
  const cursor = offsetOf(buffer)
  const start = Math.min(state.visualAnchor ?? cursor, cursor)
  const end = Math.max(state.visualAnchor ?? cursor, cursor)
  const text = consoleText(buffer)
  const removed = text.slice(start, end + 1)
  const nextText = text.slice(0, start) + text.slice(end + 1)
  const lines = nextText.split("\n")
  const nextBuffer = bufferAtOffset(lines, start, false)
  const next = beginInsert(state, nextBuffer)
  return removed === "" ? next : { ...next, register: { text: removed, linewise: false } }
}

const moveNormal = (state: ConsoleEditorState, motion: string): ConsoleEditorState => {
  const buffer = normalizeNormal(state.buffer)
  const text = consoleText(buffer)
  const offset = offsetOf(buffer)
  const line = currentLine(buffer)
  switch (motion) {
    case "h":
    case "left":
      return withCursor(state, { ...buffer, col: Math.max(0, buffer.col - 1) }, true)
    case "l":
    case "right":
      return withCursor(state, { ...buffer, col: Math.min(Math.max(0, line.length - 1), buffer.col + 1) }, true)
    case "j":
    case "down":
      if (buffer.row >= buffer.lines.length - 1) return { ...clearTransient(state), buffer }
      return withCursor(state, { ...buffer, row: buffer.row + 1 }, true)
    case "k":
    case "up":
      if (buffer.row === 0) return { ...clearTransient(state), buffer }
      return withCursor(state, { ...buffer, row: buffer.row - 1 }, true)
    case "0":
    case "home":
      return withCursor(state, { ...buffer, col: 0 }, true)
    case "^": {
      const col = firstNonBlank(line)
      return withCursor(state, { ...buffer, col }, true)
    }
    case "$":
    case "end":
      return withCursor(state, { ...buffer, col: Math.max(0, line.length - 1) }, true)
    case "w":
    case "W": {
      const next = nextWordStart(text, offset)
      return withCursor(state, bufferAtOffset(buffer.lines, next, true), true)
    }
    case "e":
    case "E": {
      const next = wordEnd(text, offset)
      return withCursor(state, bufferAtOffset(buffer.lines, next, true), true)
    }
    case "b":
    case "B": {
      const next = previousWordStart(text, offset)
      return withCursor(state, bufferAtOffset(buffer.lines, next, true), true)
    }
    case "G": {
      const row = buffer.lines.length - 1
      return withCursor(state, { ...buffer, row, col: 0 }, true)
    }
    case "gg":
      return withCursor(state, { ...buffer, row: 0, col: 0 }, true)
    case "return":
    case "enter":
    case "\r": {
      if (buffer.row >= buffer.lines.length - 1) return { ...clearTransient(state), buffer }
      const nextRow = buffer.row + 1
      return withCursor(state, { ...buffer, row: nextRow, col: firstNonBlank(buffer.lines[nextRow] ?? "") }, true)
    }
    default:
      return state
  }
}

const motionTarget = (state: ConsoleEditorState, key: string): { readonly start: number; readonly end: number } | "linewise" | null => {
  const buffer = normalizeNormal(state.buffer)
  const text = consoleText(buffer)
  const cursor = offsetOf(buffer)
  switch (key) {
    case "w":
    case "W":
      return { start: cursor, end: nextWordStart(text, cursor) }
    case "e":
    case "E":
      return { start: cursor, end: wordEnd(text, cursor) + 1 }
    case "b":
    case "B":
      return { start: previousWordStart(text, cursor), end: cursor }
    case "$":
      return { start: cursor, end: lineEndOffset(buffer) }
    case "0":
      return { start: lineStartOffset(buffer), end: cursor }
    case "j":
    case "down":
      return buffer.row < buffer.lines.length - 1 ? "linewise" : null
    case "k":
    case "up":
      return buffer.row > 0 ? "linewise" : null
    case "G":
      /* `G` always names a linewise range through the last line, including
         when the cursor is already on it (`dG` on a one-line buffer). */
      return "linewise"
    default:
      return null
  }
}

const applyOperator = (
  state: ConsoleEditorState,
  operator: "d" | "c" | "y",
  key: string
): ConsoleEditorState => {
  const buffer = normalizeNormal(state.buffer)
  if (key === operator) {
    if (operator === "y") {
      return {
        ...clearTransient(state),
        register: { text: currentLine(buffer), linewise: true },
      }
    }
    if (operator === "c") return changeLine(state)
    return deleteLines(state, buffer.row, buffer.row, "delete")
  }
  if (operator === "c" && key === "w") {
    const start = offsetOf(buffer)
    const end = wordEnd(consoleText(buffer), start) + 1
    return changeCharwise(state, start, end)
  }
  const target = motionTarget(state, key)
  if (target === null) return { ...clearTransient(state) }
  if (target === "linewise") {
    if (operator === "y") {
      const from = key === "k" || key === "up" ? buffer.row - 1 : buffer.row
      const to = key === "G" ? buffer.lines.length - 1 : buffer.row + 1
      return {
        ...clearTransient(state),
        register: { text: buffer.lines.slice(from, to + 1).join("\n"), linewise: true },
      }
    }
    if (operator === "c") {
      const from = key === "k" || key === "up" ? buffer.row - 1 : buffer.row
      const to = key === "G" ? buffer.lines.length - 1 : buffer.row + 1
      const removed = buffer.lines.slice(from, to + 1).join("\n")
      const remaining = [...buffer.lines.slice(0, from), ...buffer.lines.slice(to + 1)]
      const lines = remaining.length > 0 ? remaining : [""]
      const next = beginInsert(state, normalizeInsert({ lines, row: clamp(from, 0, lines.length - 1), col: 0 }))
      return { ...next, register: { text: removed, linewise: true } }
    }
    const from = key === "k" || key === "up" ? buffer.row - 1 : buffer.row
    const to = key === "G" ? buffer.lines.length - 1 : buffer.row + 1
    return deleteLines(state, from, to, "delete")
  }
  const start = Math.min(target.start, target.end)
  const end = Math.max(target.start, target.end)
  if (start === end) return { ...clearTransient(state) }
  if (operator === "c") return changeCharwise(state, start, end)
  const text = consoleText(buffer)
  const removed = text.slice(start, end)
  if (operator === "y") {
    return {
      ...clearTransient(state),
      register: { text: removed, linewise: false },
    }
  }
  const nextText = text.slice(0, start) + text.slice(end)
  const nextBuffer = bufferAtOffset(nextText.split("\n"), start, true)
  return replaceNormal(state, nextBuffer, removed === "" ? undefined : { text: removed, linewise: false })
}

const changeCharwise = (state: ConsoleEditorState, start: number, end: number): ConsoleEditorState => {
  const buffer = normalizeNormal(state.buffer)
  const text = consoleText(buffer)
  const removed = text.slice(start, end)
  const nextText = text.slice(0, start) + text.slice(end)
  const nextBuffer = bufferAtOffset(nextText.split("\n"), start, false)
  const next = beginInsert(state, nextBuffer)
  return removed === "" ? next : { ...next, register: { text: removed, linewise: false } }
}

const deletePreviousCharInInsert = (state: ConsoleEditorState): ConsoleEditorState =>
  mutateInsert(state, backspaceConsole(state.buffer))

const undo = (state: ConsoleEditorState): ConsoleEditorState => {
  const previous = state.undo[state.undo.length - 1]
  if (previous === undefined) return state
  return {
    ...clearTransient(state),
    buffer: normalizeNormal(previous),
    undo: state.undo.slice(0, -1),
    redo: [...state.redo, state.buffer],
    insertBase: null,
    mode: state.mode === "visual" ? "normal" : state.mode,
  }
}

const redo = (state: ConsoleEditorState): ConsoleEditorState => {
  const next = state.redo[state.redo.length - 1]
  if (next === undefined) return state
  return {
    ...clearTransient(state),
    buffer: normalizeNormal(next),
    undo: [...state.undo, state.buffer],
    redo: state.redo.slice(0, -1),
    insertBase: null,
    mode: state.mode === "visual" ? "normal" : state.mode,
  }
}

const pressInsert = (state: ConsoleEditorState, e: ConsoleEditorKey): ConsoleEditorKeyResult => {
  const name = e.name
  if (name === "\u001b" || name === "Escape" || name === "escape") {
    return { state: toNormal(state), action: NONE }
  }
  if (e.ctrl === true && (name === "u" || name === "U")) {
    const buffer = normalizeInsert(state.buffer)
    const line = currentLine(buffer)
    if (buffer.col === 0) return { state, action: NONE }
    return {
      state: mutateInsert(state, {
        ...buffer,
        lines: buffer.lines.map((value, index) => (index === buffer.row ? line.slice(buffer.col) : value)),
        col: 0,
      }),
      action: NONE,
    }
  }
  if (e.ctrl === true || e.meta === true || e.option === true || e.super === true) {
    return { state, action: NONE }
  }
  if (name === "backspace") return { state: deletePreviousCharInInsert(state), action: NONE }
  if (name === "delete" || name === "del") return { state: mutateInsert(state, deleteConsole(state.buffer)), action: NONE }
  if (name === "left") return { state: withCursor(state, moveConsole(state.buffer, "left"), false), action: NONE }
  if (name === "right") return { state: withCursor(state, moveConsole(state.buffer, "right"), false), action: NONE }
  if (name === "up") return { state: withCursor(state, moveConsole(state.buffer, "up"), false), action: NONE }
  if (name === "down") return { state: withCursor(state, moveConsole(state.buffer, "down"), false), action: NONE }
  if (name === "home") return { state: withCursor(state, moveConsole(state.buffer, "home"), false), action: NONE }
  if (name === "end") return { state: withCursor(state, moveConsole(state.buffer, "end"), false), action: NONE }
  if (name === "return" || name === "enter" || name === "\r") {
    return { state: mutateInsert(state, newlineConsole(state.buffer)), action: NONE }
  }
  if (name === "tab") return { state: mutateInsert(state, insertConsoleText(state.buffer, "  ")), action: NONE }
  const char = resolveTypedChar(e)
  if (char !== null) return { state: mutateInsert(state, insertConsoleText(state.buffer, char)), action: NONE }
  return { state, action: NONE }
}

const pressVisual = (state: ConsoleEditorState, e: ConsoleEditorKey): ConsoleEditorKeyResult => {
  const key = normalModeKey(e)
  if (key === "\u001b" || key === "Escape" || key === "escape") {
    return { state: { ...clearTransient(state), mode: "normal", buffer: normalizeNormal(state.buffer) }, action: NONE }
  }
  if (key === "v" || key === "V") {
    return { state: { ...clearTransient(state), mode: "normal", buffer: normalizeNormal(state.buffer) }, action: NONE }
  }
  if (e.ctrl === true && (key === "r" || key === "R")) return { state: redo(state), action: NONE }
  if (e.ctrl === true) return { state, action: NONE }
  if (key === "d" || key === "x") {
    const next = deleteVisualSelection(state, true)
    return { state: next, action: NONE }
  }
  if (key === "y") {
    const text = visualSelectionText(state)
    return {
      state: {
        ...clearTransient(state),
        mode: "normal",
        buffer: normalizeNormal(state.buffer),
        register: text === "" ? state.register : { text, linewise: state.visualLinewise },
      },
      action: NONE,
    }
  }
  if (key === "c" || key === "s") {
    return { state: deleteVisualLinesForChange(state), action: NONE }
  }
  if (key === "o") {
    if (state.visualAnchor === null) return { state, action: NONE }
    const buffer = normalizeNormal(state.buffer)
    const cursor = offsetOf(buffer)
    const anchor = bufferAtOffset(buffer.lines, state.visualAnchor, true)
    return {
      state: {
        ...state,
        buffer: { ...buffer, row: anchor.row, col: anchor.col },
        visualAnchor: cursor,
      },
      action: NONE,
    }
  }
  if (key === "g") {
    if (state.pending === "g") {
      const buffer = state.buffer
      return {
        state: {
          ...state,
          pending: "",
          buffer: normalizeNormal({ ...buffer, row: 0, col: 0 }),
        },
        action: NONE,
      }
    }
    return { state: { ...state, pending: "g" }, action: NONE }
  }
  const motions = new Set(["h", "j", "k", "l", "w", "b", "e", "W", "B", "E", "0", "$", "^", "G", "left", "right", "up", "down", "home", "end", "return", "enter", "\r"])
  if (state.pending === "g") return { state: clearTransient(state), action: NONE }
  if (motions.has(key)) {
    const next = moveNormal({ ...state, pending: "" }, key)
    return {
      state: {
        ...next,
        mode: "visual",
        visualAnchor: state.visualAnchor,
        visualLinewise: state.visualLinewise,
      },
      action: NONE,
    }
  }
  return { state, action: NONE }
}

const pressNormal = (state: ConsoleEditorState, e: ConsoleEditorKey): ConsoleEditorKeyResult => {
  const key = normalModeKey(e)
  if (key === "\u001b" || key === "Escape" || key === "escape") {
    if (state.pending !== "") return { state: clearTransient(state), action: NONE }
    return { state, action: { _tag: "close" } }
  }
  if (state.pending === "g") {
    if (key === "g") return { state: moveNormal({ ...state, pending: "" }, "gg"), action: NONE }
    return { state: clearTransient(state), action: NONE }
  }
  if (state.pending === "d" || state.pending === "c" || state.pending === "y") {
    return { state: applyOperator({ ...state, pending: "" }, state.pending, key), action: NONE }
  }
  if (e.ctrl === true && (key === "r" || key === "R")) return { state: redo(state), action: NONE }
  if (e.ctrl === true) return { state, action: NONE }

  if (key === "i") return { state: enterInsertAt(state, normalizeNormal(state.buffer).col), action: NONE }
  if (key === "a") {
    const buffer = normalizeNormal(state.buffer)
    const line = currentLine(buffer)
    return { state: enterInsertAt(state, line.length === 0 ? 0 : Math.min(line.length, buffer.col + 1)), action: NONE }
  }
  if (key === "I") return { state: enterInsertAt(state, firstNonBlank(currentLine(normalizeNormal(state.buffer)))), action: NONE }
  if (key === "A") return { state: enterInsertAt(state, currentLine(normalizeNormal(state.buffer)).length), action: NONE }
  if (key === "o" || key === "O") {
    const buffer = normalizeNormal(state.buffer)
    const at = key === "o" ? buffer.row + 1 : buffer.row
    const lines = [...buffer.lines]
    lines.splice(at, 0, "")
    return { state: beginInsert(state, { lines, row: at, col: 0 }), action: NONE }
  }
  if (key === "v" || key === "V") {
    const buffer = normalizeNormal(state.buffer)
    const offset = offsetOf(buffer)
    return {
      state: {
        ...clearTransient(state),
        mode: "visual",
        buffer,
        visualAnchor: offset,
        visualLinewise: key === "V",
      },
      action: NONE,
    }
  }
  if (key === "g") return { state: { ...state, pending: "g" }, action: NONE }
  if (key === "d" || key === "c" || key === "y") return { state: { ...state, pending: key }, action: NONE }
  if (key === "D") return { state: deleteToLineEnd(state), action: NONE }
  if (key === "C") {
    const buffer = normalizeNormal(state.buffer)
    const line = currentLine(buffer)
    const removed = line.slice(buffer.col)
    const nextLines = buffer.lines.map((value, index) => (index === buffer.row ? line.slice(0, buffer.col) : value))
    const next = beginInsert(state, { lines: nextLines, row: buffer.row, col: buffer.col })
    return { state: removed === "" ? next : { ...next, register: { text: removed, linewise: false } }, action: NONE }
  }
  if (key === "x") return { state: deleteCharAtCursor(state), action: NONE }
  if (key === "X") return { state: deleteBeforeCursor(state), action: NONE }
  if (key === "s") {
    const buffer = normalizeNormal(state.buffer)
    const line = currentLine(buffer)
    const removed = line[buffer.col] ?? ""
    const nextLines = buffer.lines.map((value, index) =>
      index === buffer.row ? line.slice(0, buffer.col) + line.slice(buffer.col + 1) : value
    )
    const next = beginInsert(state, { lines: nextLines, row: buffer.row, col: buffer.col })
    return { state: removed === "" ? next : { ...next, register: { text: removed, linewise: false } }, action: NONE }
  }
  if (key === "S") return { state: changeLine(state), action: NONE }
  if (key === "p" || key === "P") {
    if (state.register !== null) return { state: pasteRegister(state, state.register, key === "p"), action: NONE }
    return { state, action: { _tag: "paste-clipboard-pending", after: key === "p" } }
  }
  if (key === "u") return { state: undo(state), action: NONE }
  if (key === "backspace") return { state: moveNormal(state, "left"), action: NONE }
  if (key === "delete") return { state: deleteCharAtCursor(state), action: NONE }
  const motions = new Set(["h", "j", "k", "l", "w", "b", "e", "W", "B", "E", "0", "$", "^", "G", "left", "right", "up", "down", "home", "end", "return", "enter", "\r"])
  if (motions.has(key)) return { state: moveNormal(state, key), action: NONE }
  return { state, action: NONE }
}

/**
 * Process one keyboard event in the SQL console.
 *
 * Chords that leave the buffer (`Ctrl+Enter`, `Ctrl+E`, `Ctrl+V`, history)
 * are reported as actions so the screen can own effects; `Esc` is context
 * sensitive: INSERT/VISUAL → NORMAL, NORMAL → close.
 */
export const pressConsoleEditorKey = (
  state: ConsoleEditorState,
  e: ConsoleEditorKey
): ConsoleEditorKeyResult => {
  const name = e.name
  const enter = name === "return" || name === "enter" || name === "\r" || name === "kpenter"
  if (
    (enter && (e.ctrl === true || e.meta === true)) ||
    name === "linefeed" ||
    (e.ctrl === true && (name === "j" || name === "J"))
  ) {
    return { state, action: { _tag: "run" } }
  }
  if (e.ctrl === true && (name === "e" || name === "E")) return { state, action: { _tag: "external-editor" } }
  if (e.ctrl === true && (name === "v" || name === "V")) return { state, action: { _tag: "paste-clipboard" } }
  if (e.ctrl === true && (name === "p" || name === "P" || name === "up")) {
    return { state, action: { _tag: "history", direction: -1 } }
  }
  if (e.ctrl === true && (name === "n" || name === "N" || name === "down")) {
    return { state, action: { _tag: "history", direction: 1 } }
  }
  if (state.mode === "insert") return pressInsert(state, e)
  if (state.mode === "visual") return pressVisual(state, e)
  return pressNormal(state, e)
}
