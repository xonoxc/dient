import { INSTALL_COMMAND } from "../lib/release"
import { CopyButton } from "./CopyButton"

const [command, pipe] = INSTALL_COMMAND.split(" | ")
const hostMarker = "raw.githubusercontent.com/"
const hostIndex = command.indexOf(hostMarker)
const splitAt = hostIndex === -1 ? command.length : hostIndex + hostMarker.length
const commandHead = command.slice(0, splitAt)
const commandTail = command.slice(splitAt)

export function InstallCommand({ className = "" }: { className?: string }) {
  return (
    <div className={`flex min-w-0 items-start gap-2.5 rounded-surface px-3 py-[11px] ${className}`.trim()}>
      <span className="pt-px text-xs text-accent" aria-hidden="true">
        $
      </span>
      <code className="flex-1 overflow-wrap-anywhere font-[inherit] text-[10px] leading-[1.7] whitespace-normal text-accentsoft">
        <span>
          {commandHead}
          <wbr />
          {commandTail}
        </span>{" "}
        <span className="whitespace-nowrap">| {pipe}</span>
      </code>
      <CopyButton text={INSTALL_COMMAND} />
    </div>
  )
}
