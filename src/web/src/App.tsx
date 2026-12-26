import { useMemo, useState, type ReactNode } from "react"
import { DataFlow } from "./components/DataFlow"
import { Dither } from "./components/Dither"
import { InstallCommand } from "./components/InstallCommand"
import { TileField } from "./components/TileField"
import { extras, features, type Feature } from "./data/features"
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
  "postgres",
  "mysql",
  "sqlite",
  "redis",
  "rabbitmq",
  "vim keys",
  "fuzzy find",
  "truecolor",
  "no browser",
  "single binary",
  "agent native",
  "automate boring",
] as const

const SKILL_ACTIONS = [
  { title: "Navigate", detail: "Find tables and connections" },
  { title: "Edit data", detail: "Insert, update, and delete rows" },
  { title: "Export", detail: "Write CSV, TSV, JSON, or INSERT" },
  { title: "Query", detail: "Run SQL and inspect results" },
  { title: "Browse services", detail: "Explore Redis keys and RabbitMQ" },
  { title: "Control the TUI", detail: "Run actions in the live dient app" },
] as const

const TINT: Record<Feature["category"], string> = {
  navigate: "text-accent",
  inspect: "text-teal",
  edit: "text-gold",
  query: "text-lilac",
  io: "text-teal",
  safety: "text-rose",
  connect: "text-leaf",
  redis: "text-rose",
  rabbitmq: "text-gold",
  agent: "text-lilac",
}

function BrandMark() {
  return (
    <span
      className="flex h-8 w-8 flex-none items-center justify-center rounded-[9px] border border-accentdim/60 bg-accent/10 text-[15px] leading-none text-accent"
      aria-hidden="true"
    >
      ▚
    </span>
  )
}

function DownloadIcon({ className = "" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="m7 10 5 5 5-5" />
      <path d="M12 15V3" />
    </svg>
  )
}

function GithubIcon({ className = "" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.23-1.28-5.23-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.38-5.25 5.66.41.36.78 1.06.78 2.14 0 1.55-.01 2.8-.01 3.18 0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z" />
    </svg>
  )
}

function UserIcon({ className = "" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  )
}

function BotIcon({ className = "" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="11" width="18" height="10" rx="2" />
      <circle cx="12" cy="5" r="2" />
      <path d="M12 7v4" />
      <line x1="8" y1="16" x2="8" y2="16" />
      <line x1="16" y1="16" x2="16" y2="16" />
    </svg>
  )
}

function SectionHeading({
  kicker,
  title,
  copy,
  align = "center",
}: {
  kicker: string
  title: ReactNode
  copy: string
  align?: "center" | "left"
}) {
  const centered = align === "center"
  return (
    <div className={`${centered ? "mx-auto max-w-200 text-center" : "max-w-160 text-left"}`}>
      <span className="inline-flex items-center gap-2 rounded-full border border-line bg-panel/40 px-3 py-1 text-[12px] font-display leading-[1.5] tracking-normal text-muted">
        <span className="h-1.5 w-1.5 rounded-full bg-accent shadow-[0_0_10px_rgba(158,196,159,0.6)]" />
        {kicker}
      </span>
      <h2 className="mt-5 font-pixel text-[clamp(2.1rem,4.6vw,3.8rem)] leading-[1.08] font-normal tracking-[-0.015em] text-balance text-paper">
        {title}
      </h2>
      <p className={`mt-4 max-w-[58ch] text-[14px] leading-[1.85] text-muted ${centered ? "mx-auto" : ""}`}>{copy}</p>
    </div>
  )
}

/** Visual page indicator: small circles where filled circles mark the current
    and previous sections, hollow circles mark the sections ahead. Replaces the
    old "[ 02 / 06 ]" text with a scannable progress dot pattern. */
