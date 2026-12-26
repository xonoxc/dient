---
name: dient-cli-usage
description: Use the dient CLI for JSON automation and data operations
version: 1
author: xono
license: MIT
metadata:
  hermes:
    tags: [dient, cli, effect, automation, sqlite, postgres, redis, rabbitmq]
    related_skills: [headless-cli-over-tui-app]
---

# dient CLI usage

dient is a headless, agent-facing CLI over the same services as the TUI: projects, databases, connections, SQL, rows, export/import, Redis, RabbitMQ, settings, history, logs, updates, and control of a running TUI. It emits one JSON document per invocation by default, has stable exit codes, and enforces read-only and confirmation policies. This checkout has 76 commands, a clean typecheck, and 216 passing CLI tests.

## When to Use

Use this skill when an agent or script needs to inspect or modify dient data, settings, Redis, RabbitMQ, query history, or the live TUI state from a shell/agent loop; when choosing CLI commands or parsing JSON envelopes, exit codes, and confirmation requirements. Use `dient app …` to read the running TUI's full state and perform actions (navigation, focus, sidebar, finder, console, overlays, Vim/table operations, Redis keyspace, RabbitMQ workspace, settings forms) through the app's own cross-process sync — never drive it with tmux or terminal key injection. `$EDITOR` round-trips still need a human terminal.

## Run it

- From the repo: `./dient ...` (built by `bun run build`).
- A PATH binary may be stale (`~/.local/bin/dient` can predate the command routing). If it rejects commands or prints legacy errors, use `./dient` or rebuild/copy it. Do not overwrite a running binary (it can fail with `Text file busy`); quit any running TUI first.
- Build/check: `bun run build`, `bun run typecheck`, `bun test test/cli`.
- `dient version` prints `{"ok":true,"data":{"version":"0.0.1"}}`; `dient commands` prints the manifest of every command.

## Invocation contract

- Form: `dient <group> <action> [args] [flags]`. Global flags work before and after the subcommand: `--config/-c <path|dir>`, `--readonly`, `--pretty`, `--human`.
- `--config` accepts a `.db` file or a directory (a directory gets `config.db` appended). Default is `~/.dient/config.db`.
- `--readonly` is the global read-only guard. `--read-only` is normalized only in the global prefix; inside `connections create/update` it is a per-connection field, not the global guard. Use `--readonly` for the session guard.
- JSON is the default output. There is no `--json` flag. `--pretty` indents JSON; `--human` renders simple human output (arrays/lists), but wrapped objects may still print JSON, so do not parse `--human` output in scripts.
- Success: `{"ok":true,"data":<value>}`. Failure: `{"ok":false,"error":{"code":"...","message":"...","hint?":"..."}}` on stdout with a nonzero exit code.
- JSON normalization across the boundary: bigint → string, Date → ISO string, Uint8Array/Buffer → `{"type":"bytes","base64":...}`, NaN/Infinity → strings, undefined omitted.

## Exit codes and error codes

| Exit | Code | Meaning |
| --- | --- | --- |
| 0 | — | success (including `update install` manual outcome) |
| 1 | internal | unexpected internal error |
| 2 | usage / unsupported / confirmation_required / ambiguous_reference / no_changes / no_primary_key | bad invocation, unsupported engine, missing --yes, ambiguous ref, no changes, no primary key |
| 3 | not_found / empty | target or rows not found / empty export |
| 4 | read_only | mutation blocked by read-only session or connection |
| 5 | connection | connection test failed / connection error |
| 6 | query / timeout | SQL execution failed or query timed out |
| 7 | config | config-store error |
| 8 | update | update error (e.g. dev build install) |
| 9 | io | file/IO error |

Common codes: `usage` (exit 2), `not_found` (3), `read_only` (4), `connection` (5), `query`/`timeout` (6), `config` (7), `update` (8), `io` (9), `internal` (1), `confirmation_required` (2).

## Discovery

- `dient commands` returns 73 manifest entries with `path`, `summary`, `mutating`, `requiresConfirmation`, `args`, and `flags`. Use it to discover syntax and to decide whether a call is mutating or needs confirmation.
- `dient <command> --help` prints usage, arguments, and flags. `--help` does not run the command.
- Never guess flag names; check the manifest or `--help` first.

