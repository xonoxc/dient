import { Effect, Option } from "effect"
import { ConfigStore, type ConfigStoreService } from "@/config"
import type { Project } from "@/domain"
import { CliFailure } from "../errors"
import type { CliContext } from "../context"
import { requireWritable, requireYes } from "./util"

const findProject = (store: ConfigStoreService, id: string): Effect.Effect<Project | null, ConfigError> =>
  store.listProjects().pipe(Effect.map(projects => projects.find(project => project.id === id) ?? null))

type ConfigError = import("@/config").ConfigError

export const list = (ctx: CliContext): Effect.Effect<{ projects: ReadonlyArray<Project> }, ConfigError, ConfigStore> =>
  ConfigStore.pipe(
    Effect.flatMap(store => store.listProjects().pipe(Effect.map(projects => ({ projects }))))
  )

export const show = (ctx: CliContext, id: string): Effect.Effect<{ project: Project }, ConfigError | CliFailure, ConfigStore> =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const project = yield* findProject(store, id)
    if (!project) {
      return yield* Effect.fail(new CliFailure({ code: "not_found", message: `project '${id}' not found` }))
    }
    return { project }
  })

export const create = (
  ctx: CliContext,
  name: string
): Effect.Effect<{ project: Project }, ConfigError | CliFailure, ConfigStore> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "project create")
    const store = yield* ConfigStore
    const trimmed = name.trim()
    if (trimmed === "") {
      return yield* Effect.fail(new CliFailure({ code: "usage", message: "--name is required and must not be empty" }))
    }
    const project = yield* store.createProject({ name: trimmed })
    return { project }
  })

export const rename = (
  ctx: CliContext,
  id: string,
  name: string
): Effect.Effect<{ project: Project }, ConfigError | CliFailure, ConfigStore> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "project rename")
    const store = yield* ConfigStore
    const trimmed = name.trim()
    if (trimmed === "") {
      return yield* Effect.fail(new CliFailure({ code: "usage", message: "--name is required and must not be empty" }))
    }
    if ((yield* findProject(store, id)) === null) {
      return yield* Effect.fail(new CliFailure({ code: "not_found", message: `project '${id}' not found` }))
    }
    const project = yield* store.updateProject(id as Project["id"], trimmed)
    return { project }
  })

export const remove = (
  ctx: CliContext,
  id: string,
  yes: boolean
): Effect.Effect<{ deleted: boolean; projectId: string }, ConfigError | CliFailure, ConfigStore> =>
  Effect.gen(function* () {
    yield* requireWritable(ctx.readOnly, "project delete")
    const store = yield* ConfigStore
    if ((yield* findProject(store, id)) === null) {
      return yield* Effect.fail(new CliFailure({ code: "not_found", message: `project '${id}' not found` }))
    }
    yield* requireYes(yes, "delete project")
    yield* store.deleteProject(id as Project["id"])
    return { deleted: true, projectId: id }
  })