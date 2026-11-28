/**
 * Multi-line SQL console buffer.
 *
 * The explorer renders it as a simple line list and claims text input while it
 * is open, so all editing is a pure state transition here: insert, newline,
 * backspace, and cursor movement. Keeping it out of the component makes every
 * edge (joining lines, clamping columns, pasting text with newlines) testable
 * without a terminal.
 */

export interface ConsoleState {
  readonly lines: ReadonlyArray<string>
  /** Zero-based line index. */
  readonly row: number
  /** Zero-based character index within `lines[row]`. */
  readonly col: number
}

export const EMPTY_CONSOLE: ConsoleState = { lines: [""], row: 0, col: 0 }

/** Seed a console, placing the cursor at the end of the text. */
export const consoleFromText = (text: string): ConsoleState => {
  const lines = text.replace(/\r\n/g, "\n").split("\n")
  const row = lines.length - 1
  return { lines, row, col: lines[row]!.length }
}

export const consoleText = (state: ConsoleState): string => state.lines.join("\n")

export const consoleIsBlank = (state: ConsoleState): boolean => consoleText(state).trim() === ""

/** The line the cursor is on (state is always clamped, so this is safe). */
export const currentLine = (state: ConsoleState): string => state.lines[state.row] ?? ""

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)

export const insertConsoleText = (state: ConsoleState, text: string): ConsoleState => {
  if (text === "") return state
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  const line = currentLine(state)
  const head = line.slice(0, state.col)
  const tail = line.slice(state.col)
  const inserted = normalized.split("\n")
  if (inserted.length === 1) {
    const next = head + inserted[0]! + tail
    return {
      lines: state.lines.map((value, index) => (index === state.row ? next : value)),
      row: state.row,
      col: state.col + inserted[0]!.length,
    }
  }
  const merged = [head + inserted[0]!, ...inserted.slice(1, -1), inserted[inserted.length - 1]! + tail]
  return {
    lines: [...state.lines.slice(0, state.row), ...merged, ...state.lines.slice(state.row + 1)],
    row: state.row + inserted.length - 1,
    col: inserted[inserted.length - 1]!.length,
  }
}

export const newlineConsole = (state: ConsoleState): ConsoleState => insertConsoleText(state, "\n")

/** Delete the character before the cursor, joining lines when at column 0. */
export const backspaceConsole = (state: ConsoleState): ConsoleState => {
  const line = currentLine(state)
  if (state.col > 0) {
    return {
      lines: state.lines.map((value, index) =>
        index === state.row ? line.slice(0, state.col - 1) + line.slice(state.col) : value
      ),
      row: state.row,
      col: state.col - 1,
    }
  }
  if (state.row === 0) return state
  const previous = state.lines[state.row - 1]!
  const joined = previous + line
  return {
    lines: [...state.lines.slice(0, state.row - 1), joined, ...state.lines.slice(state.row + 1)],
    row: state.row - 1,
    col: previous.length,
  }
}

/** Delete the character under the cursor, joining lines at end of line. */
export const deleteConsole = (state: ConsoleState): ConsoleState => {
  const line = currentLine(state)
  if (state.col < line.length) {
    return {
      lines: state.lines.map((value, index) =>
        index === state.row ? line.slice(0, state.col) + line.slice(state.col + 1) : value
      ),
      row: state.row,
      col: state.col,
    }
  }
  if (state.row >= state.lines.length - 1) return state
  const next = state.lines[state.row + 1]!
  return {
    lines: [...state.lines.slice(0, state.row), line + next, ...state.lines.slice(state.row + 2)],
    row: state.row,
    col: state.col,
  }
}

export type ConsoleMove = "left" | "right" | "up" | "down" | "home" | "end"

export const moveConsole = (state: ConsoleState, move: ConsoleMove): ConsoleState => {
  switch (move) {
    case "left":
      if (state.col > 0) return { ...state, col: state.col - 1 }
      if (state.row === 0) return state
      return { ...state, row: state.row - 1, col: state.lines[state.row - 1]!.length }
    case "right":
      if (state.col < currentLine(state).length) return { ...state, col: state.col + 1 }
      if (state.row >= state.lines.length - 1) return state
      return { ...state, row: state.row + 1, col: 0 }
    case "up":
      return state.row === 0 ? state : { ...state, row: state.row - 1, col: clamp(state.col, 0, state.lines[state.row - 1]!.length) }
    case "down":
      return state.row >= state.lines.length - 1
        ? state
        : { ...state, row: state.row + 1, col: clamp(state.col, 0, state.lines[state.row + 1]!.length) }
    case "home":
      return { ...state, col: 0 }
    case "end":
      return { ...state, col: currentLine(state).length }
  }
}

/** Lines split for rendering, with the cursor column shown as a pipe. */
export const consoleDisplayLines = (state: ConsoleState): ReadonlyArray<string> =>
  state.lines.map((line, index) => {
    if (index !== state.row) return line
    return line.slice(0, state.col) + "▏" + line.slice(state.col)
  })

/** Keywords that only read. Anything else is refused on a read-only connection. */
const READ_ONLY_KEYWORDS = new Set(["select", "show", "explain", "describe", "desc", "with", "pragma", "values", "table"])

/**
 * Conservative read-only check for the console. It looks past leading comments
 * and `WITH` clauses at the first real keyword; a write hidden behind `WITH`
 * (`WITH x AS (DELETE ...)`) is still a write, so any data-modifying keyword
 * anywhere in the statement is treated as a write.
 */
export const isReadOnlySql = (sql: string): boolean => {
  const withoutComments = sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .trim()
  if (withoutComments === "") return true

  const first = withoutComments.match(/^[A-Za-z]+/)?.[0]?.toLowerCase()
  if (!first || !READ_ONLY_KEYWORDS.has(first)) return false

  /* `WITH ... INSERT/UPDATE/DELETE` and `EXPLAIN ANALYZE` on a write are not
     read-only, even though the leading keyword is. */
  return !/\b(insert|update|delete|merge|drop|alter|create|truncate|grant|revoke|copy|call|replace)\b/i.test(
    withoutComments
  )
}