## Commands

### Core
- `dient version` — version envelope.
- `dient commands` — full manifest (see Discovery).

### projects (5)
- `dient projects list` — all projects.
- `dient projects show <project-id>` — one project; missing is `not_found` (exit 3).
- `dient projects create --name <name>` — mutating.
- `dient projects rename <project-id> --name <name>` — mutating.
- `dient projects delete <project-id> --yes` — mutating, confirmation required. Without `--yes`: exit 2 `confirmation_required`.

### databases (5)
- `dient databases list [--project <project-id>]` — all databases, or one project's; each includes `projectId`.
- `dient databases show <database-id>` — one database.
- `dient databases create --project <id> --name <name> --engine <postgres|mysql|sqlite|redis|rabbitmq>` — mutating; missing project is `not_found`.
- `dient databases update <database-id> [--name ...] [--engine ...] [--project <id>]` — mutating; at least one field; missing db/project is `not_found`.
- `dient databases delete <database-id> --yes` — mutating, confirmation required.

### connections (7)
Connections belong to a database; `engine` follows the database. Output is redacted: `password` appears as `"***"`.
- `dient connections list [--database <id>] [--project <id>]` — aggregated with project/database names and engine.
- `dient connections show <ref>` — connection plus database, password redacted.
- `dient connections create --database <id> [field flags]` — mutating. Fields: `--host`, `--port` (1–65535), `--user`, `--password`, `--password-file` (mutually exclusive with --password; file contents trimmed of one trailing newline), `--filename` (SQLite), `--database-name` (default database), `--tls`/`--no-tls`, `--tls-ca`, `--tls-cert`, `--tls-key`, `--tls-reject-unauthorized`/`--no-tls-reject-unauthorized`, `--read-only`/`--no-read-only`, `--query-timeout-ms` (positive int). At least one field is required.
- `dient connections add --uri <uri> [--name <db-name>] [--project <id-or-name>]` — mutating. Parses the URI (invalid → `usage`, URI redacted). Without `--project` it seeds idempotently; with `--project` it resolves the project by id or exact name, finds/create the database (name or `--name`, same engine), and finds/creates the first connection. It does not change `session.last`.
- `dient connections update <ref> [field flags]` — mutating; at least one field; `--password` and `--password-file` are mutually exclusive; `--password-file` supports updates.
- `dient connections delete <ref> --yes` — mutating, confirmation required.
- `dient connections test <ref>` — pings the connection; failure is `connection` (exit 5), success `{"reachable":true}`.

### settings (4)
- `dient settings list` — all `{"key","value"}` entries.
- `dient settings get <key>` — missing key gives `{"key":...,"found":false,"value":null}`.
- `dient settings set <key> <value>` — mutating; arbitrary keys are allowed (same as the config store).
- `dient settings unset <key>` — mutating, idempotent (`deleted: true`).

### history (2)
- `dient history list <ref> [--limit 1–500, default 50]` — query history entries for a connection.
- `dient history clear <ref> --yes` — mutating, confirmation required.

### logs (1)
- `dient logs show [--tail 1–2000]` — reads the error log (default `~/.dient/error.log`; injectable in tests). Missing file is success with `{"exists":false,"lines":0,"text":""}`; otherwise `path`, `exists`, `lines` (returned count), `text` (joined lines).

### update (3)
- `dient update check [--force]` — throttled check by default, `--force` always fetches. Returns `currentVersion` and `release` (release object or null). Update errors exit 8.
- `dient update ignore <version>` — mutating; silences that version. No `--yes` required.
- `dient update install [--yes]` — mutating, confirmation required. Uses latest release; no update is `not_found` (exit 3); `NeedsManual` is success with `{"outcome":"manual","reason","url"}`; successful install is `{"outcome":"installed","version"}`. Requires a release binary; under a dev runtime it exits 8.

