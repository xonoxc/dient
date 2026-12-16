const GLYPHS: Record<number, string> = {
  2: "▚",
  7: "{ }",
  10: "[ 200 OK ]",
  16: "PG",
  21: "░░",
  27: "+",
  33: "SQL",
  40: "[]",
  46: "→",
  52: "░▒",
  57: "[ rows ]",
  63: "▚",
  67: "·",
  74: "MySQL",
  79: ">_",
  85: "{}",
  91: "[ live ]",
}

/**
 * Decorative tile wall behind the hero. Rounded outlined cells frame the
 * center copy and fade out beneath it so text never fights the texture.
 */
export function TileField() {
  return (
    <div className="tile-field pointer-events-none absolute inset-0 hidden select-none md:block" aria-hidden="true">
      <div className="grid h-full w-full grid-cols-12 grid-rows-[repeat(8,minmax(0,1fr))] gap-2.5 p-3">
        {Array.from({ length: 96 }, (_, index) => {
          const glyph = GLYPHS[index]
          const muted = index % 7 === 0
          return (
            <div
              className={`relative rounded-[12px] border border-linebright/35 ${muted ? "bg-panel/[0.16]" : ""}`}
              key={index}
            >
              {glyph ? (
                <span className="absolute inset-0 flex items-center justify-center font-mono text-[10px] tracking-[0.1em] text-faint/70 uppercase">
                  {glyph}
                </span>
              ) : (
                <span className="absolute top-1/2 left-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-linebright/40" />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
