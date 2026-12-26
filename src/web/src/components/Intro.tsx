import { useCallback, useEffect, useRef, useState } from "react"

const LOGO = [
  "#####  # ###### #    # #####",
  "#    # # #      ##   #   #",
  "#    # # #####  # #  #   #",
  "#    # # #      #  # #   #",
  "#    # # #      #   ##   #",
  "#####  # ###### #    #   #",
].join("\n")

const LINES: Array<{ status: "ok" | "run"; label: string; value: string }> = [
  { status: "ok", label: "drivers", value: "postgres · mysql · sqlite" },
  { status: "ok", label: "keymap", value: "vim · fuzzy finder" },
  { status: "ok", label: "workspace", value: "redis · rabbitmq" },
  { status: "run", label: "mounting", value: "~/projects" },
  { status: "ok", label: "ready", value: "keyboard first" },
]

const STORAGE_KEY = "dient:intro"

type Phase = "run" | "exit" | "done"

function wasPlayed() {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === "1"
  } catch {
    return false
  }
}

function remember() {
  try {
    sessionStorage.setItem(STORAGE_KEY, "1")
  } catch {
    // Storage can be unavailable; the intro simply plays again next visit.
  }
}

/**
 * A short boot sequence that plays once per session. It is decorative: any key
 * or click dismisses it, and reduced-motion visitors skip it entirely.
 */
export function Intro() {
  const [phase, setPhase] = useState<Phase>(() => {
    if (typeof window === "undefined") return "done"
    return wasPlayed() || window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "done" : "run"
  })
  const timers = useRef<number[]>([])
  const finished = useRef(phase === "done")

  const dismiss = useCallback(() => {
    if (finished.current) return
    finished.current = true
    timers.current.forEach(window.clearTimeout)
    timers.current = []
    remember()
    setPhase("done")
  }, [])

  useEffect(() => {
    if (finished.current) return

    const exit = window.setTimeout(() => {
      if (!finished.current) setPhase("exit")
    }, 2860)
    const end = window.setTimeout(dismiss, 3420)
    timers.current = [exit, end]

    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      event.preventDefault()
      dismiss()
    }
    window.addEventListener("keydown", onKey)

    return () => {
      window.removeEventListener("keydown", onKey)
      timers.current.forEach(window.clearTimeout)
      timers.current = []
    }
  }, [dismiss])

  useEffect(() => {
    if (phase === "done") return
    const root = document.documentElement
    const previous = root.style.overflow
    root.style.overflow = "hidden"
    return () => {
      root.style.overflow = previous
    }
  }, [phase])

  if (phase === "done") return null

  return (
    <div
      className={`fixed inset-0 z-500 grid cursor-pointer place-items-center bg-bg bg-[radial-gradient(760px_420px_at_50%_42%,rgba(158,196,159,0.06),transparent_70%)] p-8 max-mini:p-[18px] ${phase === "exit" ? "animate-bootexit" : ""}`}
      aria-hidden="true"
      onClick={dismiss}
    >
      <div className="boot-scan pointer-events-none absolute inset-0 overflow-hidden" />
      <div className="relative w-[min(680px,100%)] overflow-hidden rounded-[18px] border border-line bg-panel/45 p-7 font-mono text-muted shadow-[0_32px_120px_rgba(0,0,0,0.5)] backdrop-blur-sm max-mini:p-5">
        <div className="mb-5 flex items-center gap-3 border-b border-line pb-4">
          <span className="flex items-center gap-1.5" aria-hidden="true">
            <i className="block h-[7px] w-[7px] rounded-full border border-linebright" />
            <i className="block h-[7px] w-[7px] rounded-full border border-linebright" />
            <i className="block h-[7px] w-[7px] rounded-full border border-linebright" />
          </span>
          <span className="text-[12px] font-display leading-[1.5] tracking-normal text-faint">dient — boot</span>
          <span className="ml-auto text-[11px] text-gold">keyboard first</span>
        </div>

        <pre className="animate-bootlogo mb-6 font-mono text-[clamp(10px,1.5vw,15px)] leading-[1.08] whitespace-pre text-accent [text-shadow:0_0_32px_rgba(158,196,159,0.22)]">
          {LOGO}
        </pre>

        <div className="flex flex-col gap-[7px] border-t border-line pt-4 pb-5">
          {LINES.map((line, index) => (
            <p
              className="m-0 grid animate-bootline grid-cols-[54px_44px_96px_1fr] gap-2.5 text-[12px] tracking-[0.02em] opacity-0 max-mini:grid-cols-[44px_40px_1fr] max-mini:text-[11px]"
              key={line.label}
              style={{ animationDelay: `${360 + index * 190}ms` }}
            >
              <span className="text-faint">{(0.011 + index * 0.064).toFixed(3)}</span>
              <span className={line.status === "ok" ? "text-accent" : "text-warn"}>
                [{line.status === "ok" ? " ok " : " .. "}]
              </span>
              <span className="text-paper">{line.label}</span>
              <span className="overflow-hidden text-ellipsis whitespace-nowrap text-faint max-mini:hidden">
                {line.value}
              </span>
            </p>
          ))}
        </div>

        <div className="h-[3px] overflow-hidden rounded-full bg-line">
          <span className="block h-full w-full origin-left animate-bootfill rounded-full bg-accent" />
        </div>

        <div className="mt-3 flex justify-between gap-4 text-[12px] font-display leading-[1.5] tracking-normal text-faint max-mini:flex-col max-mini:gap-1">
          <span>dient — database client for the terminal</span>
          <span className="text-gold">press any key</span>
        </div>
      </div>
    </div>
  )
}
