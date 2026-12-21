/**
 * Modal SQL console editing: INSERT typing, NORMAL motions/operators, VISUAL
 * selections, registers/paste, undo/redo, and the screen-level action chords.
 */
import { describe, expect, test } from "bun:test"
import {
  commitConsoleEditor,
  consoleEditorFromText,
  consoleEditorSelection,
  consoleEditorText,
  pasteConsoleEditorText,
  pressConsoleEditorKey,
  replaceConsoleEditorText,
  type ConsoleEditorKey,
  type ConsoleEditorState,
} from "@/query/console-editor"

const key = (name: string, mods: Partial<ConsoleEditorKey> = {}): ConsoleEditorKey => ({ name, ...mods })

const press = (state: ConsoleEditorState, ...keys: Array<string | ConsoleEditorKey>) => {
  let current = state
  for (const item of keys) {
    current = pressConsoleEditorKey(current, typeof item === "string" ? key(item) : item).state
  }
  return current
}

const type = (state: ConsoleEditorState, text: string) =>
  press(state, ...[...text].map(char => key(char === " " ? "space" : char)))

const actionOf = (state: ConsoleEditorState, e: ConsoleEditorKey) => pressConsoleEditorKey(state, e).action

describe("INSERT and NORMAL modes", () => {
  test("typing starts in INSERT and Esc enters NORMAL at the last character", () => {
    const typed = type(consoleEditorFromText(""), "select 1")
    expect(typed.mode).toBe("insert")
    expect(consoleEditorText(typed)).toBe("select 1")
    const normal = press(typed, key("Escape"))
    expect(normal.mode).toBe("normal")
    expect(normal.buffer).toEqual({ lines: ["select 1"], row: 0, col: 7 })
  })

  test("NORMAL Esc closes only when there is no pending prefix", () => {
    const state = consoleEditorFromText("select 1", "normal")
    expect(actionOf(state, key("Escape"))).toEqual({ _tag: "close" })
    expect(actionOf(press(state, "g"), key("Escape"))).toEqual({ _tag: "none" })
    expect(press(state, "g", key("Escape")).mode).toBe("normal")
  })

  test("INSERT typing is one undo step; Esc then u restores the prior text", () => {
    const typed = type(consoleEditorFromText(""), "select 1")
    const normal = press(typed, key("Escape"))
    const undone = press(normal, "u")
    expect(consoleEditorText(undone)).toBe("")
    const redone = press(undone, key("r", { ctrl: true }))
    expect(consoleEditorText(redone)).toBe("select 1")
  })

  test("i/a/I/A enter INSERT at the right columns", () => {
    const base = consoleEditorFromText("  select", "normal")
    expect(consoleEditorText(type(press(base, "I"), "x"))).toBe("  xselect")
    expect(consoleEditorText(type(press(base, "A"), "x"))).toBe("  selectx")
    const at = press(base, "0", "i")
    expect(consoleEditorText(type(at, "x"))).toBe("x  select")
    const after = press(base, "0", "a")
    expect(consoleEditorText(type(after, "x"))).toBe(" x select")
  })

  test("o and O open lines and join INSERT typing into the line undo", () => {
    const base = consoleEditorFromText("select", "normal")
    const below = type(press(base, "o"), "from t")
    expect(consoleEditorText(below)).toBe("select\nfrom t")
    expect(consoleEditorText(press(press(below, key("Escape")), "u"))).toBe("select")
    const above = type(press(base, "O"), "with x as (")
    expect(consoleEditorText(above)).toBe("with x as (\nselect")
  })
})