function PageIndicator({ current, total }: { current: number; total: number }) {
  const dots = []
  for (let i = 1; i <= total; i++) {
    const active = i <= current
    dots.push(
      <div
        key={i}
        className={`relative flex h-2 w-2 items-center justify-center mr-1.5 transition-colors duration-300 ${
          active ? "bg-accent" : "bg-linebright/40"
        }`}
      >
        <div className="absolute inset-0 rounded-full border border-linebright opacity-0 group-hover:opacity-100" />
        {active && (
          <div className="absolute inset-0 rounded-full border border-accent shadow-[0_0_8px_rgba(158,196,159,0.6)]" />
        )}
      </div>
    )
  }
  return (
    <div
      className="inline-flex items-center gap-4 px-4 py-2 rounded-[8px] border border-line bg-panel/20 outline outline-pink-50/10 outline-double text-[12px] font-display leading-[1.5] tracking-normal text-faint"
      style={{ outlineOffset: "3px" }}
    >
      <span className="text-accentdim">{current}</span>
      <span className="text-faint">·</span>
      <span className="text-accentdim">{total}</span>
      <div className="flex flex-nowrap items-center">{dots}</div>
    </div>
  )
}

function FramedHeading({
  index,
  label,
  meta,
  variant = "center",
  seed = 2,
  aside,
  children,
}: {
  index: string
  label: string
  meta: string
  variant?: "center" | "split" | "reverse"
  seed?: number
  aside?: ReactNode
  children: ReactNode
}) {
  const texture = (
    <div className="pointer-events-none absolute inset-0 opacity-[0.08]" aria-hidden="true">
      <Dither seed={seed} variant="glow" />
    </div>
  )
  const [currentPage, totalPages] = index.split("/").map(Number)

  if (variant === "split") {
    return (
      <>
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-stretch border-b border-line text-[12px] font-display leading-[1.5] tracking-normal text-faint">
          <span className="flex items-center border-r border-line px-6 py-3.5 max-phone:px-4">
            <PageIndicator current={currentPage} total={totalPages} />
          </span>
          <span className="flex items-center px-6 py-3.5 text-muted max-phone:px-4">{label}</span>
          <span className="hidden items-center border-l border-line px-6 py-3.5 sm:flex">{meta}</span>
        </div>

        <div className="relative grid grid-cols-[minmax(0,1fr)_220px] border-b border-line max-tablet:grid-cols-1">
          <div className="relative flex flex-col justify-center overflow-hidden px-6 py-12 max-phone:px-4 max-phone:py-10">
            {texture}
            <div className="relative">{children}</div>
          </div>
          {aside ? (
            <aside className="relative hidden border-l border-line px-6 py-8 text-[12px] font-display leading-[1.5] tracking-normal text-faint tablet:flex tablet:flex-col tablet:justify-between">
              {aside}
            </aside>
          ) : null}
        </div>
      </>
    )
  }

  if (variant === "reverse") {
    return (
      <>
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-stretch border-b border-line text-[12px] font-display leading-[1.5] tracking-normal text-faint">
          <span className="flex items-center px-6 py-3.5 max-phone:px-3">{meta}</span>
          <span className="flex items-center justify-center border-x border-line px-3 py-3.5 text-muted">{label}</span>
          <span className="flex items-center px-6 py-3.5 max-phone:px-3">
            <PageIndicator current={currentPage} total={totalPages} />
          </span>
        </div>

        <div className="relative overflow-hidden border-b border-line">
          {texture}
          <div className="relative px-6 py-14 text-center max-phone:px-4 max-phone:py-10">{children}</div>
        </div>
      </>
    )
  }

  return (
    <>
      <div className="flex items-center justify-between gap-4 border-b border-line px-6 py-3.5 text-[12px] font-display leading-[1.5] tracking-normal text-faint max-phone:px-4">
        <span>
          <PageIndicator current={currentPage} total={totalPages} /> · {label}
        </span>
        <span className="hidden sm:inline">{meta}</span>
      </div>

      <div className="relative overflow-hidden border-b border-line">
        {texture}
        <div className="relative px-6 py-14 text-center max-phone:px-4 max-phone:py-10">{children}</div>
      </div>
    </>
  )
}

