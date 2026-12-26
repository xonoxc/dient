/**
 * Static manifest for `dient commands`, kept in sync with the root tree by a
 * test (test/cli/commands-manifest.test.ts). Entries carry the metadata the
 * command exposes: argument names and flag names, plus mutation/confirmation
 * policy for agents that decide whether a call needs a human.
 */
export interface ManifestEntry {
  readonly path: string
  readonly summary: string
  readonly mutating: boolean
  readonly requiresConfirmation: boolean
  readonly args: ReadonlyArray<string>
  readonly flags: ReadonlyArray<string>
}

const entry = (
  path: string,
  summary: string,
  options: {
    readonly mutating?: boolean
    readonly requiresConfirmation?: boolean
    readonly args?: ReadonlyArray<string>
    readonly flags?: ReadonlyArray<string>
  } = {}
): ManifestEntry => ({
  path,
  summary,
  mutating: options.mutating ?? false,
  requiresConfirmation: options.requiresConfirmation ?? false,
  args: options.args ?? [],
  flags: options.flags ?? [],
})

export const MANIFEST: ReadonlyArray<ManifestEntry> = [
  entry("batch", "Run a batch of commands from NDJSON", { mutating: true, flags: ["--file", "--stop-on-error"] }),
  entry("redis command", "Run a raw Redis command (read-only allowlist enforced when read-only)", { mutating: true, args: ["ref", "command"], flags: [] }),
  entry("redis keys list", "Scan Redis keys", { args: ["ref"], flags: ["--match", "--count", "--token"] }),
  entry("redis keys describe", "Describe a Redis key", { args: ["ref", "key"] }),
  entry("redis keys value", "Load a page of a Redis key's value", { args: ["ref", "key"], flags: ["--count", "--token"] }),
  entry("redis keys read", "Read a Redis key as editable text", { args: ["ref", "key"] }),
  entry("redis keys set", "Replace a Redis string or JSON value", { mutating: true, args: ["ref", "key"], flags: ["--value", "--file"] }),
  entry("redis keys create", "Create a Redis key from a JSON draft", { mutating: true, args: ["ref"], flags: ["--draft", "--draft-file"] }),
  entry("redis keys ttl", "Set or clear a Redis key TTL", { mutating: true, args: ["ref", "key", "ttl"] }),
  entry("redis keys rename", "Rename a Redis key", { mutating: true, args: ["ref", "key", "new-key"] }),
  entry("redis keys delete", "Delete one or more Redis keys", { mutating: true, requiresConfirmation: true, args: ["ref", "key"], flags: ["--yes"] }),
  entry("redis rows update", "Update an element of a Redis collection", { mutating: true, args: ["ref", "key"], flags: ["--row", "--set"] }),
  entry("redis rows delete", "Delete elements from a Redis collection", { mutating: true, requiresConfirmation: true, args: ["ref", "key"], flags: ["--rows", "--yes"] }),
  entry("rabbit queues list", "List RabbitMQ queues", { args: ["ref"] }),
  entry("rabbit queues peek", "Peek at messages in a queue", { args: ["ref", "queue"], flags: ["--count"] }),
  entry("rabbit queues take", "Take one message from a queue", { mutating: true, requiresConfirmation: true, args: ["ref", "queue"], flags: ["--yes"] }),
  entry("rabbit queues move", "Move one message between queues", { mutating: true, requiresConfirmation: true, args: ["ref"], flags: ["--from", "--to", "--yes"] }),
  entry("rabbit queues declare", "Declare a RabbitMQ queue", { mutating: true, args: ["ref", "name"], flags: ["--durable", "--no-durable", "--args"] }),
  entry("rabbit queues delete", "Delete a RabbitMQ queue", { mutating: true, requiresConfirmation: true, args: ["ref", "name"], flags: ["--yes"] }),
  entry("rabbit queues purge", "Purge a RabbitMQ queue", { mutating: true, requiresConfirmation: true, args: ["ref", "name"], flags: ["--yes"] }),
  entry("rabbit exchanges list", "List RabbitMQ exchanges", { args: ["ref"] }),
  entry("rabbit exchanges declare", "Declare a RabbitMQ exchange", { mutating: true, args: ["ref", "name"], flags: ["--type", "--durable", "--no-durable", "--auto-delete"] }),
  entry("rabbit exchanges delete", "Delete a RabbitMQ exchange", { mutating: true, requiresConfirmation: true, args: ["ref", "name"], flags: ["--yes"] }),
  entry("rabbit bindings list", "List RabbitMQ bindings", { args: ["ref"] }),
  entry("rabbit bindings bind", "Bind a queue to an exchange", { mutating: true, args: ["ref"], flags: ["--exchange", "--queue", "--routing-key", "--args"] }),
  entry("rabbit bindings unbind", "Remove a RabbitMQ binding", { mutating: true, requiresConfirmation: true, args: ["ref"], flags: ["--source", "--destination", "--destination-type", "--routing-key", "--properties-key", "--args", "--yes"] }),
  entry("rabbit consumers list", "List RabbitMQ consumers", { args: ["ref"] }),
  entry("rabbit publish", "Publish a message to an exchange", { mutating: true, args: ["ref"], flags: ["--exchange", "--routing-key", "--payload", "--file", "--properties"] }),
  entry("version", "Print the CLI version"),
  entry("commands", "List every CLI command"),
  entry("projects list", "List projects"),
  entry("projects show", "Show a project", { args: ["project-id"] }),
  entry("projects create", "Create a project", { mutating: true, flags: ["--name"] }),
  entry("projects rename", "Rename a project", { mutating: true, args: ["project-id"], flags: ["--name"] }),
  entry("projects delete", "Delete a project", { mutating: true, requiresConfirmation: true, args: ["project-id"], flags: ["--yes"] }),
  entry("databases list", "List databases", { flags: ["--project"] }),
  entry("databases show", "Show a database", { args: ["database-id"] }),
  entry("databases create", "Create a database", { mutating: true, flags: ["--project", "--name", "--engine"] }),
  entry("databases update", "Update a database", { mutating: true, args: ["database-id"], flags: ["--name", "--engine", "--project"] }),
  entry("databases delete", "Delete a database", { mutating: true, requiresConfirmation: true, args: ["database-id"], flags: ["--yes"] }),
  entry("connections list", "List connections", { flags: ["--database", "--project"] }),
  entry("connections show", "Show a connection (password redacted)", { args: ["ref"] }),
  entry("connections create", "Create a connection", { mutating: true, flags: ["--database", "--host", "--port", "--user", "--password", "--password-file", "--filename", "--database-name", "--tls", "--no-tls", "--tls-ca", "--tls-cert", "--tls-key", "--tls-reject-unauthorized", "--no-tls-reject-unauthorized", "--read-only", "--query-timeout-ms"] }),
  entry("connections add", "Add a connection from a URI", { mutating: true, flags: ["--uri", "--name", "--project"] }),
  entry("connections update", "Update a connection", { mutating: true, args: ["ref"], flags: ["--host", "--port", "--user", "--password", "--password-file", "--filename", "--database-name", "--tls", "--no-tls", "--tls-ca", "--tls-cert", "--tls-key", "--tls-reject-unauthorized", "--no-tls-reject-unauthorized", "--read-only", "--query-timeout-ms"] }),
  entry("connections delete", "Delete a connection", { mutating: true, requiresConfirmation: true, args: ["ref"], flags: ["--yes"] }),
  entry("connections test", "Test a connection", { args: ["ref"] }),
  entry("settings list", "List settings"),
  entry("settings get", "Get a setting", { args: ["key"] }),
  entry("settings set", "Set a setting", { mutating: true, args: ["key", "value"] }),
  entry("settings unset", "Unset a setting", { mutating: true, args: ["key"] }),
  entry("history list", "List query history", { args: ["ref"], flags: ["--limit"] }),
  entry("history clear", "Clear query history", { mutating: true, requiresConfirmation: true, args: ["ref"], flags: ["--yes"] }),
  entry("logs show", "Show the error log tail", { flags: ["--tail"] }),
  entry("update check", "Check for updates", { flags: ["--force"] }),
  entry("update ignore", "Ignore a version", { mutating: true, args: ["version"] }),
  entry("update install", "Install an update", { mutating: true, requiresConfirmation: true, flags: ["--yes"] }),
  entry("tables list", "List tables", { args: ["ref"] }),
  entry("tables show", "Show table details", { args: ["ref", "table"] }),
  entry("tables ddl", "Show table DDL", { args: ["ref", "table"] }),
  entry("tables pk", "Show the primary key", { args: ["ref", "table"] }),
  entry("schema show", "Show table schema", { args: ["ref", "table"] }),
  entry("schema ddl", "Show table DDL", { args: ["ref", "table"] }),
  entry("schema pk", "Show the primary key", { args: ["ref", "table"] }),
  entry("query", "Run a SQL statement", { args: ["ref"], flags: ["--sql", "--file", "--no-history"] }),
  entry("rows list", "List rows", { args: ["ref", "table"], flags: ["--limit", "--offset", "--sort", "--filter"] }),
  entry("rows get", "Get one row by primary key", { args: ["ref", "table"], flags: ["--key"] }),
  entry("rows update", "Update a row by primary key", { mutating: true, args: ["ref", "table"], flags: ["--key", "--set", "--values", "--values-file"] }),
  entry("rows insert", "Insert one or more rows", { mutating: true, args: ["ref", "table"], flags: ["--values", "--file"] }),
  entry("rows duplicate", "Duplicate a row by primary key", { mutating: true, args: ["ref", "table"], flags: ["--key", "--set", "--values", "--values-file"] }),
  entry("rows delete", "Delete a row by primary key", { mutating: true, requiresConfirmation: true, args: ["ref", "table"], flags: ["--key", "--yes"] }),
  entry("export", "Export a table", { args: ["ref", "table"], flags: ["--format", "--limit", "--offset", "--sort", "--filter", "--out"] }),
  entry("import", "Import a CSV file into a table", { mutating: true, args: ["ref", "table"], flags: ["--file"] }),
  entry("app state", "Show the running TUI session's redacted state", { flags: ["--session"] }),
  entry("app actions", "List actions advertised by the running TUI", { flags: ["--session"] }),
  entry("app do", "Run an action in the running TUI", { mutating: true, args: ["action"], flags: ["--args", "--arg", "--session", "--timeout", "--yes"] }),
]