### tables and schema (SQL engines only)
Shared precondition: the connection's engine must be SQL (`postgres`, `mysql`, `sqlite`); `redis`/`rabbitmq` give `unsupported` (exit 2). Connections open/close per command.
- `dient tables list <ref>` — `{"tables":[...]}`.
- `dient tables show <ref> <table>` — columns, primary key, indexes, foreign keys, DDL when available; missing table is `not_found` with a hint to run `tables list`.
- `dient tables ddl <ref> <table>` — `{"table":...,"ddl":...|null}`.
- `dient tables pk <ref> <table>` — `{"table":...,"primaryKey":[...]}`.
- `dient schema show <ref> <table>` — full `TableInfo`.
- `dient schema ddl <ref> <table>` — name and DDL.
- `dient schema pk <ref> <table>` — primary key columns.

### query
- `dient query <ref> (--sql <sql> | --file <path|->) [--no-history]`
- Reads and writes. `--file -` reads stdin. Passing both `--sql` and `--file` is `usage` (exit 2); providing neither is `usage`.
- Read-only guard: with global `--readonly` or a connection marked read-only, non-read-only statements fail with `read_only` (exit 4). Read-only statements still work and still record history unless `--no-history`.
- History: appends the statement and rounded duration on success and failure (ignoring append failures) unless `--no-history`; response includes `historyRecorded`.
- Timeout comes from the connection's `queryTimeoutMs`; there is no global `--timeout`. Timeout is `timeout` (exit 6).
- Response: `columns` (name/type), `rows` (JSON-safe), `rowCount`, `durationMs`, `historyRecorded`. Query errors are `query` (exit 6).
- Live TUI mirror: `query` records its lifecycle in the config activity feed. A
  running statement shows a compact outlined centered floating pill at the top of the
  explorer (`Agent working` with a spinner, plus an
  `agent: running query — <sql>` toast) in any TUI sharing that store and stays
  visible briefly even for fast queries; the finished pill/toast name the
  statement and row count (`Agent done`, `agent: query · N rows — <sql>`), and
  failures show `Agent failed` / `agent: query failed`. Read-only results
  appear in the query grid live—switching to the target connection when
  needed—without terminal keystrokes or tmux automation. Write statements
  refresh the open view with an `agent: query` toast and the done pill.

### rows (6)
- `dient rows list <ref> <table> [--limit <n, default 200, max 1000>] [--offset <n>] [--sort <column>:asc|desc] [--filter <substring>]` — client-side sort/filter after a page; response includes `columns`, `rows`, `total`, `limit`, `offset`, `sort`, `filter`.
- `dient rows get <ref> <table> --key <column>=<value>` (repeat `--key` for composite keys) — missing row is `not_found`; no primary key is `no_primary_key`.
- `dient rows update <ref> <table> --key <column>=<value> [--set <column>=<value> ...] | --values <json-object> | --values-file <path|->` — mutating. `--key`/`--set` repeat. Primary key is not writable via `--set`/`--values`. No changes is `no_changes` (exit 2).
- `dient rows insert <ref> <table> --values <json-object|json-array> | --file <path|->` — mutating; inserts one or many rows; unknown columns/type errors are `usage`.
- `dient rows duplicate <ref> <table> --key <column>=<value> [--set ...] | --values ... | --values-file ...` — mutating; copies the row and applies overrides, preserving the original primary key handling (new key is generated by the database when omitted).
- `dient rows delete <ref> <table> --key <column>=<value> [--key ...] --yes` — mutating, confirmation required. Without `--yes`: exit 2.
- Values are coerced to column types; JSON is accepted for structured/JSON columns; NULL only when nullable.

### export
- `dient export <ref> <table> [--format csv|tsv|json|insert] [--limit] [--offset] [--sort <column>:asc|desc] [--filter <substring>] [--out <path|->]`
- Without `--out` (or with `--out -`) the command writes raw formatted text to stdout, not a JSON envelope. With `--out <path>` it writes the file and returns an envelope `{"path","format","rows","bytes"}`.
- Formats: csv, tsv, json array, insert statements. Empty result is `empty` (exit 3). Unsafe identifiers are rejected as usage. Batch does not allow raw export; use `--out <file>` inside batch.

