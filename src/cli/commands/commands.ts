import { Effect } from "effect"
import { MANIFEST } from "../manifest"
import { leaf } from "./shared"

export const commandsCommand = leaf("commands", {}, () => Effect.succeed({ commands: MANIFEST }))