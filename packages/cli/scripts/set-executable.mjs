import { chmod } from "node:fs/promises"
import { fileURLToPath } from "node:url"

const target = fileURLToPath(new URL("../dist/index.js", import.meta.url))
try {
  await chmod(target, 0o755)
} catch {
  // Windows and read-only filesystems may not support chmod; npm sets the
  // executable bit from the package bin field on installation anyway.
}