### import
- `dient import <ref> <table> --file <path|->` — mutating; reads CSV, header columns must exist in the table (unknown column is `usage`), empty field becomes NULL, inserts all rows. No `--yes` required.

### redis (connection engine must be redis; otherwise unsupported, exit 2)
- `dient redis command <ref> <command> [args...]` — raw command; in a read-only session only the read allowlist is permitted (writes are `read_only`, exit 4).
- `dient redis keys list <ref> [--match <pattern>] [--count <n>] [--token <t>]` — scan keys.
- `dient redis keys describe <ref> <key>` — key type/metadata.
- `dient redis keys value <ref> <key> [--count <n>] [--token <t>]` — page a key value.
- `dient redis keys read <ref> <key>` — read as editable text.
- `dient redis keys set <ref> <key> --value <value> | --file <path|->` — mutating; replace a string/JSON value.
- `dient redis keys create <ref> --draft <json> | --draft-file <path|->` — mutating; create from a JSON draft.
- `dient redis keys ttl <ref> <key> <ttl>` — mutating; set or clear TTL per CLI semantics (check `--help` for the clear form).
- `dient redis keys rename <ref> <key> <new-key>` — mutating.
- `dient redis keys delete <ref> <key> [--key ...] --yes` — mutating, confirmation required.
- `dient redis rows update <ref> <key> --row <n> --set <column>=<value>` — mutating; update a collection element.
- `dient redis rows delete <ref> <key> --rows <...> --yes` — mutating, confirmation required; delete collection elements.

### rabbit (connection engine must be rabbitmq; otherwise unsupported, exit 2)
- `dient rabbit queues list <ref>`.
- `dient rabbit queues peek <ref> <queue> [--count <n>]`.
- `dient rabbit queues take <ref> <queue> --yes` — mutating, confirmation required.
- `dient rabbit queues move <ref> --from <queue> --to <queue> --yes` — mutating, confirmation required.
- `dient rabbit queues declare <ref> <name> [--durable|--no-durable] [--args <json>]` — mutating.
- `dient rabbit queues delete <ref> <name> --yes` — mutating, confirmation required.
- `dient rabbit queues purge <ref> <name> --yes` — mutating, confirmation required.
- `dient rabbit exchanges list <ref>`.
- `dient rabbit exchanges declare <ref> <name> --type <type> [--durable|--no-durable] [--auto-delete]` — mutating.
- `dient rabbit exchanges delete <ref> <name> --yes` — mutating, confirmation required.
- `dient rabbit bindings list <ref>`.
- `dient rabbit bindings bind <ref> --exchange <e> --queue <q> [--routing-key <rk>] [--args <json>]` — mutating.
- `dient rabbit bindings unbind <ref> --source <e> --destination <q> [--destination-type <type>] [--routing-key <rk>] [--properties-key <k>] [--args <json>] --yes` — mutating, confirmation required.
- `dient rabbit consumers list <ref>`.
- `dient rabbit publish <ref> --exchange <e> --routing-key <rk> --payload <message> | --file <path|-> [--properties <json>]` — mutating.

