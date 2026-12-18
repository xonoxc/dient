/**
 * Output envelope writers and the small generic human renderer.
 *
 * JSON mode always emits exactly one document: `{"ok":true,"data":…}` on
 * success or `{"ok":false,"error":{…}}` on failure. Raw output (export bytes,
 * help text) bypasses the envelope and is written by the command itself.
 */
import { Effect } from "effect"
import { jsonSafe } from "./json"
import type { CliContext } from "./context"
import { CliFailure, type CliErrorCode } from "./errors"

interface ErrorBody {
  readonly code: CliErrorCode
  readonly message: string
  readonly hint?: string
}

const errorBody = (failure: CliFailure): ErrorBody =>
  failure.hint === undefined
    ? { code: failure.code, message: failure.message }
    : { code: failure.code, message: failure.message, hint: failure.hint }

const encode = (value: unknown, pretty: boolean): string =>
  JSON.stringify(jsonSafe(value), null, pretty ? 2 : undefined) + "\n"

export const emitSuccess = (ctx: CliContext, data: unknown): Effect.Effect<void> =>
  ctx.human
    ? ctx.reporter.stdout(renderHuman(data))
    : ctx.reporter.stdout(encode({ ok: true, data }, ctx.pretty))

export const emitFailure = (ctx: CliContext, failure: CliFailure): Effect.Effect<void> =>
  ctx.human
    ? ctx.reporter.stderr(
        [`dient: ${failure.message}`, ...(failure.hint === undefined ? [] : [`dient: hint: ${failure.hint}`])].join("\n") + "\n"
      )
    : ctx.reporter.stdout(encode({ ok: false, error: errorBody(failure) }, ctx.pretty))

/** Raw stdout path (export without --out, and similar). */
export const emitRaw = (ctx: CliContext, text: string): Effect.Effect<void> => ctx.reporter.stdout(text)

const cellText = (value: unknown): string => {
  if (value === null || value === undefined) return ""
  if (value instanceof Date) return value.toISOString()
  if (typeof value === "object") return JSON.stringify(jsonSafe(value)) ?? String(value)
  return String(value)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype

const renderTable = (rows: ReadonlyArray<Record<string, unknown>>): string => {
  const columns = [...new Set(rows.flatMap(row => Object.keys(row)))]
  const widths = columns.map(column => Math.max(column.length, ...rows.map(row => cellText(row[column]).length)))
  const line = (cells: ReadonlyArray<string>): string =>
    `| ${cells.map((cell, index) => cell.padEnd(widths[index]!)).join(" | ")} |`
  const rule = `| ${widths.map(width => "-".repeat(width)).join(" | ")} |`
  return [line(columns), rule, ...rows.map(row => line(columns.map(column => cellText(row[column]))))].join("\n") + "\n"
}

/**
 * Generic human rendering: lists of records become aligned tables, arrays of
 * strings one per line, everything else pretty-printed JSON.
 */
export const renderHuman = (value: unknown): string => {
  if (typeof value === "string") return value.endsWith("\n") ? value : value + "\n"
  if (value === null || typeof value === "boolean" || typeof value === "number") return String(value) + "\n"
  if (Array.isArray(value)) {
    if (value.every(item => typeof item === "string")) return value.join("\n") + "\n"
    if (value.every(isRecord)) return renderTable(value) + "\n"
    return JSON.stringify(jsonSafe(value), null, 2) + "\n"
  }
  if (isRecord(value)) return JSON.stringify(jsonSafe(value), null, 2) + "\n"
  return String(value) + "\n"
}