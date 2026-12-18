/**
 * Password handling for anything that echoes a connection. Stored connections
 * keep the key but never the secret; URIs in error messages get the userinfo
 * password masked before the string reaches a human or the JSON envelope.
 */
export const redactConnection = <T extends { password?: string | null }>(connection: T): T => {
  if (typeof connection.password !== "string") return connection
  if (connection.password === "") return connection
  return { ...connection, password: "***" }
}

/**
 * Mask the password in a URL (`postgres://u:s@host/db` → `postgres://u:***@host/db`).
 * Non-URL values (SQLite paths, plain host:port) have no userinfo to redact.
 */
export const redactUri = (uri: string): string => {
  try {
    const url = new URL(uri)
    if (url.password === "") return uri
    url.password = "***"
    return url.toString()
  } catch {
    // Not an absolute URL; fall back to masking anything that looks like
    // `scheme://user:password@` without touching the rest of the string.
    return uri.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#\s]*:)([^@/\s]*)(@)/, "$1***$3")
  }
}