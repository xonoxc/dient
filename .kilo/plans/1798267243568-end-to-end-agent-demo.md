# End-to-End Agent Demo Flow

## Goal
Demonstrate every agent capability (CLI + `dient app do`) so the user can record a video showing the TUI reacting to agent actions without tmux or key injection.

## Prerequisites
- App running in tmux `dient:6` (demo window)
- CLI binary built (`./dient`)
- Sample SQLite connection available (`sample_sqlite`, ID `9909ed4b-...`)
- Shared config store (default `~/.dient/config.db`)

## Demo Steps (run in order, pause 2-3s between each)

### 1. Show TUI idle state
- Capture the explorer screen showing the Redis keyspace (sample_redis)
- Narrate: "This is dient running in the terminal. An agent can control it without keystrokes."

### 2. Agent reads live state
```bash
./dient app state
```
- Show: screen, active connection, table, row count, 126 actions available
- Narrate: "The agent reads the full redacted TUI state."

### 3. Agent lists available actions
```bash
./dient app actions | head -20
```
- Show: action names, mutating flags, confirmation requirements
- Narrate: "Every action a human can take is advertised to the agent."

### 4. Agent navigates screens (show agent island)
```bash
./dient app do shell.navigate --arg screen=settings
```
- **TUI shows**: settings screen + agent island pill "Agent done · shell.navigate"
- Pause 2s
```bash
./dient app do shell.navigate --arg screen=explorer
```
- **TUI shows**: explorer screen + agent island pill

### 5. Agent uses fuzzy finder to find a table
```bash
./dient app do explorer.finder.open
./dient app do explorer.finder.setQuery --arg query=users
```
- **TUI shows**: finder overlay with "users" query, 1 match (tbl users)
- Pause 2s to show the match

```bash
./dient app do explorer.finder.enter
```
- **TUI shows**: finder closes, users table displayed (200/1200 rows)
- Narrate: "The agent found and opened the users table."

### 6. Agent runs a SQL query (agent island + grid update)
```bash
./dient query 9909ed4b-e4ed-4e33-a8d7-068b10c2f0fb --sql "select count(*) as total from users"
```
- **TUI shows**: agent island pill "Agent working" → "Agent done · query · N rows"
- Narrate: "The agent ran a query; results appear in the grid live."

### 7. Agent inserts a row (mutating action)
```bash
./dient rows insert 9909ed4b-e4ed-4e33-a8d7-068b10c2f0fb users --values '{"id":9999,"name":"Agent Demo","email":"agent@dient.dev","role":"admin"}'
```
- **TUI shows**: agent island pill "Agent working" → "Agent done · rows.insert · 1 inserted"
- Narrate: "The agent inserted a row; the grid refreshes."

### 8. Agent verifies the insert
```bash
./dient rows get 9909ed4b-e4ed-4e33-a8d7-068b10c2f0fb users --key id=9999
```
- Show: `{"id": 9999, "name": "Agent Demo", ...}`
- Narrate: "The agent verifies its own work."

### 9. Agent cleans up (delete test row)
```bash
./dient rows delete 9909ed4b-e4ed-4e33-a8d7-068b10c2f0fb users --key id=9999 --yes
```
- **TUI shows**: agent island pill + grid update
- Narrate: "The agent cleans up after itself."

### 10. Agent refreshes TUI to show external changes
```bash
./dient projects delete <project-id> --yes
./dient app do explorer.refresh
```
- **TUI shows**: sidebar updates (project removed)
- Narrate: "External CLI changes are picked up via refresh."

### 11. Show agent island for fast query (timing demo)
```bash
./dient query 9909ed4b-e4ed-4e33-a8d7-068b10c2f0fb --sql "select 1"
```
- **TUI shows**: agent island stays visible briefly even for fast queries
- Narrate: "Even fast queries keep the island visible so the user sees what the agent did."

## Key talking points
- No tmux, no terminal key injection — pure config-store sync
- Agent island (dynamic pill) shows activity at top of explorer
- Read-only and confirmation guards still apply (`--readonly`, `--yes`)
- Agent can navigate screens, connect, open tables, query, mutate, verify
- `dient app state` gives full redacted snapshot; `dient app actions` lists all 126 ops
- `dient app do` returns post-action state for the agent to act on

## Cleanup after demo
- Delete any test rows created
- Rebuild binary if needed: `bun run build`
- Restart app if it crashed: `tmux new-window -t dient: -n demo -c /home/xono/code/dient "./dient"`

## Known issue
- `explorer.openTable` may crash with "no such table: query" if the TUI is showing a query result table (not a real table). Work around by connecting to a fresh connection or using `explorer.connect` first.