function Header({ version, stars }: { version: string; stars: string | null }) {
  return (
    <header className="absolute inset-x-0 top-0 z-50">
      <div className="wrap-x flex h-19 items-center justify-between gap-5">
        <a className="group inline-flex items-center gap-2.5" href="#top" aria-label="dient, back to top">
          <BrandMark />
          <span className="font-pixel text-[17px] font-normal tracking-[-0.01em] text-paper">dient</span>
          <span className="hidden rounded-full border border-line px-2 py-0.5 text-[12px] font-display leading-[1.5] tracking-normal text-gold sm:inline">
            {version}
          </span>
        </a>

        <nav className="hidden items-center gap-8 text-[14px] text-muted md:flex" aria-label="Primary">
          <a
            className="transition-colors hover:text-paper hover:underline underline-offset-[6px] decoration-accent/70"
            href="#showcase"
          >
            Showcase
          </a>
          <a
            className="transition-colors hover:text-paper hover:underline underline-offset-[6px] decoration-accent/70"
            href="#features"
          >
            Features
          </a>
          <a
            className="transition-colors hover:text-paper hover:underline underline-offset-[6px] decoration-accent/70"
            href="#download"
          >
            Download
          </a>
        </nav>

        <div className="flex items-center gap-3">
          <a
            className="hidden items-center gap-2 rounded-[10px] border border-line bg-panel/40 px-4 py-2.5 text-[13px] font-medium text-paper backdrop-blur-sm transition-colors hover:border-linebright hover:bg-panel/70 sm:inline-flex"
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
          >
            <GithubIcon className="h-3.5 w-3.5 text-paper" />
            github
            {stars ? <span className="text-accent">{stars}</span> : null}
          </a>
          <a
            className="inline-flex items-center gap-2 rounded-[10px] bg-paper px-4 py-2.5 text-[13px] font-medium text-bg transition-colors hover:bg-accent"
            href="#download"
          >
            download
            <DownloadIcon className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>
    </header>
  )
}

function Hero({ version, stars }: { version: string; stars: string | null }) {
  return (
    <section className="hero-bg relative overflow-hidden" aria-labelledby="hero-title">
      <TileField />
      <div className="pointer-events-none absolute inset-0 opacity-[0.12]" aria-hidden="true">
        <Dither seed={3} variant="glow" />
      </div>

      <div className="relative z-10 mx-auto w-[min(1120px,calc(100%-var(--gutter)*2))] pt-44 pb-0 text-center max-phone:pt-34">
        <span className="inline-flex items-center gap-2 rounded-full border border-linebright/70 bg-panel/65 px-3.5 py-1.5 text-[12px] font-display leading-[1.5] text-muted">
          <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
          <span>terminal data workspace</span>
          <span className="text-faint" aria-hidden="true">·</span>
          <span className="text-accent">agent-native</span>
        </span>

        <h1
          className="mx-auto mt-7 max-w-270 font-pixel text-[clamp(2.65rem,5.8vw,5rem)] leading-[1.02] font-normal tracking-[-0.02em] text-balance text-paper"
          id="hero-title"
        >
          Browse your stack.
          <br />
          <span className="text-accent">Right from the terminal.</span>
        </h1>

        <p className="mx-auto mt-6 max-w-142.5 text-[15px] leading-[1.85] [&_strong]:font-medium [&_strong]:text-paper">
          Keyboard-first client for <strong>Postgres</strong>, <strong>MySQL</strong>, <strong>SQLite</strong>,
          <strong>Redis</strong> &amp; <strong>RabbitMQ</strong>. Fuzzy-find tables, edit rows, let agents
          automate the rest — then back to your shell. Press <kbd>?</kbd> for shortcuts.
        </p>

        <div className="mt-8 flex flex-wrap justify-center gap-3 max-mini:flex-col max-mini:items-stretch">
          <a
            className="inline-flex items-center justify-center gap-2 rounded-[11px] bg-accent px-5 py-3 text-[14px] font-semibold text-bg transition-colors hover:bg-accentsoft"
            href="#download"
          >
            download {version}
            <DownloadIcon className="h-4 w-4" />
          </a>
          <a
            className="inline-flex items-center justify-center gap-2 rounded-[11px] border border-linebright/80 bg-panel/55 px-5 py-3 text-[14px] font-medium text-paper backdrop-blur-sm transition-colors hover:border-accent/60 hover:bg-panel/80"
            href={REPO_URL}
            target="_blank"
            rel="noreferrer"
          >
            <GithubIcon className="h-4 w-4 text-paper" />
            star on github
            {stars ? <span className="text-accent">{stars}</span> : null}
          </a>
        </div>
      </div>

      <div className="relative z-10 mt-27 flex w-full items-end justify-center max-phone:mt-16">
        <span className="h-0 flex-1 border-t border-line" aria-hidden="true" />
        <div className="relative w-[min(840px,calc(100%-var(--gutter)*2))] shrink-0 rounded-t-xl bg-bg">
          <span
            className="pointer-events-none absolute inset-x-0 top-0 bottom-3 rounded-t-xl border-x border-t border-line"
            aria-hidden="true"
          />
          <svg
            className="pointer-events-none absolute bottom-0 -left-3 h-3 w-3 overflow-visible text-line"
            viewBox="0 0 12 12"
            aria-hidden="true"
          >
            <path className="fill-bg" d="M12 0A12 12 0 0 1 0 12L12 12Z" />
            <path d="M12 0A12 12 0 0 1 0 12" fill="none" stroke="currentColor" />
          </svg>
          <svg
            className="pointer-events-none absolute -right-3 bottom-0 h-3 w-3 scale-x-[-1] overflow-visible text-line"
            viewBox="0 0 12 12"
            aria-hidden="true"
          >
            <path className="fill-bg" d="M12 0A12 12 0 0 1 0 12L12 12Z" />
            <path d="M12 0A12 12 0 0 1 0 12" fill="none" stroke="currentColor" />
          </svg>
          <div className="relative p-2.5">
            <div className="relative rounded-[10px] border border-line bg-panel/35 p-2 text-left shadow-[0_8px_24px_rgba(0,0,0,0.2)] backdrop-blur-[2px]">
              <div className="flex items-center justify-between gap-3 px-3 py-2.5 text-[12px] font-display leading-[1.5] tracking-normal text-faint">
                <span className="flex items-center gap-2">
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-accent shadow-[0_0_10px_rgba(158,196,159,0.7)]"
                    aria-hidden="true"
                  />
                  install in one command
                </span>
                <span className="hidden sm:inline">linux · macos</span>
              </div>
              <InstallCommand className="border border-line/80 bg-bg/70" />
            </div>
          </div>
        </div>
        <span className="h-0 flex-1 border-t border-line" aria-hidden="true" />
      </div>
    </section>
  )
}

