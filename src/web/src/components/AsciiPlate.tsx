const SCENE = String.raw`
      .────────────────────────────.                              ┌──────────────────────────────────┐
     /                              \                              │ dient  ~/shop             NORMAL │
    |   ░░   POSTGRES          ░░    |     SELECT * FROM orders     ├──────┬───────────┬───────────────┤
    |   ░░   1,248,003 rows    ░░    |        ────────────▶        │ id   │ customer  │ total         │
    |   ░░   ~ 42 ms           ░░    |                              ├──────┼───────────┼───────────────┤
     \                              /                              │ 001  │ ada       │         42.00 │
      '────────────────────────────'                              │ 002  │ linus     │         17.50 │
                                                                   │ 003  │ grace     │         88.10 │
                                                                   ├──────┴───────────┴───────────────┤
                                                                   │ 1,248 rows              ? help   │
                                                                   └──────────────────────────────────┘
`.slice(1)

/**
 * A readable version of what dient does: a query leaves the grid, lands on
 * disk, and comes back as rows. Kept as text so it stays crisp at any size.
 */
export function AsciiPlate() {
  return (
    <pre
      className="mx-auto w-max max-w-full overflow-hidden font-mono text-[clamp(5px,1.3vw,12px)] leading-[1.18] whitespace-pre text-muted select-none [text-shadow:0_0_30px_rgba(158,196,159,0.08)]"
      aria-hidden="true"
    >
      {SCENE}
    </pre>
  )
}
