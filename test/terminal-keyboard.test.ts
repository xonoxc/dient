import { describe, expect, test } from "bun:test"
import { enableEnhancedKeyboard, KITTY_KEYBOARD_FLAGS } from "@/terminal-keyboard"

describe("terminal keyboard enhancement", () => {
  test("requests disambiguation and alternate keys from capable terminals", () => {
    const calls: Array<number | undefined> = []
    enableEnhancedKeyboard({
      enableKittyKeyboard: flags => {
        calls.push(flags)
      },
    })
    expect(calls).toEqual([KITTY_KEYBOARD_FLAGS])
    expect(KITTY_KEYBOARD_FLAGS).toBe(0b101)
  })

  test("does nothing on renderers without Kitty keyboard support", () => {
    expect(() => enableEnhancedKeyboard({})).not.toThrow()
  })
})
