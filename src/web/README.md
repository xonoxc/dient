# dient — website

Landing page for [dient](https://github.com/xonoxc/dient), the terminal database
client. Built with Vite, React and TypeScript.

## Development

```bash
bun install
bun run dev
```

## Build

```bash
bun run build
bun run preview
```

`bun run build` writes a static site to `dist/`. Deploy that directory to any
static host.

## Release data

The page fetches the latest GitHub release at runtime — the version, publish
date, asset sizes and download URLs are not hardcoded. Results are cached in
`sessionStorage` for five minutes. If the GitHub API is unreachable, the page
falls back to `releases/latest/download/<asset>` links so downloads still work.

- `src/lib/release.ts` — API request, cache, fallback release and platform detection.
- `src/data/features.ts` — feature and command copy.
- `src/components/Dither.tsx` — ordered-dither canvas bands.
- `src/index.css` — design tokens and layout; Tailwind supplies the reset.

Release asset names are a contract with `install.sh` and the in-app updater:
`dient-linux-x64`, `dient-linux-arm64`, `dient-darwin-x64` and
`dient-darwin-arm64`. Rename them in all three places or the downloads break.
