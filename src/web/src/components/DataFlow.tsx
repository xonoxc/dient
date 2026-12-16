import { Dither } from "./Dither"

const ROWS = [
  { id: "201", customer: "ada", total: "42.00", active: true },
  { id: "202", customer: "linus", total: "17.50", active: false },
  { id: "203", customer: "grace", total: "88.10", active: false },
  { id: "204", customer: "margaret", total: "63.40", active: false },
] as const

const STATS = [
  { label: "page size", value: "50", accent: false },
  { label: "total rows", value: "1,248,003", accent: false },
  { label: "latency", value: "42 ms", accent: true },
] as const

function CrossMark({ className = "" }: { className?: string }) {
  return (
    <svg
      className={`pointer-events-none absolute h-2.5 w-2.5 text-linebright ${className}`.trim()}
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      aria-hidden="true"
    >
      <path d="M5 0v10M0 5h10" />
    </svg>
  )
}

/**
 * The round trip etched directly into the page wall: no bordered windows,
 * just hairline rules, grid nodes, and dithered texture laid over the
 * background gradient.
 */
export function DataFlow() {
  return (
    <div className="relative">
      <div className="grid grid-cols-[minmax(0,1fr)_72px_minmax(0,1fr)] max-tablet:grid-cols-1">
        <article className="relative flex min-h-[340px] min-w-0 flex-col font-mono">
          <div className="flex items-center gap-3 border-b border-line/70 px-6 pb-3.5 max-phone:px-4">
            <span className="truncate text-[12px] tracking-[0.01em] text-muted">
              postgres://prod/shop — read
            </span>
            <span className="ml-auto shrink-0 text-[11px] tracking-[0.14em] text-faint uppercase">
              01 · read
            </span>
          </div>

          <div className="relative flex flex-1 flex-col justify-between gap-5 overflow-hidden px-6 py-6 max-phone:px-4 max-phone:py-5">
            <div className="pointer-events-none absolute inset-0 opacity-[0.16]" aria-hidden="true">
              <Dither seed={3} variant="glow" />
            </div>

            <div className="relative">
              <div className="flex items-center justify-between text-[11px] tracking-[0.16em] text-faint uppercase">
                <span>query</span>
                <span className="flex items-center gap-1.5 text-accent">
                  <span className="h-1 w-1 rounded-full bg-accent shadow-[0_0_8px_rgba(158,196,159,0.7)]" />
                  ready
                </span>
              </div>
              <pre className="mt-4 font-[inherit] text-[14px] leading-[1.8] whitespace-pre-wrap text-muted max-phone:text-[13px]">
                <span className="text-lilac">SELECT</span> id, customer, total{"\n"}
                <span className="text-lilac">FROM</span> orders{"\n"}
                <span className="text-lilac">ORDER BY</span> id{"\n"}
                <span className="text-lilac">LIMIT</span> <span className="text-gold">50</span>{" "}
                <span className="text-lilac">OFFSET</span> <span className="text-gold">200</span>
                <span className="animate-blink text-accent">▌</span>
              </pre>
            </div>

            <div className="relative grid grid-cols-3 divide-x divide-line/60 border-y border-line/60">
              {STATS.map(stat => (
                <div className="px-4 py-3 first:pl-0 last:pr-0" key={stat.label}>
                  <div className="text-[11px] tracking-[0.12em] text-faint uppercase">{stat.label}</div>
                  <div
                    className={`mt-1 text-[14px] tabular-nums ${stat.accent ? "text-accent" : "text-paper"}`}
                  >
                    {stat.value}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </article>

        <div
          className="relative flex flex-col items-center justify-center gap-3 border-x border-line/70 max-tablet:flex-row max-tablet:border-x-0 max-tablet:border-y max-tablet:py-5"
          aria-hidden="true"
        >
          <span className="px-1 text-center text-[11px] tracking-[0.14em] whitespace-nowrap text-faint uppercase">50 rows</span>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line/80 text-sm text-accent max-tablet:rotate-90">
            →
          </span>
          <span className="h-8 w-px bg-gradient-to-b from-transparent via-linebright/60 to-transparent max-tablet:h-px max-tablet:w-8 max-tablet:bg-gradient-to-r" />
        </div>

        <article className="relative flex min-h-[340px] min-w-0 flex-col font-mono">
          <div className="flex items-center gap-3 border-b border-line/70 px-6 pb-3.5 max-phone:px-4">
            <span className="truncate text-[12px] tracking-[0.01em] text-muted">dient — orders</span>
            <span className="ml-auto shrink-0 text-[11px] tracking-[0.14em] text-faint uppercase">
              02 · render · write
            </span>
          </div>

          <div className="relative flex flex-1 flex-col justify-between gap-4 overflow-hidden px-6 py-6 max-phone:px-4 max-phone:py-5">
            <div className="pointer-events-none absolute inset-0 opacity-[0.12]" aria-hidden="true">
              <Dither seed={4} variant="glow" />
            </div>

            <div className="relative">
              <div className="grid grid-cols-[42px_minmax(0,1fr)_auto] gap-3 border-b border-line/70 pb-2 text-[11px] tracking-[0.1em] text-faint uppercase">
                <span>id</span>
                <span>customer</span>
                <span className="text-right">total</span>
              </div>
              {ROWS.map(row => (
                <div
                  className={`grid grid-cols-[42px_minmax(0,1fr)_auto] items-center gap-3 border-b border-line/50 py-[9px] text-[13px] ${
                    row.active ? "bg-accent/[0.05] text-paper" : "text-muted"
                  }`}
                  key={row.id}
                >
                  <span className={row.active ? "text-accent" : "text-faint"}>{row.id}</span>
                  <span>{row.customer}</span>
                  <span className={`text-right tabular-nums ${row.active ? "text-gold" : ""}`}>{row.total}</span>
                </div>
              ))}
            </div>

            <div className="relative flex items-center justify-between gap-3 border-t border-line/60 pt-3.5">
              <span className="flex min-w-0 items-center gap-2 text-[11px] text-faint uppercase">
                <span className="truncate">id 201 · total</span>
                <span className="hidden h-3 w-px shrink-0 bg-line/70 sm:block" aria-hidden="true" />
                <span className="hidden shrink-0 text-[11px] tracking-normal text-muted normal-case sm:inline">
                  42.00 <span className="text-faint">→</span> <span className="text-gold">44.00</span>
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-accent">
                1 row affected <span aria-hidden="true">✓</span>
              </span>
            </div>
          </div>
        </article>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,760px)_minmax(0,1fr)] border-t border-line/70 max-tablet:grid-cols-1">
        <div className="relative hidden border-r border-line/70 tablet:block" aria-hidden="true">
          <CrossMark className="top-0 right-0 -translate-y-1/2 translate-x-1/2" />
          <CrossMark className="right-0 bottom-0 translate-x-1/2 translate-y-1/2" />
        </div>

        <div className="relative px-6 py-14 text-center max-phone:px-4 max-phone:py-10">
          <span className="inline-flex items-center gap-2 text-[11px] tracking-[0.16em] text-muted uppercase">
            <span
              className="flex h-5 w-5 items-center justify-center rounded-[5px] border border-line/70 text-[11px] text-accent"
              aria-hidden="true"
            >
              ▚
            </span>
            the round trip
          </span>
          <p className="mt-5 font-pixel text-[clamp(1.55rem,3vw,2.45rem)] leading-[1.22] font-normal tracking-[-0.015em] text-balance text-paper">
            A whole table, one page at a time.
            <span className="mt-1.5 block text-faint">
              Query, edit, and write changes straight back without leaving the grid.
            </span>
          </p>
        </div>

        <div className="relative hidden border-l border-line/70 tablet:block" aria-hidden="true">
          <CrossMark className="top-0 left-0 -translate-x-1/2 -translate-y-1/2" />
          <CrossMark className="bottom-0 left-0 -translate-x-1/2 translate-y-1/2" />
        </div>
      </div>

      <div className="flex justify-between gap-4 border-t border-line/70 px-6 py-3.5 text-[11px] tracking-[0.12em] text-faint uppercase max-phone:flex-col max-phone:gap-1 max-phone:px-4">
        <span>
          <span className="text-accentdim">FIG. 02</span> — the round trip
        </span>
        <span>read a page · render it · write it back</span>
      </div>
    </div>
  )
}
