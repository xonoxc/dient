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
  entry("redis", "Redis commands (not implemented yet)"),
  entry("rabbit", "RabbitMQ commands (not implemented yet)"),
  entry("batch", "Batch runner (not implemented yet)"),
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
  entry("connections create", "Create a connection", { mutating: true, flags: ["--database", "--host", "--port", "--user", "--password", "--filename", "--database-name"] }),
  entry("connections add", "Add a connection from a URI", { mutating: true, flags: ["--uri", "--name", "--project"] }),
  entry("connections update", "Update a connection", { mutating: true, args: ["ref"], flags: ["--host", "--port", "--user", "--password", "--filename", "--database-name"] }),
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
  entry("rows update", "Update a row by primary key", { mutating: true, args: ["ref", "table"], flags: ["--key", "--set", "--values"] }),
  entry("rows insert", "Insert one or more rows", { mutating: true, args: ["ref", "table"], flags: ["--values", "--file"] }),
  entry("rows duplicate", "Duplicate a row by primary key", { mutating: true, args: ["ref", "table"], flags: ["--key", "--set", "--values"] }),
  entry("rows delete", "Delete a row by primary key", { mutating: true, requiresConfirmation: true, args: ["ref", "table"], flags: ["--key", "--yes"] }),
  entry("export", "Export a table", { args: ["ref", "table"], flags: ["--format", "--limit", "--offset", "--sort", "--filter", "--out"] }),
  entry("import", "Import a CSV file into a table", { mutating: true, args: ["ref", "table"], flags: ["--file"] }),
]