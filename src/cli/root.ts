/**
 * Root command assembly. Groups arrive from their domain modules; leaves are
 * plain commands built by `leaf`. The root has no handler — selecting it or a
 * group without a subcommand prints that command's help.
 */
import { Command } from "effect/cli"
import { globalFlags } from "./global-flags"
import { setRootCommand, type RootCommand } from "./root-state"
import { leaf } from "./commands/shared"
import { exportCommand } from "./commands/export"
import { importCommand } from "./commands/import"
import { schemaGroup } from "./commands/schema"
import { queryCommand } from "./commands/query"
import { versionCommand } from "./commands/version"
import { commandsCommand } from "./commands/commands"
import {
  appGroup,
  batchGroup,
  connectionsGroup,
  databasesGroup,
  historyGroup,
  logsGroup,
  projectsGroup,
  rabbitGroup,
  redisGroup,
  rowsGroup,
  settingsGroup,
  tablesGroup,
  updateGroup,
} from "./commands/groups"

const leaves = [versionCommand, commandsCommand] as const

const buildRoot = (): RootCommand => {
  const command = Command.make("dient").pipe(
    Command.withDescription("dient — a Vim-first TUI database client with a headless CLI"),
    Command.withSharedFlags(globalFlags),
    Command.withSubcommands(
      [
        projectsGroup,
        databasesGroup,
        connectionsGroup,
        tablesGroup,
                    rowsGroup,
        redisGroup,
        rabbitGroup,
        batchGroup,
                    settingsGroup,
        historyGroup,
        logsGroup,
        updateGroup,
        exportCommand,
        importCommand,
        schemaGroup,
        queryCommand,
        appGroup,
        ...leaves,
      ] as any
    )
  )
  const root = command as unknown as RootCommand
  setRootCommand(root)
  tree = command
  return root
}

let tree: unknown
export const commandTree = (): unknown => tree

export const root = buildRoot()