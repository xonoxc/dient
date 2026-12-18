/**
 * Group commands. Each group owns its subcommands; the leaves live in their
 * own modules so ops stay unit-testable.
 */
import { Command } from "effect/cli"
import { projectsGroup } from "./projects"
import { databasesGroup } from "./databases"
import { connectionsGroup } from "./connections"
import { settingsGroup } from "./settings"
import { historyGroup } from "./history"
import { logsGroup } from "./logs"
import { updateGroup } from "./update"
import { tablesGroup } from "./tables"
import { queryCommand } from "./query"
import { rowsGroup } from "./rows"
import { schemaGroup } from "./schema"

export {
  projectsGroup,
  databasesGroup,
  connectionsGroup,
  settingsGroup,
  historyGroup,
  logsGroup,
  updateGroup,
  tablesGroup,
  queryCommand,
  rowsGroup,
  schemaGroup,
}
export const exportGroup = Command.make("export").pipe(Command.withDescription("Export a table"))
export const importGroup = Command.make("import").pipe(Command.withDescription("Import a CSV file"))
export const redisGroup = Command.make("redis").pipe(Command.withDescription("Inspect and edit Redis keys"))
export const rabbitGroup = Command.make("rabbit").pipe(Command.withDescription("Inspect and manage RabbitMQ"))
export const batchGroup = Command.make("batch").pipe(Command.withDescription("Run a batch of commands"))