describe("NORMAL motions and operators", () => {
  test("gg and G move across lines, w/b/e move by words", () => {
    const state = consoleEditorFromText("one two\nthree four", "normal")
    expect(press(state, "g", "g").buffer).toMatchObject({ row: 0, col: 0 })
    expect(press(state, "G").buffer.row).toBe(1)
    const moving = press(consoleEditorFromText("select name from users", "normal"), "w")
    expect(moving.buffer.col).toBe(7)
    expect(press(moving, "e").buffer.col).toBe(10)
    expect(press(moving, "b").buffer.col).toBe(0)
  })

  test("dd deletes a line into the register and p/P paste it around the cursor", () => {
    const base = consoleEditorFromText("one\ntwo\nthree", "normal")
    const deleted = press(base, "d", "d")
    expect(consoleEditorText(deleted)).toBe("two\nthree")
    expect(deleted.register).toEqual({ text: "one", linewise: true })
    const pastedAfter = press(deleted, "p")
    expect(consoleEditorText(pastedAfter)).toBe("two\none\nthree")
    const pastedBefore = press(deleted, "P")
    expect(consoleEditorText(pastedBefore)).toBe("one\ntwo\nthree")
  })

  test("dG from the top removes every line, even in a one-line buffer", () => {
    expect(consoleEditorText(press(consoleEditorFromText("only", "normal"), "d", "G"))).toBe("")
    expect(consoleEditorText(press(consoleEditorFromText("one\ntwo\nthree", "normal"), "g", "g", "d", "G"))).toBe("")
  })

  test("dw/de/d$/db delete the expected ranges and x/X/s/S edit characters/lines", () => {
    const base = consoleEditorFromText("select name from users", "normal")
    expect(consoleEditorText(press(base, "w", "d", "w"))).toBe("select from users")
    expect(consoleEditorText(press(base, "w", "d", "e"))).toBe("select  from users")
    expect(consoleEditorText(press(base, "0", "d", "$"))).toBe("")
    expect(consoleEditorText(press(base, "x"))).toBe("elect name from users")
    expect(consoleEditorText(press(base, "$", "X"))).toBe("select name from uses")
    expect(consoleEditorText(type(press(base, "w", "s"), "email"))).toBe("select emailame from users")
    expect(consoleEditorText(type(press(base, "0", "S"), "select id"))).toBe("select id")
  })

  test("cw and cc enter INSERT with the deleted text in the register", () => {
    const base = consoleEditorFromText("select name from users", "normal")
    const cw = press(base, "w", "c", "w")
    expect(cw.mode).toBe("insert")
    expect(cw.register).toEqual({ text: "name", linewise: false })
    expect(consoleEditorText(type(cw, "email"))).toBe("select email from users")
    const cc = press(consoleEditorFromText("first\nsecond", "normal"), "c", "c")
    expect(cc.mode).toBe("insert")
    expect(cc.register).toEqual({ text: "first", linewise: false })
    expect(consoleEditorText(type(cc, "changed"))).toBe("changed\nsecond")
  })

  test("yy and yw yank without changing text; p pastes the register", () => {
    const base = consoleEditorFromText("one two\nthree", "normal")
    const yy = press(base, "y", "y")
    expect(consoleEditorText(yy)).toBe("one two\nthree")
    expect(yy.register).toEqual({ text: "one two", linewise: true })
    const yw = press(base, "y", "w")
    expect(yw.register).toEqual({ text: "one ", linewise: false })
    expect(consoleEditorText(press(yw, "0", "p"))).toBe("oone ne two\nthree")
  })

  test("u and Ctrl+R undo/redo whole NORMAL edits", () => {
    const base = consoleEditorFromText("first\nsecond", "normal")
    const deleted = press(base, "d", "d")
    expect(consoleEditorText(deleted)).toBe("second")
    const undone = press(deleted, "u")
    expect(consoleEditorText(undone)).toBe("first\nsecond")
    expect(consoleEditorText(press(undone, key("r", { ctrl: true })))).toBe("second")
  })
})

