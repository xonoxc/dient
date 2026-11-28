/**
 * SQL console buffer transitions: typing, pasting, newlines, backspace, and
 * cursor movement, including the joins that happen at line edges.
 */
import { describe, expect, test } from "bun:test"
import {
  EMPTY_CONSOLE,
  backspaceConsole,
  consoleDisplayLines,
  consoleFromText,
  consoleIsBlank,
  consoleText,
  currentLine,
  deleteConsole,
  insertConsoleText,
  moveConsole,
  newlineConsole,
} from "@/query/console"

describe("console text", () => {
  test("an empty console is one blank line with the cursor at 0", () => {
    expect(EMPTY_CONSOLE).toEqual({ lines: [""], row: 0, col: 0 })
    expect(consoleIsBlank(EMPTY_CONSOLE)).toBe(true)
    expect(consoleIsBlank(consoleFromText("  \n\t"))).toBe(true)
    expect(consoleIsBlank(consoleFromText("select 1"))).toBe(false)
  })

  test("starts at the end of seeded text and normalizes CRLF", () => {
    const state = consoleFromText("select 1\r\nfrom t")
    expect(state).toEqual({ lines: ["select 1", "from t"], row: 1, col: 6 })
    expect(consoleText(state)).toBe("select 1\nfrom t")
  })
})

describe("insertConsoleText", () => {
  test("inserts at the cursor, not at the end", () => {
    const state = moveConsole(consoleFromText("select 1"), "home")
    const next = insertConsoleText(state, "explain ")
    expect(consoleText(next)).toBe("explain select 1")
    expect(next.col).toBe(8)
  })

  test("pasted newlines split the line at the cursor", () => {
    const next = insertConsoleText({ lines: ["select 1"], row: 0, col: 3 }, "a\nb\nc")
    expect(consoleText(next)).toBe("sela\nb\ncect 1")
    expect(next.row).toBe(2)
    expect(next.col).toBe(1)
  })
})

describe("newline and backspace", () => {
  test("newline splits at the cursor", () => {
    const next = newlineConsole({ lines: ["select 1"], row: 0, col: 6 })
    expect(consoleText(next)).toBe("select\n 1")
    expect(next).toEqual({ lines: ["select", " 1"], row: 1, col: 0 })
  })

  test("backspace at column 0 joins with the previous line", () => {
    const state = consoleFromText("select 1\nfrom t")
    const start = moveConsole(state, "home")
    const next = backspaceConsole(start)
    expect(consoleText(next)).toBe("select 1from t")
    expect(next).toEqual({ lines: ["select 1from t"], row: 0, col: 8 })
  })

  test("backspace at the very start is a no-op", () => {
    expect(backspaceConsole(EMPTY_CONSOLE)).toBe(EMPTY_CONSOLE)
  })

  test("deleting at end of line joins the next line", () => {
    const state = { lines: ["select", " 1"], row: 0, col: 6 }
    const next = deleteConsole(state)
    expect(consoleText(next)).toBe("select 1")
    expect(next).toEqual({ lines: ["select 1"], row: 0, col: 6 })
  })

  test("deleting at the very end is a no-op", () => {
    const state = consoleFromText("select")
    expect(deleteConsole(state)).toBe(state)
  })
})

describe("cursor movement", () => {
  test("left and right cross line boundaries", () => {
    const state = moveConsole(consoleFromText("ab\ncd"), "home")
    expect(moveConsole(state, "left")).toEqual({ lines: ["ab", "cd"], row: 0, col: 2 })
    const atEnd = moveConsole(consoleFromText("ab\ncd"), "home")
    expect(moveConsole({ ...atEnd, row: 0, col: 2 }, "right")).toEqual({ lines: ["ab", "cd"], row: 1, col: 0 })
  })

  test("up and down clamp the column to the shorter line", () => {
    const state = consoleFromText("abcdef\nxy")
    expect(moveConsole(state, "up")).toEqual({ lines: ["abcdef", "xy"], row: 0, col: 2 })
    const short = { lines: ["abcdef", "xy"], row: 0, col: 5 }
    expect(moveConsole(short, "down")).toEqual({ lines: ["abcdef", "xy"], row: 1, col: 2 })
  })

  test("home and end stay on the current line", () => {
    const state = { lines: ["abc", "de"], row: 1, col: 1 }
    expect(moveConsole(state, "home")).toEqual({ lines: ["abc", "de"], row: 1, col: 0 })
    expect(moveConsole(state, "end")).toEqual({ lines: ["abc", "de"], row: 1, col: 2 })
  })

  test("up on the first line and down on the last are no-ops", () => {
    const state = { lines: ["abc", "de"], row: 0, col: 1 }
    expect(moveConsole(state, "up")).toBe(state)
    const last = { lines: ["abc", "de"], row: 1, col: 1 }
    expect(moveConsole(last, "down")).toBe(last)
  })
})

describe("rendering", () => {
  test("the cursor column is marked on its own line only", () => {
    const state = { lines: ["ab", "cd"], row: 0, col: 1 }
    expect(consoleDisplayLines(state)).toEqual(["a▏b", "cd"])
    expect(currentLine(state)).toBe("ab")
  })
})