function Showcase() {
  const [tab, setTab] = useState<"human" | "clanker">("human")

  return (
    <section className="relative overflow-hidden border-b border-line" id="showcase" aria-labelledby="showcase-title">
      <div className="wrap-x border-x border-line">
        <FramedHeading index="02 / 06" label="showcase" meta="projects connections grid" seed={3}>
          <SectionHeading
            kicker="the workspace"
            title={
              <span id="showcase-title">
                One screen. <span className="text-accent">Every engine.</span>
              </span>
            }
            copy="Projects, connections and tables on the left; a live data grid on the right. Vim keys, fuzzy jumps, and the status bar always in reach."
          />
        </FramedHeading>

        <div className="relative p-6 max-phone:p-4">
          <div className="mb-4 flex w-fit justify-center gap-2 rounded outline-2 outline-pink-50/10 outline-double p-2 mx-auto">
            {(["human", "clanker"] as const).map(t => (
              <button
                key={t}
                className={`inline-flex items-center gap-1.5 rounded px-4 py-2 text-[12px] font-display leading-[1.5] tracking-normal transition-colors shadow-[inset_0_1px_0_rgba(255,255,255,0.04),inset_0_-1px_0_rgba(0,0,0,0.3)] ${
                  tab === t
                    ? "bg-accent/15 text-accent shadow-[inset_0_2px_4px_rgba(0,0,0,0.4),inset_0_0_0_1px_var(--color-accent)] outline outline-accent/30 outline-double"
                    : "bg-[#0e1419] text-muted hover:text-paper shadow-[inset_0_1px_0_rgba(255,255,255,0.04),inset_0_-1px_0_rgba(0,0,0,0.3)]"
                }`}
                onClick={() => setTab(t)}
                type="button"
              >
                {t === "human" ? <UserIcon className="h-3.5 w-3.5" /> : <BotIcon className="h-3.5 w-3.5" />}
                <span>{t === "human" ? "human" : "clanker"}</span>
              </button>
            ))}
          </div>
          <figure className="relative m-0">
            <div className="relative overflow-hidden rounded outline outline-pink-50/10 border-line bg-[#12181d] p-2">
              <video
                key={tab}
                className="block h-auto w-full"
                src={tab === "human" ? "/human_use.mp4" : "/agent_use.mp4"}
                poster="/dient_latest.png"
                autoPlay
                muted
                loop
                playsInline
                width={1912}
                height={1153}
                aria-label={
                  tab === "human"
                    ? "Demo of dient: browsing tables, editing rows, running SQL."
                    : "Demo of dient: an agent automating queries, inserts, and TUI control."
                }
              />
              <noscript>
                <img
                className="block h-auto w-full rounded border-2 border-linebright"
                style={{ animation: "slideIn 0.3s ease-out" }}
                  src="/dient_latest.png"
                  alt="The dient terminal interface: a project tree on the left, the audit log data grid in the middle, and a status bar along the bottom."
                  width={1912}
                  height={1153}
                />
              </noscript>
            </div>
          </figure>
        </div>
      </div>
    </section>
  )
}