describe("VISUAL selections", () => {
  test("v selects characters, d deletes and y yanks", () => {
    const base = consoleEditorFromText("select name", "normal")
    const selected = press(base, "v", "l", "l")
    expect(selected.mode).toBe("visual")
    expect(consoleEditorSelection(selected)).toEqual({ start: 0, end: 2, linewise: false })
    const deleted = press(selected, "d")
    expect(deleted.mode).toBe("normal")
    expect(consoleEditorText(deleted)).toBe("ect name")
    expect(deleted.register).toEqual({ text: "sel", linewise: false })
    const yanked = press(selected, "y")
    expect(yanked.mode).toBe("normal")
    expect(yanked.register).toEqual({ text: "sel", linewise: false })
  })

  test("V selects lines; y yanks them linewise and c changes them", () => {
    const base = consoleEditorFromText("one\ntwo\nthree", "normal")
    const selected = press(base, "V", "j")
    expect(consoleEditorSelection(selected)).toEqual({ start: 0, end: 7, linewise: true })
    const yanked = press(selected, "y")
    expect(yanked.register).toEqual({ text: "one\ntwo", linewise: true })
    const changed = press(selected, "c")
    expect(changed.mode).toBe("insert")
    expect(changed.register).toEqual({ text: "one\ntwo", linewise: true })
    expect(consoleEditorText(type(changed, "new"))).toBe("new\nthree")
  })

  test("o swaps ends and o moves the visual cursor", () => {
    const base = consoleEditorFromText("abcd", "normal")
    const moved = press(base, "v", "l", "l", "o")
    expect(moved.buffer.col).toBe(0)
    const swapped = press(base, "v", "l", "l", "o", "o")
    expect(swapped.buffer.col).toBe(2)
  })

  test("pasting replaces a VISUAL selection", () => {
    const base = consoleEditorFromText("select name", "normal")
    const selected = press(base, "v", "l", "l")
    const pasted = pasteConsoleEditorText(selected, "id")
    expect(pasted.mode).toBe("normal")
    expect(consoleEditorText(pasted)).toBe("idect name")
  })
})

describe("paste, replace, and action chords", () => {
  test("clipboard paste inserts at the cursor in INSERT and after the cursor in NORMAL", () => {
    const insert = pasteConsoleEditorText(consoleEditorFromText("select ", "insert"), "id from users")
    expect(consoleEditorText(insert)).toBe("select id from users")
    const normal = pasteConsoleEditorText(consoleEditorFromText("ac", "normal"), "b", { after: true })
    expect(consoleEditorText(normal)).toBe("abc")
    const before = pasteConsoleEditorText(consoleEditorFromText("ac", "normal"), "b", { after: false })
    expect(consoleEditorText(before)).toBe("bac")
  })

  test("replaceConsoleEditorText records undo and switches modes", () => {
    const base = consoleEditorFromText("old", "normal")
    const replaced = replaceConsoleEditorText(base, "from history", "insert")
    expect(replaced.mode).toBe("insert")
    expect(consoleEditorText(replaced)).toBe("from history")
    expect(consoleEditorText(press(replaced, key("Escape"), "u"))).toBe("old")
  })

  test("screen chords are reported as actions regardless of mode", () => {
    const insert = consoleEditorFromText("select 1", "insert")
    expect(actionOf(insert, key("return", { ctrl: true }))).toEqual({ _tag: "run" })
    expect(actionOf(insert, key("j", { ctrl: true }))).toEqual({ _tag: "run" })
    expect(actionOf(insert, key("e", { ctrl: true }))).toEqual({ _tag: "external-editor" })
    expect(actionOf(insert, key("v", { ctrl: true }))).toEqual({ _tag: "paste-clipboard" })
    expect(actionOf(insert, key("p", { ctrl: true }))).toEqual({ _tag: "history", direction: -1 })
    expect(actionOf(insert, key("n", { ctrl: true }))).toEqual({ _tag: "history", direction: 1 })
  })

  test("normal p with no register asks the screen to paste the system clipboard", () => {
    const state = consoleEditorFromText("select 1", "normal")
    expect(actionOf(state, key("p"))).toEqual({ _tag: "paste-clipboard-pending", after: true })
    expect(actionOf(state, key("P"))).toEqual({ _tag: "paste-clipboard-pending", after: false })
  })

  test("commitConsoleEditor closes the INSERT undo group", () => {
    const typed = type(consoleEditorFromText(""), "select")
    const committed = commitConsoleEditor(typed)
    expect(committed.insertBase).toBeNull()
    expect(committed.undo).toHaveLength(1)
    expect(consoleEditorText(press(committed, key("Escape"), "u"))).toBe("")
  })
})
