import { INSTALL_COMMAND } from "../lib/release"
import { CopyButton } from "./CopyButton"

const [command, pipe] = INSTALL_COMMAND.split(" | ")
const hostMarker = "raw.githubusercontent.com/"
const hostIndex = command.indexOf(hostMarker)
const splitAt = hostIndex === -1 ? command.length : hostIndex + hostMarker.length
const commandHead = command.slice(0, splitAt)
const commandTail = command.slice(splitAt)

export function InstallCommand() {
  return (
    <div className="install-command">
      <span className="prompt" aria-hidden="true">
        $
      </span>
      <code>
        <span className="cmd-url">
          {commandHead}
          <wbr />
          {commandTail}
        </span>{" "}
        <span className="cmd-pipe">| {pipe}</span>
      </code>
      <CopyButton text={INSTALL_COMMAND} />
    </div>
  )
}
