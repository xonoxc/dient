import { useMemo } from "react"
import { AsciiPlate } from "./components/AsciiPlate"
import { Dither } from "./components/Dither"
import { InstallCommand } from "./components/InstallCommand"
import { Intro } from "./components/Intro"
import { extras, features } from "./data/features"
import {
  REPO_URL,
  RELEASES_URL,
  detectPlatform,
  formatDate,
  formatSize,
  formatStars,
  isRecommended,
  useLatestRelease,
} from "./lib/release"

const TICKER = [
  "mysql",
  "postgres",
  "sqlite",
  "redis",
  "rabbitmq",
  "vim keys",
  "fuzzy find",
  "truecolor",
  "no browser",
  "single binary",
]

const WORDMARK = [
  "#####  # ###### #    # #####",
  "#    # # #      ##   #   #",
  "#    # # #####  # #  #   #",
  "#    # # #      #  # #   #",
  "#    # # #      #   ##   #",
  "#####  # ###### #    #   #",
].join("\n")

const BRAND_CLASSES = "group inline-flex items-center gap-[9px] text-[15px] font-bold tracking-[-0.03em]"
const BRAND_MARK_CLASSES = "text-lg leading-none text-accent group-hover:text-accentsoft"
const BTN_CLASSES =
  "inline-flex items-center gap-[9px] rounded-surface border px-[15px] py-3 text-[10px] tracking-[0.12em] uppercase transition-colors duration-150 max-mini:justify-center"

function Header({ version, stars }: { version: string; stars: string | null }) {
  return (
    <header className="sticky top-0 z-100 bg-transparent">
      <div className="wrap-x flex h-[60px] items-center justify-between gap-6">
        <a className={BRAND_CLASSES} href="#top" aria-label="dient, back to top">
          <span className={BRAND_MARK_CLASSES} aria-hidden="true">
            ▚
          </span>
          <span>dient</span>
          <span className="rounded-surface border border-line px-[5px] py-0.5 text-[9px] font-medium tracking-[0.08em] text-gold max-mini:hidden">
            {version}
          </span>
        </a>
        <nav
          className="flex items-center gap-[22px] text-[10px] tracking-[0.12em] uppercase max-phone:gap-3"
          aria-label="Primary"
        >
          <a className="py-1 text-muted hover:text-accent max-phone:hidden" href="#features">
            features
          </a>
          <a className="py-1 text-muted hover:text-accent max-phone:hidden" href="#download">
            download
          </a>
          <a
            className="inline-flex items-center gap-[7px] rounded-surface border border-linebright px-2.5 py-[7px] text-accentsoft transition-colors hover:border-accent hover:bg-accent/6"
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
          >
            <span aria-hidden="true">★</span> github
            {stars ? <span className="text-accent">{stars}</span> : null}
            <span aria-hidden="true">↗</span>
          </a>
        </nav>
      </div>
    </header>
  )
}

