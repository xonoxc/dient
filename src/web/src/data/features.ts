export type Feature = {
  index: string
  title: string
  description: string
  keys: string[]
  category: "navigate" | "inspect" | "edit" | "query" | "io" | "safety" | "connect" | "redis" | "rabbitmq" | "agent"
}

export const features: Feature[] = [
  {
    index: "01",
    title: "Fuzzy finder",
    description:
      "One keystroke searches every project, database and table. Jumping to a database expands it and connects in the same move.",
    keys: ["space"],
    category: "navigate",
  },
  {
    index: "02",
    title: "In-place inspection",
    description:
      "Preview the row under the cursor, or expand a truncated cell into a full value without leaving the grid.",
    keys: ["enter", "e"],
    category: "inspect",
  },
  {
    index: "03",
    title: "$EDITOR round-trip",
    description:
      "Write the current row to a temp file as column: value pairs, edit it in your editor, and dient writes it back on save.",
    keys: ["i"],
    category: "edit",
  },
  {
    index: "04",
    title: "Linewise yank",
    description:
      "Select whole rows with V, move with j and k, then copy with y. One block per row, with comments stripped.",
    keys: ["V", "j/k", "y"],
    category: "edit",
  },
  {
    index: "05",
    title: "Pager, filter, sort",
    description:
      "Page through large tables, filter the current page, walk the matches, and cycle a column through asc, desc and off.",
    keys: ["ctrl+f", "/", "n", "]"],
    category: "navigate",
  },
  {
    index: "06",
    title: "SQL console",
    description:
      "Open a multi-line buffer, run it with Ctrl+Enter, and reuse the grid for the result. History is kept per connection.",
    keys: ["Q", "ctrl+enter"],
    category: "query",
  },
  {
    index: "07",
    title: "Insert and duplicate",
    description:
      "Add a row with o or duplicate the current one with O, both through the same editor form used for edits.",
    keys: ["o", "O"],
    category: "edit",
  },
  {
    index: "08",
    title: "Export and import",
    description:
      "Write rows as CSV, TSV, JSON or INSERT statements. Import a CSV back, or copy a selection in any of those formats.",
    keys: [":export", ":import", ":copy"],
    category: "io",
  },
  {
    index: "09",
    title: "Read-only guard",
    description:
      "Lock a connection or a whole session. Writes, deletes, imports and non-SELECT console statements are refused.",
    keys: ["--readonly"],
    category: "safety",
  },
  {
    index: "10",
    title: "Connection management",
    description:
      "Group databases into projects, probe connections live, store TLS CA and client-certificate paths, and confirm before deleting.",
    keys: ["p", "t", "e"],
    category: "connect",
  },
  {
    index: "11",
    title: "Redis workspace",
    description:
      "SCAN the keyspace and open strings, RedisJSON, hashes, lists, sets, sorted sets and streams. Edit values, fields, members and TTLs.",
    keys: ["enter", "i", "T"],
    category: "redis",
  },
  {
    index: "12",
    title: "RabbitMQ workspace",
    description:
      "Queues, exchanges, bindings and a message inspector. Peek, publish, move, purge and republish payloads from the keyboard.",
    keys: ["m", "p", "M"],
    category: "rabbitmq",
  },
  {
    index: "13",
    title: "Agent-native automation",
    description:
      "Built for agents: a cross-process control surface, live state snapshots and a JSON action catalog let agents browse, query and edit the database without driving the terminal. Automate the boring parts of DB work.",
    keys: ["dient app do", "dient query"],
    category: "agent",
  },
]

export type Extra = {
  label: string
  key?: string
}

export const extras: Extra[] = [
  { label: "Schema + DDL view", key: "D" },
  { label: "Query history", key: ":history" },
  { label: "Error log", key: ":logs" },
  { label: "Dark / light / auto", key: ":theme" },
  { label: "In-app upgrades", key: ":upgrade" },
  { label: "Rows per page", key: ":pagesize" },
  { label: "TLS connections", key: "rediss://" },
  { label: "Help overlay", key: "?" },
  { label: "Command line", key: ":" },
  { label: "Clipboard copy", key: "y" },
  { label: "Agent control", key: "dient app do" },
]
