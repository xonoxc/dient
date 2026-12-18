import { Effect, Option } from "effect"
import { withSqlTarget } from "./sql"
import { CliFailure } from "../errors"
import type { TableInfo } from "@/inspector/types"

export const list = (ref: string) =>
  withSqlTarget(ref, "tables list", session => session.listTables().pipe(Effect.map(tables => ({ tables }))))

export const show = (
  ref: string,
  table: string
) =>
  withSqlTarget(ref, "schema show", session =>
    session.describe(table).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new CliFailure({
                code: "not_found",
                message: `table '${table}' not found`,
                hint: "run `dient tables list <ref>`",
              })
            ),
          onSome: info => Effect.succeed({ table: info }),
        })
      )
    )
  )

export const ddl = (
  ref: string,
  table: string
) =>
  withSqlTarget(ref, "schema ddl", session =>
    session.describe(table).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new CliFailure({ code: "not_found", message: `table '${table}' not found` })),
          onSome: info => Effect.succeed({ table: info.name, ddl: info.ddl ?? null }),
        })
      )
    )
  )

export const pk = (
  ref: string,
  table: string
) =>
  withSqlTarget(ref, "schema pk", session =>
    session.primaryKey(table).pipe(Effect.map(primaryKey => ({ table, primaryKey })))
  )