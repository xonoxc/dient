import { describe, expect, test } from "bun:test"
import { MANIFEST } from "@/cli/manifest"
import { commandTree } from "@/cli/root"

const flatten = (command: any, prefix: ReadonlyArray<string>): Array<Array<string>> => {
  const children = (command.subcommands ?? []).flatMap((entry: any) => entry.commands)
  if (children.length === 0) return [[...prefix, command.name]]
  return children.flatMap((child: any) => flatten(child, [...prefix, command.name]))
}

const leafPaths = (tree: any): Array<string> =>
  (tree.subcommands ?? []).flatMap((entry: any) => entry.commands.flatMap((command: any) => flatten(command, []).map(segments => segments.join(" "))))

describe("command manifest", () => {
  test("covers every root leaf exactly once", () => {
    const paths = leafPaths(commandTree() as any).filter(path => path !== "dient")
    const manifestPaths = MANIFEST.map(entry => entry.path)
    expect(new Set(manifestPaths).size).toBe(manifestPaths.length)
    expect([...paths].sort()).toEqual([...manifestPaths].sort())
  })

  test("entries have summaries and no empty flags for mutations", () => {
    for (const item of MANIFEST) {
      expect(item.summary.length).toBeGreaterThan(0)
      if (item.mutating) expect(item.flags.length + item.args.length).toBeGreaterThan(0)
    }
  })
})
