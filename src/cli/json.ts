/**
 * JSON-safe encoding for CLI output.
 *
 * Drivers return a mix of plain values, Dates, bigints and byte buffers; a
 * naive JSON.stringify would throw on BigInt/cycles and silently drop
 * `undefined`. Everything a command emits goes through `jsonSafe` first, so
 * the envelope is always serializable and lossy values are visible
 * (`"NaN"`, base64 bytes) instead of crashing the process.
 */
const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const isBytes = (value: unknown): value is Uint8Array => value instanceof Uint8Array

export const jsonSafe = (value: unknown, seen: WeakSet<object> = new WeakSet()): unknown => {
  if (value === null) return null

  const type = typeof value
  if (type === "string" || type === "boolean") return value
  if (type === "number") return Number.isFinite(value as number) ? value : String(value)
  if (type === "bigint") return (value as bigint).toString()
  if (type === "undefined") return undefined

  if (value instanceof Date) return Number.isNaN(value.getTime()) ? String(value) : value.toISOString()
  if (isBytes(value)) return { $type: "bytes", base64: Buffer.from(value).toString("base64") }

  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]"
    seen.add(value)
    const items = value.map(item => (item === undefined ? null : jsonSafe(item, seen)))
    seen.delete(value)
    return items
  }

  if (isPlainObject(value)) {
    if (seen.has(value)) return "[Circular]"
    seen.add(value)
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      const safe = jsonSafe(item, seen)
      if (safe !== undefined) output[key] = safe
    }
    seen.delete(value)
    return output
  }

  if (typeof value === "object") {
    const candidate = value as { toJSON?: () => unknown }
    if (typeof candidate.toJSON === "function") {
      try {
        return jsonSafe(candidate.toJSON(), seen)
      } catch {
        return String(value)
      }
    }
    return String(value)
  }

  return String(value)
}