### app (3) — live TUI state and control
- `dient app state [--session <id>]` — read the running TUI session's complete redacted snapshot: screen, shell state (help, command line, dialog, toasts, theme, update, read-only), active project/connection/database/engine, focus/panels/sidebar, loaded tables/columns/rows, sort/search/paging/Vim state, Redis view/key/value/page/agent activity, RabbitMQ workspace, Settings browser/forms/drafts, overlays, and available actions. Passwords and URI credentials are masked as `"***"`.
- `dient app actions [--session <id>]` — list every action advertised by the live TUI with `name`, `controller`, `summary`, `mutating`, `requiresConfirmation`, and argument specs (`type`, `required`, `enum`, `description`). The catalog covers the shell (`shell.*`), Explorer/sidebar/Redis (`explorer.*`, `sidebar.*`, `redis.*`), RabbitMQ (`rabbitmq.*`), and Settings (`settings.*`). Screen/workspace actions are advertised while that screen/workspace is active (use `shell.navigate` to open Settings; open a RabbitMQ connection for its workspace); `app state` shows which controller is currently mounted.
- `dient app do <action> [--args <json-object>] [--arg key=value ...] [--session <id>] [--timeout <ms>] [--yes]` — enqueue an action for the live TUI and wait for its acknowledgement (default timeout 5000ms). `--arg` is repeatable and tries JSON value parsing (`true`, numbers, objects, arrays) before falling back to a string; it overrides `--args`. Returns `{action, sessionId, commandId, result, state}` where `state` is the post-action snapshot. Mutating actions fail with `read_only` (exit 4) under global `--readonly`; actions marked `requiresConfirmation` fail with `confirmation_required` (exit 2) without `--yes`; unknown actions are `not_found` (exit 3); action timeouts are `timeout` (exit 6).
- The TUI publishes its snapshot into `app_sessions` and polls `app_commands` from the shared config store; app-control traffic does not trigger live-sync refreshes. If no TUI is running (or the latest heartbeat is older than 15s) the commands fail with `not_found` and hint to start `dient` in another terminal.

### batch (1)
- `dient batch [--file <path|->] [--stop-on-error]` — mutating. Reads NDJSON, one JSON object per line, default stdin; `--file -` or omitted reads stdin. Each line is `{"argv":["<arg>", ...]}` without a leading `dient`.
- Executes each line through the same command tree/service scope, emitting one compact JSON envelope per non-empty line. Invalid JSON/shape or a non-command argv emits a `usage` envelope for that line and continues unless `--stop-on-error`.
- Exit code is 0 only when every line succeeded; otherwise the first failure's exit code. Raw stdout output is not supported inside batch (use `export --out <file>`); nested `batch` is unsupported. If the outer invocation is read-only, `--readonly` is prepended to each line unless the line already has it.
- Destructive inner commands still need `--yes` in that line and explicit user confirmation. Do not build a batch full of `--yes` deletes without approval.

## Permission policy for agents (critical operations)

Treat these as critical and ask the user before running them, unless the user has explicitly and specifically authorized that exact operation in the current request. When in doubt, ask.

1. **Always ask before deletes/destroys**: `projects delete`, `databases delete`, `connections delete`, `rows delete`, `redis keys delete`, `redis rows delete`, `rabbit queues take`, `queues move`, `queues delete`, `queues purge`, `exchanges delete`, `bindings unbind`, `history clear`, `update install` (replaces the running binary), and any `app do` action marked `requiresConfirmation` (for example table/Redis row or key deletion, RabbitMQ delete/purge/move, Settings removal, or `shell.quit`).
2. **Always ask before overwriting/creating state that can destroy or replace data**: `rows update`, `rows duplicate`, `rows insert` (bulk), `redis keys set/create/ttl/rename`, `redis rows update/delete`, `rabbit queues declare`, `exchanges declare`, `bindings bind`, `publish`, `settings set/unset`, `import`, any `app do` action marked `mutating`, and any `batch` containing a mutating line.
3. **Never add `--yes` yourself.** Only include `--yes` after the user confirms that exact destructive command. If a command would fail with `confirmation_required`, ask first; do not retry with `--yes` as a workaround.
4. **Resolve and show targets first.** For vague requests ("clean up", "reset", "delete old stuff"), list/show the candidates and counts, state what will be deleted/changed, and ask. Never guess IDs or match patterns blindly.
5. **Batch is critical by default.** Inspect every NDJSON line before running; if any line is mutating or destructive, ask. Do not put `--yes` on destructive lines unless the user confirmed each one.
6. **Read-only sessions**: mutations fail with exit 4 `read_only`. Do not remove `--readonly` or work around it unless the user explicitly asks.
7. **Secrets**: never print passwords/tokens. Use `--password-file` for passwords; outputs redact passwords as `"***"`. Do not echo secrets in logs or batch files if avoidable. `app state` and `app do` snapshots also redact connection passwords and URI credentials.
8. After a critical mutation, verify with a read (list/show/query) and report the result. If verification fails, say so rather than claiming success.

## Recommended agent workflow

