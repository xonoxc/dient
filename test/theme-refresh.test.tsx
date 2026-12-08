/**
 * Live terminal-palette refresh.
 *
 * A multiplexer keeps the app alive when a client detaches, so the palette
 * baked at boot can belong to the previous client. These tests drive the same
 * renderer events OpenTUI emits after a re-probe and assert the whole tree
 * repaints with the new colors.
 */
import { describe, expect, test } from "bun:test"
import App from "@/app"
import { makeTheme } from "@/theme"
import { renderApp } from "@test/support/render-ui"
import { freshConfigFile, freshSqliteDataFile, resolveTestServices, seedProject } from "@test/support/services-fixture"

/* Sixteen grayscale slots with a distinctive bright blue at accent (12). */
const customPalette = Array.from(
  { length: 16 },
  (_, i) => `#${i.toString(16).padStart(2, "0")}${i.toString(16).padStart(2, "0")}${i.toString(16).padStart(2, "0")}`
)
const nextPalette = [...customPalette.slice(0, 12), "#1e66f5", ...customPalette.slice(13)]
const terminalColors = {
  palette: nextPalette,
  defaultForeground: "#fefefe",
  defaultBackground: "#010203",
  cursorColor: null,
  mouseForeground: null,
  mouseBackground: null,
  tekForeground: null,
  tekBackground: null,
  highlightBackground: null,
  highlightForeground: null,
}

const modeSpanColor = (setup: Awaited<ReturnType<typeof renderApp>>) => {
  const span = setup
    .captureSpans()
    .lines.flatMap(line => line.spans)
    .find(candidate => candidate.text.includes("NORMAL"))
  return span?.fg.toInts()
}

describe("live terminal palette", () => {
  test("a palette event rebuilds the theme from the new terminal colors", async () => {
    const services = await resolveTestServices(freshConfigFile())
    await seedProject(services.store, {
      name: "demo",
      database: "main",
      engine: "sqlite",
      filename: freshSqliteDataFile(),
    })
    const setup = await renderApp(<App theme={makeTheme("dark")} services={services.services} />)
    try {
      await setup.waitForFrame(frame => frame.includes("NORMAL"))
      expect(modeSpanColor(setup)).toEqual(makeTheme("dark").colors.accent.toInts())

      setup.renderer.emit("palette", terminalColors)

      const expected = makeTheme("dark", {
        palette: nextPalette,
        defaultForeground: terminalColors.defaultForeground,
        defaultBackground: terminalColors.defaultBackground,
      }).colors.accent.toInts()

      let repainted = false
      for (let attempt = 0; attempt < 50; attempt++) {
        if (JSON.stringify(modeSpanColor(setup)) === JSON.stringify(expected)) {
          repainted = true
          break
        }
        await setup.renderOnce()
        await setup.waitForVisualIdle().catch(() => {})
        await Bun.sleep(10)
      }
      expect(repainted).toBe(true)
    } finally {
      setup.renderer.destroy()
    }
  })
})
