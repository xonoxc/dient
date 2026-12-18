import { Effect } from "effect"
import { APP_VERSION } from "@/version"
import { leaf } from "./shared"

export const versionCommand = leaf("version", {}, ctx => Effect.succeed({ version: APP_VERSION }))