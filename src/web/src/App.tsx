import { useMemo } from "react"
import dientScreenshot from "./assets/dient.png"
import { Dither } from "./components/Dither"
import { InstallCommand } from "./components/InstallCommand"
import { TerminalPreview } from "./components/TerminalPreview"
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

function Header({ version, stars }: { version: string; stars: string | null }) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a className="brand" href="#top" aria-label="dient, back to top">
          <span className="brand-mark" aria-hidden="true">
            ▚
          </span>
          <span>dient</span>
          <span className="brand-version">{version}</span>
        </a>
        <nav className="topnav" aria-label="Primary">
          <a className="nav-link" href="#features">
            features
          </a>
          <a className="nav-link" href="#download">
            download
          </a>
          <a className="gh" href={REPO_URL} target="_blank" rel="noreferrer">
            <span aria-hidden="true">★</span> github
            {stars ? <span className="gh-count">{stars}</span> : null}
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
    <div className="site" id="top">
      <a className="skip-link" href="#main">
        skip to content
      </a>

      <Header version={version} stars={stars} />

      <main id="main">
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-inner">
            <div className="hero-copy">
              <p className="eyebrow">terminal database client</p>
              <h1 id="hero-title">
                <span className="line">browse your</span>
                <span className="line mint">database.</span>
                <span className="line">stay in your</span>
                <span className="line mint">
                  terminal.
                  <span className="cursor" aria-hidden="true" />
                </span>
              </h1>
              <p className="lede">
                dient is a keyboard-first client for <strong>MySQL</strong>, <strong>PostgreSQL</strong>,{" "}
                <strong>SQLite</strong>, <strong>Redis</strong> and <strong>RabbitMQ</strong>. Fuzzy finding,
                Vim-style keys, and zero browser tabs.
              </p>

              <div className="hero-actions">
                <a className="btn btn-primary" href="#download">
                  <span aria-hidden="true">↓</span> download
                  <span className="btn-meta">{version}</span>
                </a>
                <a className="btn" href={REPO_URL} target="_blank" rel="noreferrer">
                  <span aria-hidden="true">★</span> star on github
                  {stars ? <span className="btn-meta">{stars}</span> : null}
                </a>
              </div>

              <div className="install">
                <div className="install-head">
                  <span>install</span>
                  <span>linux · macos</span>
                </div>
                <InstallCommand />
              </div>
            </div>

            <TerminalPreview />
          </div>
        </section>

        <section className="showcase" aria-labelledby="showcase-title">
          <div className="showcase-inner">
            <h2 className="visually-hidden" id="showcase-title">
              dient in the terminal
            </h2>
            <figure className="screenshot">
              <div className="screenshot-frame">
                <div className="screenshot-bar">
                  <span className="preview-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="path">dient — explorer</span>
                  <span className="screenshot-size">live grid</span>
                </div>
                <img
                  src={dientScreenshot}
                  alt="The dient terminal interface: a project tree on the left, a data grid in the middle, and a status bar along the bottom."
                  width={1890}
                  height={1123}
                  loading="lazy"
                />
              </div>
              <figcaption className="figcaption">
                <span>
                  <span className="mint">FIG. 02</span> — the grid
                </span>
                <span>orders, paging and the status bar</span>
              </figcaption>
            </figure>
          </div>
        </section>

        <div className="dither-band" aria-hidden="true">
          <Dither seed={1} />
        </div>

        <section className="section" id="features" aria-labelledby="features-title">
          <div className="section-inner">
            <div className="section-head">
              <span className="section-index">01</span>
              <h2 id="features-title">features</h2>
              <p>
                Everything you need to browse, edit and ship without leaving the terminal. The keyboard never has to
                move to a mouse.
              </p>
            </div>

            <div className="feature-grid">
              {features.map(feature => (
                <article className="feature" key={feature.index}>
                  <div className="feature-top">
                    <span>{feature.index}</span>
                    <span className="glyph" aria-hidden="true">
                      ▸
                    </span>
                  </div>
                  <h3>{feature.title}</h3>
                  <p>{feature.description}</p>
                  <div className="keys">
                    {feature.keys.map(key => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </div>
                </article>
              ))}
            </div>

            <div className="extras">
              <div className="extras-head">also in the box</div>
              <div className="extras-list">
                {extras.map(extra => (
                  <div className="extra" key={extra.label}>
                    <span>{extra.label}</span>
                    {extra.key ? <kbd>{extra.key}</kbd> : null}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="section" id="download" aria-labelledby="download-title">
          <div className="section-inner">
            <div className="section-head">
              <span className="section-index">02</span>
              <h2 id="download-title">download</h2>
              <p>Self-contained binaries for Linux and macOS. No runtime, no package manager, no browser.</p>
            </div>

            <div className="download-grid">
              <div className="release-card">
                <div className="release-top">
                  <span className={`status-dot ${status}`} aria-hidden="true" />
                  <span>
                    {status === "error"
                      ? "release feed offline"
                      : status === "loading"
                        ? "fetching latest release"
                        : "latest release"}
                  </span>
                  <span className="release-tag" aria-live="polite">
                    {version}
                  </span>
                </div>

                <div className="assets">
                  {release.assets.map(asset => {
                    const recommended = isRecommended(asset, platform)
                    return (
                      <a className={`asset${recommended ? " recommended" : ""}`} href={asset.url} key={asset.name}>
                        <span className="asset-os">
                          {asset.os === "darwin" ? "macOS" : asset.os === "linux" ? "Linux" : "Unknown"}
                        </span>
                        <span className="asset-arch">{asset.arch === "unknown" ? "—" : asset.arch}</span>
                        {recommended ? (
                          <span className="asset-match">your machine</span>
                        ) : (
                          <span className="asset-match placeholder" aria-hidden="true" />
                        )}
                        <span className="asset-size">{formatSize(asset.size)}</span>
                        <span className="asset-arrow" aria-hidden="true">
                          ↓
                        </span>
                      </a>
                    )
                  })}
                </div>

                {status === "error" ? (
                  <p className="release-note">
                    Live release metadata is unavailable right now. These links point at the latest published release
                    on GitHub.
                  </p>
                ) : null}

                <div className="release-foot">
                  <span>{status === "ready" ? formatDate(release.publishedAt) : "github releases"}</span>
                  <a href={RELEASES_URL} target="_blank" rel="noreferrer">
                    all releases ↗
                  </a>
                </div>
              </div>

              <aside className="install-card">
                <h3>one command</h3>
                <p>
                  The installer detects your OS and architecture, downloads the matching binary, and puts{" "}
                  <code>dient</code> on your PATH.
                </p>
                <InstallCommand />
                <ul className="reqs">
                  <li>
                    <span>01</span> Linux or macOS, x64 or arm64
                  </li>
                  <li>
                    <span>02</span> A truecolor terminal
                  </li>
                  <li>
                    <span>03</span> Bun 1.3+ only to build from source
                  </li>
                </ul>
                <a
                  className="text-link"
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

      <footer className="footer">
        <div className="footer-dither" aria-hidden="true">
          <Dither seed={2} />
        </div>
        <div className="footer-inner">
          <div className="footer-grid">
            <div className="footer-brand">
              <a className="brand" href="#top">
                <span className="brand-mark" aria-hidden="true">
                  ▚
                </span>
                <span>dient</span>
              </a>
              <p>A database client for the terminal. Built with OpenTUI, Effect and Bun.</p>
            </div>
            <div>
              <h4>project</h4>
              <div className="footer-links">
                <a href={REPO_URL} target="_blank" rel="noreferrer">
                  github ↗
                </a>
                <a href={RELEASES_URL} target="_blank" rel="noreferrer">
                  releases ↗
                </a>
                <a href={`${REPO_URL}/issues`} target="_blank" rel="noreferrer">
                  issues ↗
                </a>
              </div>
            </div>
            <div>
              <h4>install</h4>
              <div className="footer-links">
                <a href="#download">download</a>
                <a
                  href="https://raw.githubusercontent.com/xonoxc/dient/main/install.sh"
                  target="_blank"
                  rel="noreferrer"
                >
                  install.sh ↗
                </a>
                <a href="#features">features</a>
              </div>
            </div>
            <div className="footer-meta">
              <span>renderer · opentui</span>
              <span>version · {version}</span>
              <a href="#top">back to top ↑</a>
              <span>© 2026 dient</span>
            </div>
          </div>

          <div className="wordmark" aria-hidden="true">
            <span className="wordmark-text">dient</span>
            <span className="wordmark-meta">a database client for the terminal</span>
          </div>
        </div>
      </footer>
    </div>
  )
}

export default App
