import { useEffect, useState } from "react"

export const REPO = "xonoxc/dient"
export const REPO_URL = `https://github.com/${REPO}`
export const RELEASES_URL = `${REPO_URL}/releases`
export const RELEASES_LATEST_URL = `${REPO_URL}/releases/latest`
export const INSTALL_COMMAND = "curl -fsSL https://raw.githubusercontent.com/xonoxc/dient/main/install.sh | sh"

export type AssetOS = "linux" | "darwin" | "unknown"
export type AssetArch = "x64" | "arm64" | "unknown"

export type ReleaseAsset = {
  name: string
  size: number
  url: string
  os: AssetOS
  arch: AssetArch
}

export type Release = {
  tag: string
  version: string
  publishedAt: string | null
  assets: ReleaseAsset[]
  stars: number | null
}

export type ReleaseState = {
  status: "loading" | "ready" | "error"
  release: Release
}

const API_ROOT = `https://api.github.com/repos/${REPO}`
const CACHE_KEY = "dient.latest-release.v1"
const CACHE_TTL = 5 * 60 * 1000

const ASSET_NAMES = ["dient-linux-x64", "dient-linux-arm64", "dient-darwin-x64", "dient-darwin-arm64"] as const

type GitHubAsset = {
  name: string
  size: number
  browser_download_url: string
}

type GitHubRelease = {
  tag_name: string
  published_at: string | null
  assets: GitHubAsset[]
}

type GitHubRepo = {
  stargazers_count: number
}

type CachedRelease = {
  at: number
  release: Release
}

function classify(name: string): Pick<ReleaseAsset, "os" | "arch"> {
  const os: AssetOS = name.includes("linux") ? "linux" : name.includes("darwin") ? "darwin" : "unknown"
  const arch: AssetArch = name.endsWith("arm64") ? "arm64" : name.endsWith("x64") ? "x64" : "unknown"
  return { os, arch }
}

function fallbackAsset(name: string): ReleaseAsset {
  return {
    name,
    size: 0,
    url: `${RELEASES_LATEST_URL}/download/${name}`,
    ...classify(name),
  }
}

export function fallbackRelease(): Release {
  return {
    tag: "latest",
    version: "latest",
    publishedAt: null,
    stars: null,
    assets: ASSET_NAMES.map(fallbackAsset),
  }
}

function normalizeRelease(data: GitHubRelease, stars: number | null): Release {
  const byName = new Map(data.assets.map(asset => [asset.name, asset]))
  const assets = ASSET_NAMES.map(name => {
    const asset = byName.get(name)
    return {
      name,
      size: asset?.size ?? 0,
      url: asset?.browser_download_url ?? `${REPO_URL}/releases/download/${data.tag_name}/${name}`,
      ...classify(name),
    }
  })

  return {
    tag: data.tag_name,
    version: data.tag_name.replace(/^v/, ""),
    publishedAt: data.published_at,
    assets,
    stars,
  }
}

async function loadRelease(signal: AbortSignal): Promise<Release> {
  const headers = { Accept: "application/vnd.github+json" }
  const [releaseResult, repoResult] = await Promise.allSettled([
    fetch(`${API_ROOT}/releases/latest`, { headers, signal }),
    fetch(API_ROOT, { headers, signal }),
  ])

  if (releaseResult.status !== "fulfilled" || !releaseResult.value.ok) {
    throw new Error(
      `GitHub release request failed with ${releaseResult.status === "fulfilled" ? releaseResult.value.status : "a network error"}`
    )
  }

  const data = (await releaseResult.value.json()) as GitHubRelease
  let stars: number | null = null

  if (repoResult.status === "fulfilled" && repoResult.value.ok) {
    const repo = (await repoResult.value.json()) as GitHubRepo
    stars = repo.stargazers_count
  }

  return normalizeRelease(data, stars)
}

function readCache(): Release | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const cached = JSON.parse(raw) as CachedRelease
    if (Date.now() - cached.at > CACHE_TTL) return null
    if (
      !cached.release ||
      !Array.isArray(cached.release.assets) ||
      cached.release.assets.length !== ASSET_NAMES.length
    ) {
      return null
    }
    return cached.release
  } catch {
    return null
  }
}

function writeCache(release: Release) {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), release }))
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the live data still renders.
  }
}

export function useLatestRelease(): ReleaseState {
  const [state, setState] = useState<ReleaseState>(() => {
    const cached = readCache()
    if (cached) return { status: "ready", release: cached }
    return { status: "loading", release: fallbackRelease() }
  })

  useEffect(() => {
    if (state.status !== "loading") return

    const controller = new AbortController()
    let active = true

    loadRelease(controller.signal)
      .then(release => {
        if (!active) return
        writeCache(release)
        setState({ status: "ready", release })
      })
      .catch(() => {
        if (!active) return
        setState({ status: "error", release: fallbackRelease() })
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [state.status])

  return state
}

export type Platform = {
  os: "linux" | "darwin" | "unknown"
  arch: "x64" | "arm64"
}

type NavigatorUAData = {
  platform?: string
  architecture?: string
}

export function detectPlatform(): Platform {
  if (typeof navigator === "undefined") return { os: "unknown", arch: "x64" }

  const data = (navigator as Navigator & { userAgentData?: NavigatorUAData }).userAgentData
  const ua = navigator.userAgent
  const platform = (data?.platform || navigator.platform || "").toLowerCase()
  const isMac = platform.includes("mac") || /mac os x|macintosh/.test(ua)
  const isLinux = platform.includes("linux") || /linux/.test(ua)
  const os = isMac ? "darwin" : isLinux ? "linux" : "unknown"
  const explicitArm = data?.architecture === "arm" || /aarch64|arm64|armv8/.test(ua)
  const explicitX64 = /x86|amd64/.test(data?.architecture ?? "")

  // Apple silicon is the default Mac assumption: Safari freezes the Intel string
  // in its user agent, so an explicit Chromium architecture is the only signal.
  const arch: Platform["arch"] = explicitArm ? "arm64" : isMac ? (explicitX64 ? "x64" : "arm64") : "x64"

  return { os, arch }
}

export function isRecommended(asset: ReleaseAsset, platform: Platform): boolean {
  return asset.os === platform.os && asset.arch === platform.arch
}

export function formatSize(bytes: number): string {
  if (!bytes) return "—"
  const mb = bytes / 1_000_000
  if (mb >= 1000) return `${(mb / 1000).toFixed(2)} GB`
  return `${mb.toFixed(1)} MB`
}

export function formatStars(stars: number | null): string | null {
  if (stars === null) return null
  if (stars < 1000) return String(stars)
  const value = stars / 1000
  return `${value >= 10 ? Math.round(value) : value.toFixed(1).replace(/\.0$/, "")}k`
}

export function formatDate(iso: string | null): string {
  if (!iso) return "latest release"
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(iso))
}