function App() {
  const { status, release } = useLatestRelease()
  const platform = useMemo(() => detectPlatform(), [])
  const stars = release.stars && release.stars > 0 ? formatStars(release.stars) : null
  const version = release.tag === "latest" ? "latest" : release.tag

  return (
    <>
      <Intro />
      <div id="top">
        <a
          className="fixed top-3 left-3 z-300 -translate-y-[160%] rounded-surface bg-accent px-3 py-2 text-[11px] tracking-[0.06em] text-bg focus:translate-y-0"
          href="#main"
        >
          skip to content
        </a>

        <Header version={version} stars={stars} />

        <main id="main">
          <section className="hero-bg relative overflow-hidden border-b border-line" aria-labelledby="hero-title">
            <div className="relative z-0 mx-auto w-[min(980px,calc(100%_-_var(--gutter)*2))] pt-[104px] pb-[88px] text-center max-phone:pt-14 max-phone:pb-[52px]">
              <div className="mx-auto max-w-[900px]">
                <p className="m-0 flex items-center justify-center gap-2.5 text-[10px] tracking-[0.16em] text-muted uppercase">
                  <span
                    className="h-1.5 w-1.5 animate-pulse bg-accent shadow-[0_0_12px_rgba(158,196,159,0.5)]"
                    aria-hidden="true"
                  />
                  terminal database client
                  <span className="rounded-surface border border-linebright px-1.5 py-0.5 text-[8.5px] tracking-[0.08em] text-gold normal-case">
                    {version}
                  </span>
                </p>
                <h1 className="mt-[26px] text-[clamp(2.65rem,6.2vw,5.6rem)] leading-[0.94] font-bold tracking-[-0.06em] uppercase max-phone:text-[clamp(2.4rem,11vw,4.2rem)]">
                  <span className="block">browse your</span>
                  <span className="block text-accent">database.</span>
                  <span className="block">stay in your</span>
                  <span className="block text-accent">
                    terminal.
                    <span
                      className="ml-[0.1em] inline-block h-[0.74em] w-[0.52em] animate-blink bg-accent align-[-0.02em]"
                      aria-hidden="true"
                    />
                  </span>
                </h1>
                <p className="mx-auto mt-[26px] max-w-[55ch] text-[13.5px] leading-[1.85] text-muted [&_strong]:font-medium [&_strong]:text-paper">
                  dient is a keyboard-first client for <strong>MySQL</strong>, <strong>PostgreSQL</strong>,{" "}
                  <strong>SQLite</strong>, <strong>Redis</strong> and <strong>RabbitMQ</strong>. Fuzzy finding,
                  Vim-style keys, and zero browser tabs.
                </p>

                <div className="mt-8 flex flex-wrap justify-center gap-2.5 max-mini:flex-col max-mini:items-stretch">
                  <a
                    className={`${BTN_CLASSES} border-accent bg-accent font-bold text-bg hover:border-accentsoft hover:bg-accentsoft hover:text-bg`}
                    href="#download"
                  >
                    <span aria-hidden="true">↓</span> download
                    <span className="border-l border-black/35 pl-[9px] font-normal tracking-[0.04em] normal-case opacity-70">
                      {version}
                    </span>
                  </a>
                  <a
                    className={`${BTN_CLASSES} border-linebright bg-panel/40 text-paper hover:border-accent hover:bg-accent/5 hover:text-accent`}
                    href={REPO_URL}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span aria-hidden="true">★</span> star on github
                    {stars ? (
                      <span className="border-l border-linebright pl-[9px] font-normal tracking-[0.04em] text-accentdim normal-case">
                        {stars}
                      </span>
                    ) : null}
                  </a>
                </div>

                <div className="mx-auto mt-[34px] max-w-[620px] overflow-hidden rounded-surface border border-line bg-panel/60 text-left">
                  <div className="flex justify-between gap-3 border-b border-line px-3 py-2 text-[9px] tracking-[0.14em] text-faint uppercase">
                    <span>install</span>
                    <span>linux · macos</span>
                  </div>
                  <InstallCommand />
                </div>
              </div>
            </div>
            {/* Same plane as the copy above (both z-0, later in the DOM wins):
                the dither squares paint over the glyphs so the type reads as
                ingrained in the wall rather than floating on it. */}
            <div className="pointer-events-none absolute inset-0 z-0 opacity-50" aria-hidden="true">
              <Dither seed={3} variant="glow" />
            </div>
          </section>

          <div className="group overflow-hidden border-b border-line bg-panel/35" aria-hidden="true">
            <div className="flex w-max animate-ticker group-hover:[animation-play-state:paused] motion-reduce:w-auto motion-reduce:flex-wrap motion-reduce:animate-none">
              {[0, 1].map(copy => (
                <div className="flex items-center motion-reduce:flex-wrap" key={copy}>
                  {TICKER.map(item => (
                    <span
                      className="inline-flex items-center gap-3 px-[26px] py-[9px] text-[9px] tracking-[0.14em] whitespace-nowrap text-faint uppercase max-phone:px-[18px] max-phone:py-2"
                      key={item}
                    >
                      <i className="text-[8px] text-accentdim not-italic">▚</i>
                      {item}
                    </span>
                  ))}
                </div>
              ))}
            </div>
          </div>

          <section className="border-b border-line" aria-labelledby="showcase-title">
            <div className="wrap-x pt-14 pb-[72px] max-phone:pt-8 max-phone:pb-12">
              <h2 className="sr-only" id="showcase-title">
                dient in the terminal
              </h2>
              <figure className="relative m-0">
                <span
                  className="absolute -top-1.5 -left-1.5 z-2 h-[11px] w-[11px] border-t border-l border-solid border-accentdim"
                  aria-hidden="true"
                />
                <span
                  className="absolute -top-1.5 -right-1.5 z-2 h-[11px] w-[11px] border-t border-r border-solid border-accentdim"
                  aria-hidden="true"
                />
                <span
                  className="absolute -bottom-1.5 -left-1.5 z-2 h-[11px] w-[11px] border-b border-l border-solid border-accentdim"
                  aria-hidden="true"
                />
                <span
                  className="absolute -right-1.5 -bottom-1.5 z-2 h-[11px] w-[11px] border-r border-b border-solid border-accentdim"
                  aria-hidden="true"
                />
                <div className="relative overflow-hidden rounded-surface border border-linebright bg-[#1e262d] shadow-[0_30px_100px_rgba(0,0,0,0.45)] after:pointer-events-none after:absolute after:inset-x-0 after:top-[34px] after:bottom-0 after:bg-[repeating-linear-gradient(to_bottom,transparent_0_3px,rgba(0,0,0,0.1)_3px_4px)] after:content-['']">
                  <div className="flex items-center gap-2.5 border-b border-line px-3 py-[9px] text-[9px] tracking-[0.08em] text-faint">
                    <span className="flex gap-1" aria-hidden="true">
                      <i className="block h-[5px] w-[5px] bg-accentdim" />
                      <i className="block h-[5px] w-[5px] bg-linebright" />
                      <i className="block h-[5px] w-[5px] bg-linebright" />
                    </span>
                    <span className="text-muted max-phone:overflow-hidden max-phone:text-ellipsis max-phone:whitespace-nowrap">
                      dient — explorer
                    </span>
                    <span className="ml-auto max-phone:hidden">live grid</span>
                  </div>
                  <img
                    className="block h-auto w-full"
                    src="/dient_latest.png"
                    alt="The dient terminal interface: a project tree on the left, the audit log data grid in the middle, and a status bar along the bottom."
                    width={1912}
                    height={1153}
                    loading="lazy"
                  />
                </div>
                <figcaption className="mt-3 flex justify-between gap-4 text-[8.5px] tracking-[0.12em] text-faint uppercase max-phone:flex-col max-phone:gap-1">
                  <span>
                    <span className="text-accentdim">FIG. 01</span> — the grid
                  </span>
                  <span>audit log, paging and the status bar</span>
                </figcaption>
              </figure>
            </div>
          </section>

          <section
            className="border-b border-line bg-[linear-gradient(180deg,var(--color-bgsoft),var(--color-bg)_72%)]"
            aria-label="How dient moves data"
          >
            <div className="wrap-x pt-16 pb-10 max-phone:pt-10 max-phone:pb-7">
              <AsciiPlate />
              <div className="mx-auto mt-[26px] flex w-[min(740px,100%)] justify-between gap-4 text-[8.5px] tracking-[0.12em] text-faint uppercase max-phone:mt-[18px] max-phone:flex-col max-phone:gap-1">
                <span>
                  <span className="text-accentdim">FIG. 02</span> — from disk to grid
                </span>
                <span>read a page · render it · write it back</span>
              </div>
            </div>
          </section>

          <section className="border-b border-line" id="features" aria-labelledby="features-title">
            <div className="wrap-x py-[88px] max-phone:py-16">
              <div className="mb-[46px] grid grid-cols-[48px_minmax(0,1fr)_minmax(0,380px)] items-start gap-5 max-phone:mb-8 max-phone:grid-cols-1 max-phone:gap-3">
                <span className="pt-2 text-[10px] tracking-[0.12em] text-accent max-phone:pt-0">01</span>
                <h2
                  className="text-[clamp(1.9rem,3.4vw,2.9rem)] leading-none font-bold tracking-[-0.05em] uppercase"
                  id="features-title"
                >
                  features
                </h2>
                <p className="m-0 pt-1 text-[12.5px] leading-[1.8] text-muted max-phone:max-w-[56ch] max-phone:pt-0">
                  Everything you need to browse, edit and ship without leaving the terminal. The keyboard never has to
                  move to a mouse.
                </p>
              </div>

              <div className="grid grid-cols-3 overflow-hidden rounded-surface border-t border-l border-line max-tablet:grid-cols-2 max-phone:grid-cols-1">
                {features.map(feature => (
                  <article
                    className="flex min-h-[212px] flex-col border-r border-b border-line bg-panel/30 px-[22px] pt-5 pb-[22px] transition-colors duration-150 hover:bg-[color-mix(in_srgb,var(--tint,var(--color-accent))_6%,transparent)] data-[tint=navigate]:[--tint:var(--color-accent)] data-[tint=inspect]:[--tint:var(--color-teal)] data-[tint=io]:[--tint:var(--color-teal)] data-[tint=edit]:[--tint:var(--color-gold)] data-[tint=rabbitmq]:[--tint:var(--color-gold)] data-[tint=query]:[--tint:var(--color-lilac)] data-[tint=safety]:[--tint:var(--color-rose)] data-[tint=redis]:[--tint:var(--color-rose)] data-[tint=connect]:[--tint:var(--color-leaf)]"
                    key={feature.index}
                    data-tint={feature.category}
                  >
                    <div className="flex items-center justify-between text-[9px] tracking-[0.1em] text-faint">
                      <span className="text-[var(--tint,var(--color-accent))]">{feature.index}</span>
                      <span
                        className="text-[10px] text-[var(--tint,var(--color-accentdim))] opacity-65"
                        aria-hidden="true"
                      >
                        ▸
                      </span>
                    </div>
                    <h3 className="mt-8 text-[13.5px] font-semibold tracking-[-0.01em] text-paper">{feature.title}</h3>
                    <p className="mt-2.5 flex-1 text-xs leading-[1.72] text-muted">{feature.description}</p>
                    <div className="mt-[18px] flex flex-wrap gap-[5px]">
                      {feature.keys.map(key => (
                        <kbd key={key}>{key}</kbd>
                      ))}
                    </div>
                  </article>
                ))}
              </div>

              <div className="mt-7 overflow-hidden rounded-surface border border-line">
                <div className="border-b border-line px-3.5 py-[9px] text-[8.5px] tracking-[0.16em] text-faint uppercase">
                  also in the box
                </div>
                <div className="grid grid-cols-5 gap-px bg-line max-tablet:grid-cols-3 max-phone:grid-cols-2 max-mini:grid-cols-1">
                  {extras.map(extra => (
                    <div
                      className="flex min-h-11 items-center justify-between gap-2 bg-bg px-3 py-[9px] text-[10.5px] text-muted transition-colors before:flex-none before:text-[9px] before:text-accentdim before:content-['+'] hover:bg-panel hover:text-paper"
                      key={extra.label}
                    >
                      <span className="flex-1">{extra.label}</span>
                      {extra.key ? <kbd className="flex-none">{extra.key}</kbd> : null}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>

          <section className="border-b border-line" id="download" aria-labelledby="download-title">
            <div className="wrap-x py-[88px] max-phone:py-16">
              <div className="mb-[46px] grid grid-cols-[48px_minmax(0,1fr)_minmax(0,380px)] items-start gap-5 max-phone:mb-8 max-phone:grid-cols-1 max-phone:gap-3">
                <span className="pt-2 text-[10px] tracking-[0.12em] text-accent max-phone:pt-0">02</span>
                <h2
                  className="text-[clamp(1.9rem,3.4vw,2.9rem)] leading-none font-bold tracking-[-0.05em] uppercase"
                  id="download-title"
                >
                  download
                </h2>
                <p className="m-0 pt-1 text-[12.5px] leading-[1.8] text-muted max-phone:max-w-[56ch] max-phone:pt-0">
                  Self-contained binaries for Linux and macOS. No runtime, no package manager, no browser.
                </p>
              </div>

              <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] items-start gap-6 max-tablet:grid-cols-1">
                <div className="overflow-hidden rounded-surface border border-linebright bg-panel/45">
                  <div className="flex items-center gap-[9px] border-b border-line px-4 py-[13px] text-[9px] tracking-[0.12em] text-muted uppercase max-mini:flex-wrap">
                    <span
                      className={`h-1.5 w-1.5 ${status === "error" ? "animate-none bg-rose shadow-none" : status === "loading" ? "animate-pulse bg-warn shadow-[0_0_10px_rgba(196,193,158,0.4)] [animation-duration:1s]" : "animate-pulse bg-accent shadow-[0_0_10px_rgba(158,196,159,0.55)]"}`}
                      aria-hidden="true"
                    />
                    <span>
                      {status === "error"
                        ? "release feed offline"
                        : status === "loading"
                          ? "fetching latest release"
                          : "latest release"}
                    </span>
                    <span
                      className="ml-auto text-[11px] tracking-normal text-gold normal-case max-mini:ml-0"
                      aria-live="polite"
                    >
                      {version}
                    </span>
                  </div>

                  <div>
                    {release.assets.map(asset => {
                      const recommended = isRecommended(asset, platform)
                      return (
                        <a
                          className={`grid grid-cols-[1.05fr_0.7fr_auto_auto_20px] items-center gap-2.5 border-b border-line px-4 py-[13px] text-muted transition-colors duration-100 hover:bg-accent/5 hover:text-paper max-phone:grid-cols-[1fr_0.55fr_auto_18px] max-mini:grid-cols-[1fr_0.5fr_18px] ${recommended ? "bg-accent/[0.055] shadow-[inset_2px_0_0_var(--color-accent)]" : ""}`}
                          href={asset.url}
                          key={asset.name}
                        >
                          <span className="text-[11.5px] text-paper">
                            {asset.os === "darwin" ? "macOS" : asset.os === "linux" ? "Linux" : "Unknown"}
                          </span>
                          <span className="text-[9px] tracking-[0.1em] text-faint uppercase">
                            {asset.arch === "unknown" ? "—" : asset.arch}
                          </span>
                          {recommended ? (
                            <span className="justify-self-start rounded-surface border border-accentdim px-[5px] py-px text-[7.5px] tracking-[0.1em] text-accent uppercase max-phone:hidden">
                              your machine
                            </span>
                          ) : (
                            <span
                              className="justify-self-start rounded-surface border border-accentdim px-[5px] py-px text-[7.5px] tracking-[0.1em] text-accent uppercase invisible max-phone:hidden"
                              aria-hidden="true"
                            />
                          )}
                          <span className="text-right text-[9px] whitespace-nowrap text-faint max-mini:hidden">
                            {formatSize(asset.size)}
                          </span>
                          <span className="text-right text-xs text-accent" aria-hidden="true">
                            ↓
                          </span>
                        </a>
                      )
                    })}
                  </div>

                  {status === "error" ? (
                    <p className="m-0 border-b border-line bg-rose/5 px-4 py-2.5 text-[10px] leading-[1.6] text-rose">
                      Live release metadata is unavailable right now. These links point at the latest published release
                      on GitHub.
                    </p>
                  ) : null}

                  <div className="flex justify-between gap-3 px-4 py-[11px] text-[8.5px] tracking-[0.1em] text-faint uppercase">
                    <span>{status === "ready" ? formatDate(release.publishedAt) : "github releases"}</span>
                    <a className="hover:text-accent" href={RELEASES_URL} target="_blank" rel="noreferrer">
                      all releases ↗
                    </a>
                  </div>
                </div>

                <aside className="rounded-surface border border-line bg-panel/30 p-5">
                  <h3 className="mb-[9px] text-[10px] tracking-[0.14em] text-paper uppercase">one command</h3>
                  <p className="mb-4 text-[11.5px] leading-[1.75] text-muted [&_code]:text-accentsoft">
                    The installer detects your OS and architecture, downloads the matching binary, and puts{" "}
                    <code>dient</code> on your PATH.
                  </p>
                  <InstallCommand className="border border-line bg-[#161c21b3]" />
                  <ul className="m-0 mt-[18px] list-none border-t border-line p-0">
                    <li className="flex gap-2.5 border-b border-line py-2 text-[10.5px] leading-[1.5] text-muted">
                      <span className="flex-none pt-px text-[8px] text-accentdim">01</span> Linux or macOS, x64 or arm64
                    </li>
                    <li className="flex gap-2.5 border-b border-line py-2 text-[10.5px] leading-[1.5] text-muted">
                      <span className="flex-none pt-px text-[8px] text-accentdim">02</span> A truecolor terminal
                    </li>
                    <li className="flex gap-2.5 border-b border-line py-2 text-[10.5px] leading-[1.5] text-muted">
                      <span className="flex-none pt-px text-[8px] text-accentdim">03</span> Bun 1.3+ only to build from
                      source
                    </li>
                  </ul>
                  <a
                    className="mt-[18px] inline-block border-b border-golddim pb-0.5 text-[9px] tracking-[0.1em] text-gold uppercase hover:border-gold hover:text-ink"
                    href={`${REPO_URL}#getting-started-from-source`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    build from source ↗
                  </a>
                </aside>
              </div>
            </div>
          </section>
        </main>

        <footer className="relative overflow-hidden bg-[linear-gradient(180deg,var(--color-bg),#161c21_100%)]">
          <div className="h-[60px] border-b border-line" aria-hidden="true">
            <Dither seed={2} />
          </div>
          <div className="wrap-x pt-14 pb-7">
            <div className="grid grid-cols-[1.3fr_0.7fr_0.7fr_1fr] gap-8 max-tablet:grid-cols-[1.3fr_0.7fr_0.7fr] max-phone:grid-cols-2 max-mini:grid-cols-1">
              <div className="max-phone:col-span-full">
                <a className={`${BRAND_CLASSES} text-sm`} href="#top">
                  <span className={BRAND_MARK_CLASSES} aria-hidden="true">
                    ▚
                  </span>
                  <span>dient</span>
                </a>
                <p className="mt-3 max-w-[34ch] text-[11px] leading-[1.8] text-muted">
                  A database client for the terminal. Built with OpenTUI, Effect and Bun.
                </p>
              </div>
              <div>
                <h2 className="mb-3 text-[8px] font-medium tracking-[0.16em] text-faint uppercase">project</h2>
                <div className="flex flex-col gap-2 text-[10.5px] text-muted">
                  <a className="hover:text-accent" href={REPO_URL} target="_blank" rel="noreferrer">
                    github ↗
                  </a>
                  <a className="hover:text-accent" href={RELEASES_URL} target="_blank" rel="noreferrer">
                    releases ↗
                  </a>
                  <a className="hover:text-accent" href={`${REPO_URL}/issues`} target="_blank" rel="noreferrer">
                    issues ↗
                  </a>
                </div>
              </div>
              <div>
                <h2 className="mb-3 text-[8px] font-medium tracking-[0.16em] text-faint uppercase">install</h2>
                <div className="flex flex-col gap-2 text-[10.5px] text-muted">
                  <a className="hover:text-accent" href="#download">
                    download
                  </a>
                  <a
                    className="hover:text-accent"
                    href="https://raw.githubusercontent.com/xonoxc/dient/main/install.sh"
                    target="_blank"
                    rel="noreferrer"
                  >
                    install.sh ↗
                  </a>
                  <a className="hover:text-accent" href="#features">
                    features
                  </a>
                </div>
              </div>
              <div className="flex flex-col items-end gap-2 text-right text-[9px] tracking-[0.06em] text-faint max-tablet:col-span-full max-tablet:flex-row max-tablet:flex-wrap max-tablet:items-center max-tablet:justify-start max-tablet:gap-4 max-tablet:border-t max-tablet:border-line max-tablet:pt-4 max-tablet:text-left max-mini:flex-col max-mini:items-start max-mini:gap-1.5">
                <span>renderer · opentui</span>
                <span>version · {version}</span>
                <a className="hover:text-accent" href="#top">
                  back to top ↑
                </a>
                <span>© 2026 dient</span>
              </div>
            </div>

            <div
              className="mt-[52px] flex items-end justify-between gap-6 border-t border-line pt-5 max-phone:mt-9"
              aria-hidden="true"
            >
              <pre className="m-0 font-mono text-[clamp(8px,1.4vw,20px)] leading-[1.1] whitespace-pre text-accentdim select-none [text-shadow:0_0_28px_rgba(158,196,159,0.14)] max-mini:text-[9px]">
                {WORDMARK}
              </pre>
              <span className="pb-1.5 text-right text-[8px] tracking-[0.16em] text-faint uppercase max-phone:hidden">
                a database client for the terminal
              </span>
            </div>
          </div>
        </footer>
      </div>
    </>
  )
}

export default App
