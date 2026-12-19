import { Argument, Command, Flag } from "effect/cli"
import { Effect, Option } from "effect"
import { leaf } from "./shared"
import * as ops from "../ops/connections"
import type { ConnectionFieldOptions } from "../ops/connections"
import { CliFailure } from "../errors"
import { fieldsFromConfig } from "../ops/connections"

const yes = Flag.optional(Flag.Boolean("yes"))

const fields = {
  host: Flag.optional(Flag.String("host").pipe(Flag.withDescription("Hostname"))),
  port: Flag.optional(Flag.Int("port").pipe(Flag.withDescription("Port"))),
  user: Flag.optional(Flag.String("user").pipe(Flag.withDescription("Username"))),
  password: Flag.optional(Flag.String("password").pipe(Flag.withDescription("Password"))),
  filename: Flag.optional(Flag.String("filename").pipe(Flag.withDescription("SQLite file"))),
  "database-name": Flag.optional(
    Flag.String("database-name").pipe(Flag.withDescription("Default database name"))
  ),
  tls: Flag.optional(Flag.Boolean("tls")),
  "tls-ca": Flag.optional(Flag.String("tls-ca").pipe(Flag.withDescription("TLS CA certificate"))),
  "tls-cert": Flag.optional(Flag.String("tls-cert").pipe(Flag.withDescription("TLS client certificate"))),
  "tls-key": Flag.optional(Flag.String("tls-key").pipe(Flag.withDescription("TLS client key"))),
  "tls-reject-unauthorized": Flag.optional(
    Flag.Boolean("tls-reject-unauthorized")
  ),
  "read-only": Flag.optional(Flag.Boolean("read-only")),
  "query-timeout-ms": Flag.optional(
    Flag.Int("query-timeout-ms").pipe(Flag.withDescription("Query timeout in milliseconds"))
  ),
  "password-file": Flag.optional(
    Flag.String("password-file").pipe(Flag.withDescription("Read the password from a file"))
  ),
} as const

const hasAnyField = (value: ConnectionFieldOptions): boolean =>
  Object.values(value).some(field => Option.isSome(field))

const resolveFields = (config: any): ConnectionFieldOptions => fieldsFromConfig(config)

export const connectionsGroup = Command.make("connections").pipe(
  Command.withDescription("Manage connections"),
  Command.withSubcommands([
    leaf(
      "list",
      {
        database: Flag.optional(Flag.String("database").pipe(Flag.withDescription("Filter by database id"))),
        project: Flag.optional(Flag.String("project").pipe(Flag.withDescription("Filter by project id"))),
      },
      (ctx, config) => ops.list(ctx, Option.isSome(config.database) ? config.database.value : undefined, Option.isSome(config.project) ? config.project.value : undefined)
    ),
    leaf("show", { ref: Argument.String("ref") }, (ctx, config) => ops.show(ctx, config.ref)),
    leaf(
      "create",
      { database: Flag.String("database").pipe(Flag.withDescription("Target database id")), ...fields },
      (ctx, config) => {
        const value = resolveFields(config)
        if (!hasAnyField(value)) {
          return Effect.fail(new CliFailure({ code: "usage", message: "pass at least one connection field" }))
        }
        return ops.create(ctx, config.database, value)
      }
    ),
    leaf(
      "add",
      {
        uri: Flag.String("uri").pipe(Flag.withDescription("Connection URI")),
        name: Flag.optional(Flag.String("name").pipe(Flag.withDescription("Database name"))),
        project: Flag.optional(Flag.String("project").pipe(Flag.withDescription("Project id or name"))),
      },
      (ctx, config) =>
        ops.add(
          ctx,
          config.uri,
          Option.isSome(config.name) ? config.name.value : undefined,
          Option.isSome(config.project) ? config.project.value : undefined
        )
    ),
    leaf(
      "update",
      { ref: Argument.String("ref"), ...fields },
      (ctx, config) => {
        const value = resolveFields(config)
        if (!hasAnyField(value)) {
          return Effect.fail(new CliFailure({ code: "usage", message: "pass at least one connection field" }))
        }
        return ops.update(ctx, config.ref, value)
      }
    ),
    leaf("delete", { ref: Argument.String("ref"), yes }, (ctx, config) => ops.remove(ctx, config.ref, Option.isSome(config.yes) && config.yes.value)),
    leaf("test", { ref: Argument.String("ref") }, (ctx, config) => ops.test(ctx, config.ref)),
  ])
)