import { emitKeypressEvents } from "node:readline"

/** Returned by {@link askSecret} when the user pressed Ctrl+C. */
export const SECRET_CANCELLED = Symbol("secret-cancelled")
export type SecretResult = string | typeof SECRET_CANCELLED

export interface SecretPromptOptions {
  message: string
  /** Shown while the field is empty, e.g. the "press Enter" shortcut. */
  hint: string
  /** Called on Enter with an empty field; the prompt is shown again after. */
  onEmpty?: () => void | Promise<void>
}

interface Keypress {
  name?: string
  ctrl?: boolean
  meta?: boolean
  sequence?: string
}

/**
 * Mask every character except the `chad-` prefix, so a user can still see that
 * a key was pasted while the secret itself never lands on screen.
 */
export function maskSecret(value: string): string {
  if (/^chad-/i.test(value)) {
    return `chad-${"•".repeat(Math.max(0, value.length - 5))}`
  }
  return "•".repeat(value.length)
}

/**
 * Read a secret without echoing it.
 *
 * `@clack/prompts` has a password prompt but neither supports a placeholder
 * hint nor keeps a prefix visible, so this small raw-mode prompt fills the gap
 * and renders next to the rest of the clack UI.
 */
export async function askSecret(options: SecretPromptOptions): Promise<SecretResult> {
  const { stdin, stdout } = process
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new Error("Нет TTY для скрытого ввода API ключа")
  }

  emitKeypressEvents(stdin)
  const wasRaw = stdin.isRaw
  stdin.setRawMode(true)
  stdin.resume()

  let value = ""
  /** Lines currently painted, so the next frame can erase exactly them. */
  let frame: string[] = []

  const erase = (): void => {
    if (frame.length === 0) return
    if (frame.length > 1) stdout.write(`\x1b[${frame.length - 1}A`)
    for (let index = 0; index < frame.length; index += 1) {
      stdout.write("\r\x1b[2K")
      if (index < frame.length - 1) stdout.write("\x1b[1B")
    }
    if (frame.length > 1) stdout.write(`\x1b[${frame.length - 1}A`)
    stdout.write("\r")
    frame = []
  }

  const paint = (): void => {
    erase()
    const body = value ? maskSecret(value) : `\x1b[2m${options.hint}\x1b[22m`
    frame = [`\x1b[36m◇\x1b[39m  ${options.message}`, `\x1b[2m│\x1b[22m  ${body}`]
    stdout.write(frame.join("\n"))
  }

  return new Promise<SecretResult>((resolvePromise) => {
    let settled = false

    const restore = (): void => {
      stdin.off("keypress", onKeypress)
      stdin.setRawMode(wasRaw ?? false)
      stdin.pause()
    }

    const finish = (result: SecretResult, display: string): void => {
      if (settled) return
      settled = true
      restore()
      erase()
      stdout.write(
        `\x1b[36m◇\x1b[39m  ${options.message}\n\x1b[2m│\x1b[22m  ${display}\n`,
      )
      resolvePromise(result)
    }

    const onKeypress = (sequence: string, key: Keypress): void => {
      if (key.ctrl && key.name === "c") {
        finish(SECRET_CANCELLED, "\x1b[31mОтменено\x1b[39m")
        return
      }

      if (key.name === "return" || key.name === "enter") {
        if (!value) {
          erase()
          void Promise.resolve(options.onEmpty?.()).finally(() => {
            if (!settled) paint()
          })
          return
        }
        finish(value, maskSecret(value))
        return
      }

      if (key.name === "backspace" || key.name === "delete") {
        value = value.slice(0, -1)
        paint()
        return
      }

      if (key.ctrl && key.name === "u") {
        value = ""
        paint()
        return
      }

      // Arrows, Tab, Home/End and other named keys are ignored.
      if (key.name && key.name.length > 1) return
      if (key.ctrl || key.meta) return

      const raw = key.sequence ?? sequence ?? ""
      // Drop control characters and keep everything printable (including a
      // whole pasted token, which arrives as one sequence on some terminals).
      const printable = raw.replace(/[\u0000-\u001f\u007f]/g, "")
      if (!printable) return
      value += printable
      paint()
    }

    stdin.on("keypress", onKeypress)
    paint()
  })
}