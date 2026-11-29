/**
 * Build the `ssl` options for the SQL drivers from stored file paths.
 *
 * Certificates live in the filesystem rather than the config database: a PEM
 * in SQLite would be hard to rotate and easy to leak in a backup. The reader is
 * injected so the mapping is unit-testable without touching disk.
 */
export interface TlsFileConfig {
  readonly tls?: boolean
  readonly tlsCa?: string
  readonly tlsCert?: string
  readonly tlsKey?: string
  readonly tlsRejectUnauthorized?: boolean
}

export interface TlsOptions {
  readonly ca?: string
  readonly cert?: string
  readonly key?: string
  readonly rejectUnauthorized: boolean
}

export const buildTlsOptions = (
  config: TlsFileConfig,
  read: (path: string) => string
): TlsOptions | undefined => {
  if (config.tls !== true) return undefined
  return {
    ...(config.tlsCa ? { ca: read(config.tlsCa) } : {}),
    ...(config.tlsCert ? { cert: read(config.tlsCert) } : {}),
    ...(config.tlsKey ? { key: read(config.tlsKey) } : {}),
    /* Verification is the default; only an explicit `false` opts out. */
    rejectUnauthorized: config.tlsRejectUnauthorized !== false,
  }
}
