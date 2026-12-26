import { describe, expect, test } from "bun:test"
import {
  AGENT_ACTION_DONE,
  AGENT_ACTION_FAILED,
  AGENT_ACTION_KIND,
  AGENT_ACTION_STARTED,
  decodeAgentActionDetail,
  encodeAgentActionDetail,
  previewAgentAction,
} from "@/query/agent-action"

describe("agent action activity", () => {
  test("round-trips action details", () => {
    expect(AGENT_ACTION_KIND).toBe("app_action")
    for (const action of ["explorer.query.run", "explorer.row.delete"]) {
      for (const phase of [AGENT_ACTION_STARTED, AGENT_ACTION_DONE, AGENT_ACTION_FAILED]) {
        expect(phase.length).toBeGreaterThan(0)
        expect(decodeAgentActionDetail(encodeAgentActionDetail({ action }))).toEqual({ action })
      }
    }
  })

  test("keeps an error message when present", () => {
    expect(
      decodeAgentActionDetail(
        encodeAgentActionDetail({ action: "explorer.row.delete", error: "boom" })
      )
    ).toEqual({ action: "explorer.row.delete", error: "boom" })
  })

  test("rejects malformed details", () => {
    for (const detail of [null, "", "not json", "{}", '{"action":4}']) {
      expect(decodeAgentActionDetail(detail)).toBeNull()
    }
  })

  test("previews long action names", () => {
    const long = "explorer." + "a".repeat(200)
    const preview = previewAgentAction(long, 40)
    expect(preview).toHaveLength(40)
    expect(preview.endsWith("…")).toBe(true)
    expect(previewAgentAction("short.action")).toBe("short.action")
  })
})