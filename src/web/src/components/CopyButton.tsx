import { useEffect, useRef, useState } from "react"

type CopyButtonProps = {
  text: string
  label?: string
}

export function CopyButton({ text, label = "copy" }: CopyButtonProps) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const field = document.createElement("textarea")
      field.value = text
      field.setAttribute("readonly", "")
      field.style.position = "fixed"
      field.style.opacity = "0"
      document.body.appendChild(field)
      field.select()
      document.execCommand("copy")
      field.remove()
    }

    setCopied(true)
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setCopied(false), 1800)
  }

  const stateClasses = copied
    ? "border-accent bg-accent/6 text-accent"
    : "border-linebright bg-transparent text-muted hover:border-accent hover:bg-accent/6 hover:text-accent"

  return (
    <button
      type="button"
      className={`flex-none rounded-surface border px-2 py-[5px] font-[inherit] text-[12px] font-display leading-[1.5] tracking-normal transition-colors duration-150 ${stateClasses}`}
      onClick={copy}
      aria-live="polite"
    >
      {copied ? "copied ✓" : label}
    </button>
  )
}
