import { dshInstaller } from "./dsh.js"
import { openCodeInstaller } from "./opencode.js"
import type { HarnessInstaller } from "./types.js"

/**
 * Installers shown in the TUI.
 *
 * Future clients (Cline, Roo Code, Continue, LibreChat, …) only need to add
 * one `HarnessInstaller` object here; the wizard, detection and summary are
 * already generic.
 */
export const installers: HarnessInstaller[] = [openCodeInstaller, dshInstaller]

/** Return a copy so callers cannot mutate module state by accident. */
export function createInstallers(): HarnessInstaller[] {
  return [...installers]
}