function Features() {
  return (
    <section className="relative overflow-hidden border-b border-line" id="features" aria-labelledby="features-title">
      <div className="wrap-x border-x border-line">
        <FramedHeading
          index="03 / 06"
          label="capabilities"
          meta="vim keys · fuzzy find · groups"
          variant="split"
          seed={4}
          aside={
            <>
              <span className="text-[13px] text-accentdim">[ 13 ]</span>
              <div className="space-y-2.5">
                <div className="border-t border-line pt-2.5 text-muted">keys</div>
                <div className="border-t border-line pt-2.5 text-muted">modes</div>
                <div className="border-t border-line pt-2.5 text-muted">workflows</div>
              </div>
              <span>no mouse required</span>
            </>
          }
        >
          <SectionHeading
            align="left"
            kicker="feature set"
            title={
              <span id="features-title">
                Keyboard first. <span className="text-accent">Nothing hidden.</span>
              </span>
            }
            copy="Everything you need to browse, edit and ship without leaving the terminal. The keyboard never has to move to a mouse."
          />
        </FramedHeading>

        <div className="px-6 py-10 max-phone:px-4 max-phone:py-8">
          <div className="grid grid-cols-3 gap-2 max-tablet:grid-cols-2 max-phone:grid-cols-1 outline p-1.5 outline-pink-50/10 rounded-md outline-double">
            {features.map((feature, index) => (
              <article
                className={`group flex min-h-57.5 flex-col rounded border border-line bg-panel/25 p-5 transition-all duration-200 hover:-translate-y-0.5 hover:border-linebright hover:bg-panel/45 ${
                  index === features.length - 1 && features.length % 3 === 1 ? "max-tablet:col-start-1 tablet:col-start-2" : ""
                }`}
                key={feature.index}
              >
                <div className="flex items-center justify-between text-[12px] font-display leading-[1.5] tracking-normal text-faint">
                  <span className={`inline-flex items-center gap-2 ${TINT[feature.category]}`}>
                    <span className="h-1 w-1 rounded-full bg-current" aria-hidden="true" />
                    {feature.category}
                  </span>
                  <span>{feature.index}</span>
                </div>
                <h3 className="mt-8 text-[17px] font-semibold tracking-tight text-paper">{feature.title}</h3>
                <p className="mt-2.5 flex-1 text-[13px] leading-[1.8] text-muted">{feature.description}</p>
                <div className="mt-5 flex flex-wrap gap-1.5">
                  {feature.keys.map(key => (
                    <kbd key={key}>{key}</kbd>
                  ))}
                </div>
              </article>
            ))}
          </div>

          <div className="col-span-full mt-1 flex justify-center text-[12px] font-display leading-[1.5] tracking-[0.35em] text-faint" aria-hidden="true">
            | _ |
          </div>

          <div className="mt-4 overflow-hidden rounded outline outline-pink-50/10 border border-line bg-panel/20 ring-1 ring-inset ring-[#2c363e]">
            <div className="border-b border-line px-5 py-3.5 text-[12px] font-display leading-[1.5] tracking-normal text-faint">
              also in the box
            </div>
            <div className="grid grid-cols-5 gap-px bg-line/70 max-tablet:grid-cols-3 max-phone:grid-cols-2 max-mini:grid-cols-1">
              {extras.map((extra, index) => (
                <div
                  className={`flex min-h-12 items-center justify-between gap-2 bg-bg/85 px-4 py-3 text-[12px] text-muted transition-colors before:flex-none before:text-[11px] before:text-accentdim before:content-['+'] hover:bg-panel hover:text-paper ${
                    index === extras.length - 1
                      ? (["col-start-3", "max-tablet:col-start-2", "max-phone:col-start-2"][
                          [5, 3, 2].findIndex((cols) => extras.length % cols === 1)
                        ] ?? "")
                      : ""
                  }`}
                  key={extra.label}
                >
                  <span className="flex-1">{extra.label}</span>
                  {extra.key ? <kbd className="flex-none">{extra.key}</kbd> : null}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

function Download({
  release,
  status,
  platform,
}: {
  release: ReturnType<typeof useLatestRelease>["release"]
  status: ReturnType<typeof useLatestRelease>["status"]
  platform: ReturnType<typeof detectPlatform>
}) {
  const version = release.tag === "latest" ? "latest" : release.tag

  return (
    <section className="relative overflow-hidden border-b border-line" id="download" aria-labelledby="download-title">
      <div className="wrap-x border-x border-line">
        <FramedHeading index="04 / 06" label="download" meta="linux · macos" variant="reverse" seed={5}>
          <SectionHeading
            kicker="get dient"
            title={
              <span id="download-title">
                Install it <span className="text-accent">in one line.</span>
              </span>
            }
            copy="Self-contained binaries for Linux and macOS. No runtime, no package manager, no browser."
          />
        </FramedHeading>

        <div className="px-6 py-10 max-phone:px-4 max-phone:py-8">
          <div className="mx-auto max-w-200 outline outline-pink-50/10 rounded-md outline-double p-2">
            <div className="overflow-hidden rounded border-b border-line bg-panel/30">
              <div className="flex items-center gap-2.25 border-b border-line px-5 py-4 text-[12px] font-display leading-[1.5] tracking-normal text-muted max-mini:flex-wrap">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    status === "error"
                      ? "animate-none bg-rose shadow-none"
                      : status === "loading"
                        ? "animate-pulse bg-warn shadow-[0_0_10px_rgba(196,193,158,0.4)] [animation-duration:1s]"
                        : "animate-pulse bg-accent shadow-[0_0_10px_rgba(158,196,159,0.55)]"
                  }`}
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
                  className="ml-auto text-[12px] tracking-normal text-gold normal-case max-mini:ml-0"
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
                      className={`grid grid-cols-[1.05fr_0.65fr_auto_auto_20px] items-center gap-3 border-line px-5 py-3.5 text-muted transition-colors duration-100 last:border-b-0 hover:bg-accent/5 hover:text-paper max-phone:grid-cols-[1fr_0.6fr_auto_18px] max-mini:grid-cols-[1fr_0.5fr_18px] ${
                        recommended ? "bg-accent/5.5 shadow-[inset_2px_0_0_var(--color-accent)]" : ""
                      }`}
                      href={asset.url}
                      key={asset.name}
                    >
                      <span className="text-[14px] text-paper">
                        {asset.os === "darwin" ? "macOS" : asset.os === "linux" ? "Linux" : "Unknown"}
                      </span>
                      <span className="text-[12px] font-display leading-[1.5] tracking-normal text-faint">
                        {asset.arch === "unknown" ? "—" : asset.arch}
                      </span>
                      {recommended ? (
                        <span className="justify-self-start rounded-full border border-accentdim px-2 py-0.5 text-[12px] font-display leading-[1.5] tracking-normal text-accent max-phone:hidden">
                          your machine
                        </span>
                      ) : (
                        <span
                          className="justify-self-start rounded-full border border-accentdim px-2 py-0.5 text-[12px] font-display leading-[1.5] tracking-normal text-accent invisible max-phone:hidden"
                          aria-hidden="true"
                        />
                      )}
                      <span className="text-right text-[11px] whitespace-nowrap text-faint max-mini:hidden">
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
                <p className="m-0 border-t border-line bg-rose/5 px-5 py-3 text-[12px] leading-[1.6] text-rose">
                  Live release metadata is unavailable right now. These links point at the latest published release on
                  GitHub.
                </p>
              ) : null}

              <div className="flex justify-between gap-3 px-5 py-3.5 text-[12px] font-display leading-[1.5] tracking-normal text-faint">
                <span>{status === "ready" ? formatDate(release.publishedAt) : "github releases"}</span>
                <a className="hover:text-accent" href={RELEASES_URL} target="_blank" rel="noreferrer">
                  all releases ↗
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

function Skills() {
  return (
    <section className="relative overflow-hidden border-b border-line" id="skills" aria-labelledby="skills-title">
      <div className="wrap-x border-x border-line">
        <FramedHeading index="05 / 06" label="skills" meta="agent · automation · json" variant="center" seed={6}>
          <SectionHeading
            kicker="agent skills"
            title={
              <span id="skills-title">
                Handover the <span className="text-accent">skill file.</span>
              </span>
            }
            copy="Your agent can handle the tedious parts. The dient CLI usage skill gives any agent JSON automation over Postgres, MySQL, SQLite, Redis and RabbitMQ — table edits, row changes, exports, connection checks, and live TUI control — through `dient app state`, `dient app actions` and `dient app do`."
          />
        </FramedHeading>

        <div className="px-6 py-10 max-phone:px-4 max-phone:py-8">
          <div className="grid grid-cols-[0.95fr_1.05fr] gap-3 max-tablet:grid-cols-1">
            <article className="overflow-hidden rounded border border-line bg-panel/25">
              <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3 text-[12px] font-display leading-[1.5] text-faint">
                <span className="inline-flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
                  skill file
                </span>
                <span>markdown · agent-ready</span>
              </div>
              <div className="p-5">
                <div className="text-[11px] font-display leading-[1.5] text-accentdim">docs / agent instructions</div>
                <h3 className="mt-2 break-all font-mono text-[15px] font-medium leading-[1.5] text-paper">
                  dient-usage-skill.md
                </h3>
                <p className="mt-3 max-w-[58ch] text-[13px] leading-[1.8] text-muted">
                  A curated skill for the headless dient CLI. It covers command groups, exit codes, confirmation guards,
                  and a safe workflow for inspecting and changing data without tmux or key injection.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-between gap-4 border-t border-line pt-4">
                  <span className="text-[12px] font-display leading-[1.5] text-faint">commands · guards · workflow</span>
                  <a
                    className="inline-flex items-center gap-2 border border-accentdim/70 px-3 py-2 text-[12px] font-display leading-[1.5] text-accent transition-colors hover:border-accent hover:bg-accent/5 hover:text-accentsoft"
                    href="https://github.com/xonoxc/dient/blob/main/docs/dient-usage-skill.md"
                    target="_blank"
                    rel="noreferrer"
                  >
                    open skill file <span aria-hidden="true">↗</span>
                  </a>
                </div>
              </div>
            </article>

            <article className="overflow-hidden rounded border border-line bg-panel/25">
              <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3 text-[12px] font-display leading-[1.5] text-faint">
                <h3 className="font-display text-paper">agent capabilities</h3>
                <span>06 actions</span>
              </div>
              <ol className="divide-y divide-line/80 px-5">
                {SKILL_ACTIONS.map((action, index) => (
                  <li className="grid grid-cols-[32px_1fr] items-start gap-3 py-3" key={action.title}>
                    <span className="pt-0.5 font-display text-[11px] leading-[1.5] tabular-nums text-accentdim">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-[13px] font-medium text-paper">{action.title}</span>
                      <span className="text-[13px] leading-[1.6] text-muted">{action.detail}</span>
                    </div>
                  </li>
                ))}
              </ol>
            </article>
          </div>
        </div>
      </div>
    </section>
  )
}

function Footer({ version }: { version: string }) {
  return (
    <footer className="relative overflow-hidden bg-[linear-gradient(180deg,var(--color-bg),#141a20_100%)]">
      <div className="h-16 border-b border-line opacity-70" aria-hidden="true">
        <Dither seed={2} />
      </div>
      <div className="wrap-x py-14 max-phone:py-10">
        <div className="grid grid-cols-[1.5fr_0.7fr_0.7fr_1fr] gap-10 max-tablet:grid-cols-2 max-phone:grid-cols-1">
          <div className="max-phone:col-span-full">
            <a className="inline-flex items-center gap-2.5" href="#top">
              <BrandMark />
              <span className="font-pixel text-[16px] font-normal tracking-[-0.01em] text-paper">dient</span>
              <span className="rounded-full border border-line px-2 py-0.5 text-[12px] font-display leading-[1.5] tracking-normal text-gold">
                {version}
              </span>
            </a>
            <p className="mt-4 max-w-[36ch] text-[13px] leading-[1.85] text-muted">
              A database client for the terminal. Built with OpenTUI, Effect and Bun.
            </p>
          </div>

          <div>
            <h2 className="mb-4 text-[11px] font-medium tracking-[0.16em] text-faint">project</h2>
            <div className="flex flex-col gap-2.5 text-[12px] text-muted">
              <a className="transition-colors hover:text-accent hover:underline underline-offset-2 decoration-accent/60" href={REPO_URL} target="_blank" rel="noreferrer">
                github ↗
              </a>
              <a className="transition-colors hover:text-accent hover:underline underline-offset-2 decoration-accent/60" href={RELEASES_URL} target="_blank" rel="noreferrer">
                releases ↗
              </a>
              <a
                className="transition-colors hover:text-accent hover:underline underline-offset-2 decoration-accent/60"
                href={`${REPO_URL}/issues`}
                target="_blank"
                rel="noreferrer"
              >
                issues ↗
              </a>
            </div>
          </div>

          <div>
            <h2 className="mb-4 text-[11px] font-medium tracking-[0.16em] text-faint">install</h2>
            <div className="flex flex-col gap-2.5 text-[12px] text-muted">
              <a
                className="transition-colors hover:text-accent hover:underline underline-offset-2 decoration-accent/60"
                href="#download"
              >
                Download
              </a>
              <a
                className="transition-colors hover:text-accent hover:underline underline-offset-2 decoration-accent/60"
                href="https://raw.githubusercontent.com/xonoxc/dient/main/install.sh"
                target="_blank"
                rel="noreferrer"
              >
                install.sh ↗
              </a>
              <a
                className="transition-colors hover:text-accent hover:underline underline-offset-2 decoration-accent/60"
                href="#features"
              >
                Features
              </a>
            </div>
          </div>

          <div className="flex flex-col items-end gap-2 text-right text-[12px] text-faint max-tablet:col-span-full max-tablet:flex-row max-tablet:flex-wrap max-tablet:items-center max-tablet:justify-start max-tablet:gap-x-5 max-tablet:border-t max-tablet:border-line max-tablet:pt-5 max-tablet:text-left max-mini:flex-col max-mini:items-start max-mini:gap-1.5">
            <span className="tracking-[0.06em]">renderer · opentui</span>
            <span className="tracking-[0.06em]">effect · bun</span>
            <span className="tracking-[0.06em]">single binary</span>
          </div>
        </div>

        <div className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-line pt-6 text-[12px] text-faint max-phone:mt-8">
          <span>© 2026 dient</span>
          <span className="tracking-[0.08em]">a database client for the terminal</span>
          <a className="text-muted transition-colors hover:text-accent" href="#top">
            back to top ↑
          </a>
        </div>
      </div>
    </footer>
  )
}

function App() {
  const { status, release } = useLatestRelease()
  const platform = useMemo(() => detectPlatform(), [])
  const stars = release.stars && release.stars > 0 ? formatStars(release.stars) : null
  const version = release.tag === "latest" ? "latest" : release.tag

  return (
    <>
      <div className="relative" id="top">
        <Header version={version} stars={stars} />

        <main id="main">
          <Hero version={version} stars={stars} />
          <Showcase />

          <div className="group overflow-hidden border-b border-line bg-panel/20" aria-hidden="true">
            <div className="flex w-max animate-ticker group-hover:[animation-play-state:paused] motion-reduce:w-auto motion-reduce:flex-wrap motion-reduce:animate-none">
              {[0, 1].map(copy => (
                <div className="flex items-center motion-reduce:flex-wrap" key={copy}>
                  {TICKER.map(item => (
                    <span
                      className="inline-flex items-center gap-3 px-6 py-2.5 text-[12px] font-display leading-[1.5] tracking-normal whitespace-nowrap text-faint max-phone:px-4"
                      key={item}
                    >
                      <span className="text-[11px] text-accentdim" aria-hidden="true">
                        ▚
                      </span>
                      {item}
                    </span>
                  ))}
                </div>
              ))}
            </div>
          </div>

          <section
            className="border-b border-line bg-[linear-gradient(180deg,var(--color-bgsoft),var(--color-bg)_72%)]"
            aria-label="How dient moves data"
          >
            <div className="wrap-x py-24 max-phone:py-16">
              <DataFlow />
            </div>
          </section>

          <Features />
          <Download release={release} status={status} platform={platform} />
          <Skills />
        </main>

        <Footer version={version} />
      </div>
    </>
  )
}

export default App
