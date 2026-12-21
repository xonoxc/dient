/**
 * Progressive terminal keyboard enhancement.
 *
 * OpenTUI can parse the Kitty keyboard protocol but does not send the enable
 * sequence on its own. Without it, terminals collapse Ctrl+Enter into plain
 * Enter and delay a lone Esc to distinguish it from an escape sequence. We
 * request the same flags OpenTUI's default Kitty configuration describes:
 * disambiguate escape codes and report alternate (shifted/base) keys.
 *
 * Terminals that do not implement the protocol ignore `CSI > 5 u`; the console
 * still runs on Ctrl+J/Alt+Enter and closes on Esc there.
 */
export const KITTY_KEYBOARD_FLAGS = 0b1 | 0b100

export interface KittyKeyboardCapable {
  readonly enableKittyKeyboard?: (flags?: number) => void
}

export const enableEnhancedKeyboard = (renderer: KittyKeyboardCapable): void => {
  renderer.enableKittyKeyboard?.(KITTY_KEYBOARD_FLAGS)
}
