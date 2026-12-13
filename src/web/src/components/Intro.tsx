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
      className={`fixed inset-0 z-500 grid cursor-pointer place-items-center bg-bg bg-[radial-gradient(760px_420px_at_50%_42%,rgba(158,196,159,0.05),transparent_70%)] p-8 max-mini:p-[18px] ${phase === "exit" ? "animate-bootexit" : ""}`}
      aria-hidden="true"
      onClick={dismiss}
    >
      <div className="boot-scan pointer-events-none absolute inset-0 overflow-hidden" />
      <div className="relative w-[min(680px,100%)] text-muted before:absolute before:-top-[18px] before:-left-[18px] before:h-3.5 before:w-3.5 before:border-t before:border-l before:border-solid before:border-linebright before:content-[''] after:absolute after:-right-[18px] after:-bottom-[18px] after:h-3.5 after:w-3.5 after:border-r after:border-b after:border-solid after:border-linebright after:content-[''] max-mini:before:-top-[10px] max-mini:before:-left-[10px] max-mini:after:-right-[10px] max-mini:after:-bottom-[10px]">
        <pre className="animate-bootlogo mb-[26px] font-mono text-[clamp(12px,1.7vw,18px)] leading-[1.06] whitespace-pre text-accent [text-shadow:0_0_32px_rgba(158,196,159,0.22)]">
          {LOGO}
        </pre>

        <div className="flex flex-col gap-[7px] border-t border-line pt-4 pb-5">
          {LINES.map((line, index) => (
            <p
              className="m-0 grid animate-bootline grid-cols-[54px_44px_96px_1fr] gap-2.5 text-[10.5px] tracking-[0.02em] opacity-0 max-mini:grid-cols-[44px_40px_1fr] max-mini:text-[9.5px]"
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

        <div className="h-[3px] bg-line">
          <span className="block h-full w-full origin-left animate-bootfill bg-accent" />
        </div>

        <div className="mt-3 flex justify-between gap-4 text-[9px] tracking-[0.12em] text-faint uppercase max-mini:flex-col max-mini:gap-1">
          <span>dient — database client for the terminal</span>
          <span className="text-gold">press any key</span>
        </div>
      </div>
    </div>
  )
}
