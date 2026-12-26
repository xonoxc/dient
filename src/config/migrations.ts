import { Effect } from "effect"
import type { SqlError } from "effect/sql/SqlError"
import type { SqliteClient } from "@effect/sql-sqlite-bun"

/**
 * Schema migrations for the SQLite config database.
 *
 * This is a hand-rolled alternative to the @effect/sql Migrator helper: the
 * config DB only has a couple of DDL statements, and a plain ordered list is
 * easier to read than a loader configuration. The `_migrations` history table
 * tracks which migrations already ran, so `runMigrations` is idempotent
 * across app restarts and safe to retry if a migration fails midway.
 */

/**
 * A single migration. `id` is the ordering key (applied from lowest to
 * highest); `name` is a human-readable label stored in the history table for
 * debugging. Once a migration's `id` is recorded, it never runs again.
 */
export interface Migration {
  readonly id: number
  readonly name: string
  readonly up: (sql: SqliteClient.SqliteClient) => Effect.Effect<void, SqlError>
}

export const migrations: ReadonlyArray<Migration> = [
  {
    id: 1,
    name: "create-config-tables",
    up: sql =>
      Effect.gen(function* () {
        /* Column names are the snake_case form of the camelCase keys passed
           to sql.insert/sql.update (the client's transformQueryNames maps
           them automatically), so they must line up exactly with the domain
           schemas in @/domain. Optional connection fields are nullable
           TEXT/INTEGER columns. */
        yield* sql`CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL
        )`
        yield* sql`CREATE TABLE IF NOT EXISTS databases (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          engine TEXT NOT NULL
        )`
        yield* sql`CREATE TABLE IF NOT EXISTS connections (
          id TEXT PRIMARY KEY,
          database_id TEXT NOT NULL REFERENCES databases(id) ON DELETE CASCADE,
          host TEXT,
          port INTEGER,
          user TEXT,
          password TEXT,
          filename TEXT,
          default_database TEXT
        )`
      }),
  },
  {
    id: 2,
    name: "add-redis-tls",
    up: sql => sql`ALTER TABLE connections ADD COLUMN tls INTEGER`,
  },
  {
    id: 3,
    name: "add-connection-guards",
    up: sql =>
      Effect.gen(function* () {
        yield* sql`ALTER TABLE connections ADD COLUMN read_only INTEGER`
        yield* sql`ALTER TABLE connections ADD COLUMN query_timeout_ms INTEGER`
      }),
  },
  {
    id: 4,
    name: "create-query-history",
    up: sql =>
      Effect.gen(function* () {
        yield* sql`CREATE TABLE IF NOT EXISTS query_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
          sql TEXT NOT NULL,
          executed_at TEXT NOT NULL,
          duration_ms INTEGER
        )`
        yield* sql`CREATE INDEX IF NOT EXISTS query_history_connection ON query_history(connection_id, id DESC)`
      }),
  },
  {
    id: 5,
    name: "create-settings",
    up: sql =>
      sql`CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`,
  },
  {
    id: 6,
    name: "add-sql-tls-files",
    up: sql =>
      Effect.gen(function* () {
        yield* sql`ALTER TABLE connections ADD COLUMN tls_ca TEXT`
        yield* sql`ALTER TABLE connections ADD COLUMN tls_cert TEXT`
        yield* sql`ALTER TABLE connections ADD COLUMN tls_key TEXT`
        yield* sql`ALTER TABLE connections ADD COLUMN tls_reject_unauthorized INTEGER`
      }),
  },
  {
    id: 7,
    name: "create-activity-log",
    up: sql =>
      Effect.gen(function* () {
        /* CLI commands append a row after mutating data so an already-running
           TUI can refresh the affected view even when the target database is
           not the config database. No foreign keys: activity is historical
           and must survive deleting the connection it refers to. */
        yield* sql`CREATE TABLE IF NOT EXISTS activity_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL,
          action TEXT NOT NULL,
          connection_id TEXT,
          database_id TEXT,
          detail TEXT,
          created_at TEXT NOT NULL
        )`
        yield* sql`CREATE INDEX IF NOT EXISTS activity_log_id ON activity_log(id DESC)`
      }),
  },
  {
    id: 8,
    name: "create-app-control",
    up: sql =>
      Effect.gen(function* () {
        /* A running TUI publishes its complete, anonymous-to-secrets state into
           app_sessions and polls app_commands for operations from the CLI. The
           session row is deleted on a clean exit, and heartbeat age filters
           crashed sessions in the CLI. */
        yield* sql`CREATE TABLE IF NOT EXISTS app_sessions (
          session_id TEXT PRIMARY KEY,
          pid INTEGER NOT NULL,
          started_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          screen TEXT,
          snapshot TEXT NOT NULL
        )`
        yield* sql`CREATE INDEX IF NOT EXISTS app_sessions_updated_at ON app_sessions(updated_at DESC)`
        /* Commands are scoped to one session and survive until that session
           acknowledges them. A failed acknowledgement keeps the error text so
           the CLI can report it with a stable envelope. */
        yield* sql`CREATE TABLE IF NOT EXISTS app_commands (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL REFERENCES app_sessions(session_id) ON DELETE CASCADE,
          action TEXT NOT NULL,
          args TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          result TEXT,
          error TEXT,
          created_at TEXT NOT NULL,
          completed_at TEXT
        )`
        yield* sql`CREATE INDEX IF NOT EXISTS app_commands_session_status ON app_commands(session_id, status, id)`
        /* Business mutations are counted separately from app-control traffic.
           The TUI subtracts its own local increments so only another process's
           config/data changes trigger an external live-sync revision. */
        yield* sql`CREATE TABLE IF NOT EXISTS config_state (
          key TEXT PRIMARY KEY,
          value INTEGER NOT NULL
        )`
        yield* sql`INSERT OR IGNORE INTO config_state (key, value) VALUES ('business_mutations', 0)`
      }),
  },
]

/**
 * Apply every not-yet-applied migration in order. Safe to call on every
 * startup: migrations already present in `_migrations` are skipped.
 */
export const runMigrations = (sql: SqliteClient.SqliteClient): Effect.Effect<void, SqlError> =>
  Effect.gen(function* () {
    /* bun:sqlite keeps foreign keys disabled per connection by default; this
       pragma is what actually turns on the ON DELETE CASCADE behaviour the
       store relies on, so it must run before any table is created/used. */
    yield* sql`PRAGMA foreign_keys = ON`
    yield* sql`CREATE TABLE IF NOT EXISTS _migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )`

    const rows = yield* sql`SELECT id, name FROM _migrations`
    const applied = new Set(rows.map(row => row.id as number))

    for (const migration of migrations) {
      if (applied.has(migration.id)) continue

      yield* migration.up(sql)

      yield* sql`INSERT INTO _migrations ${sql.insert({
        id: migration.id,
        name: migration.name,
        appliedAt: new Date().toISOString(),
      })}`
    }
  })
