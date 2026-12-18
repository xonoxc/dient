import { Effect, Option } from "effect"
import { ConfigStore, type ConfigStoreService, type ConfigError } from "@/config"
import type { Database, Engine, Project } from "@/domain"
import { CliFailure } from "../errors"
import type { CliContext } from "../context"
import { parseEngine } from "../args"
import { requireWritable, requireYes } from "./util"

const findDatabase = (
  store: ConfigStoreService,
  id: string
): Effect.Effect<Database | null, ConfigError> =>
  Effect.gen(function* () {
    const projects = yield* store.listProjects()
    for (const project of projects) {
      const databases = yield* store.listDatabases(project.id)
      const found = databases.find(database => database.id === id)
      if (found) return found
    }
    return null
  })

const findProject = (store: ConfigStoreService, id: string): Effect.Effect<boolean, ConfigError> =>
  store.listProjects().pipe(Effect.map(projects => projects.some(project => project.id === id)))

export interface DatabaseUpdatePatch {
  readonly name?: Option.Option<string>
  readonly engine?: Option.Option<string>
  readonly projectId?: Option.Option<string>
}

export const list = (
  ctx: CliContext,
  projectId: string | undefined
): Effect.Effect<{ databases: ReadonlyArray<Database> }, ConfigError, ConfigStore> =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const all: Array<Database> = []
    if (projectId !== undefined) {
      const owned = yield* store.listDatabases(projectId as Project["id"])
      all.push(...owned)
    } else {
      const projects = yield* store.listProjects()
      for (const project of projects) {
        const owned = yield* store.listDatabases(project.id)
        for (const database of owned) all.push({ ...database, projectId: project.id })
      }
    }
    return { databases: all }
  })

export const show = (
  ctx: CliContext,
  id: string
): Effect.Effect<{ database: Database }, CliFailure | ConfigError, ConfigStore> =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const database = yield* findDatabase(store, id)
    if (!database) return yield* Effect.fail(new CliFailure({ code: "not_found", message: `database '${id}' not found` }))
    return { database }
  })

export const create = (
  ctx: CliContext,
  projectId: string,
  name: string,
  engine: string
): Effect.Effect<{ database: Database }, CliFailure | ConfigError, ConfigStore> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "database create")
    const parsedEngine = parseEngine(engine)
    if (!parsedEngine.ok) return yield* Effect.fail(parsedEngine.failure)
    const store = yield* ConfigStore
    if (!(yield* findProject(store, projectId))) {
      return yield* Effect.fail(new CliFailure({ code: "not_found", message: `project '${projectId}' not found` }))
    }
    const database = yield* store.createDatabase({
      projectId: projectId as Project["id"],
      name,
      engine: parsedEngine.value,
    })
    return { database }
  })

export const update = (
  ctx: CliContext,
  id: string,
  patch: DatabaseUpdatePatch
): Effect.Effect<{ database: Database }, CliFailure | ConfigError, ConfigStore> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "database update")
    const changes = {
      ...(patch.name && Option.isSome(patch.name) ? { name: patch.name.value } : {}),
      ...(patch.engine && Option.isSome(patch.engine) ? { engine: patch.engine.value } : {}),
      ...(patch.projectId && Option.isSome(patch.projectId) ? { projectId: patch.projectId.value } : {}),
    }
    if (Object.keys(changes).length === 0) {
      return yield* Effect.fail(
        new CliFailure({ code: "usage", message: "nothing to update; pass --name, --engine or --project" })
      )
    }
    if (changes.engine !== undefined) {
      const parsedEngine = parseEngine(changes.engine)
      if (!parsedEngine.ok) return yield* Effect.fail(parsedEngine.failure)
    }
    const store = yield* ConfigStore
    const database = yield* findDatabase(store, id)
    if (!database) return yield* Effect.fail(new CliFailure({ code: "not_found", message: `database '${id}' not found` }))
    if (changes.projectId !== undefined && !(yield* findProject(store, changes.projectId))) {
      return yield* Effect.fail(new CliFailure({ code: "not_found", message: `project '${changes.projectId}' not found` }))
    }
    const updated = yield* store.updateDatabase(id as Database["id"], {
      name: changes.name,
      engine: changes.engine as Engine | undefined,
      projectId: changes.projectId as Project["id"] | undefined,
    })
    void database
    return { database: updated }
  })

export const remove = (
  ctx: CliContext,
  id: string,
  yes: boolean
): Effect.Effect<{ deleted: boolean; databaseId: string }, CliFailure | ConfigError, ConfigStore> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "database delete")
    const store = yield* ConfigStore
    if ((yield* findDatabase(store, id)) === null) {
      return yield* Effect.fail(new CliFailure({ code: "not_found", message: `database '${id}' not found` }))
    }
    yield* requireYes(yes, "delete database")
    yield* store.deleteDatabase(id as Database["id"])
    return { deleted: true, databaseId: id }
  })