1. `dient version` and `dient commands`; inspect `mutating`/`requiresConfirmation` before choosing a command.
2. To inspect or operate a running TUI, use `dient app state`, `dient app actions`, then `dient app do <action> --arg key=value`; read the returned post-action `state` instead of screen-scraping or injecting keys.
3. Resolve references with `connections list`/`show` (redacted) or `projects show`/`databases show`; keep IDs.
4. Read before write: `tables list`, `schema show`, `rows list`, `query` for reads.
5. Make one change, then verify with a read. Prefer individual commands over batch for irreversible operations.
6. Use `--config <temp-dir-or-db>` for isolated tests; clean up test data. Do not test destructive commands against real data without permission.
7. Parse the JSON envelope, not human output. Use `--pretty` for human logs and `--human` only for quick looks.
8. For batch, validate each line's argv and expected effect, ask about any mutation, then run with `--stop-on-error` only if partial completion is acceptable.

## Examples

```sh
# SQLite setup
./dient projects create --name demo
./dient databases create --project <project-id> --name appdb --engine sqlite
./dient connections create --database <database-id> --filename /tmp/app.db

# SQL and rows
./dient query <connection-id> --sql "create table users (id integer primary key, name text not null, age integer)"
./dient query <connection-id> --sql "insert into users (name, age) values ('alice', 30)"
./dient rows list <connection-id> users --limit 50 --sort age:desc
./dient rows update <connection-id> users --key id=1 --set name=alice2
./dient rows insert <connection-id> users --values '{"id":2,"name":"bob","age":40}'

# Export/import
./dient export <connection-id> users --format csv --out /tmp/users.csv
./dient export <connection-id> users --format json
printf 'id,name,age\n3,carol,50\n' > /tmp/rows.csv
./dient import <connection-id> users --file /tmp/rows.csv

# Inspect and operate the running TUI without tmux
./dient app state
./dient app actions
./dient app do explorer.focusPanel --arg panel=table
./dient app do shell.navigate --arg screen=settings

# Guards
./dient --readonly projects list          # allowed
./dient --readonly projects delete <id>   # exit 4 read_only
./dient projects delete <id>              # exit 2 confirmation_required without --yes
```

Batch example (still requires permission for any mutating line):

```sh
printf '%s\n' '{"argv":["projects","list"]}' '{"argv":["rows","insert","<ref>","users","--values","{\"id\":9,\"name\":\"zoe\",\"age\":21}"]}' | ./dient batch
```

## Known gotchas

- `rows --key` and `--set` are repeatable (`Flag.atLeast`), so composite keys and multiple columns work; `--values`/`--values-file` are alternatives to `--set`.
- `--sort` syntax is `column:asc` or `column:desc`; the column must be a result column.
- There is no global `--timeout`; query timeout is the connection's `queryTimeoutMs`. Timeouts exit 6.
- `--human` does not guarantee table formatting for wrapped objects; use JSON for automation.
- `export` without `--out` writes raw text to stdout and is not a JSON envelope; batch rejects that and requires `--out <file>`.
- `app` commands need a running TUI sharing the same `--config` store; a stale or missing session is `not_found` (exit 3). Action argument names/types come from `dient app actions`.
- `update install` needs a compiled release binary; dev runtime exits 8. `NeedsManual` is exit 0 with an outcome object.
- Redis/RabbitMQ commands require the matching connection engine; otherwise `unsupported` exit 2. Redis read-only enforces a read command allowlist.
- The binary on PATH may be stale; rebuild with `bun run build` and use `./dient`, or reinstall after quitting any running TUI.
- When adding/renaming commands, update `src/cli/manifest.ts` and `test/cli/commands-manifest.test.ts`; the test requires the manifest path set to equal the command tree leaves exactly.

## Verification

- `bun run typecheck` — currently clean.
- `bun test test/cli` — 216 tests / 15 files passing in this checkout (run it before reporting a CLI change).
- `bun run build` — produces `./dient`.
- Smoke: `./dient version`, `./dient commands`, `./dient projects list`; for data work use a temporary SQLite config and a disposable database.