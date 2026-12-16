import { readFileSync, realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"
import {
  cancel,
  confirm,
  intro,
  isCancel,
  multiselect,
  note,
  outro,
  spinner,
} from "@clack/prompts"
import { KEY_PAGE_URL, modelsURL, verifyChadAIToken } from "chadai-plugin-core"
import open from "open"
import { buildUsage, parseArgs } from "./args.js"
import { readDshApiKey } from "./dsh.js"
import { readOpenCodeApiKey } from "./opencode.js"
import { askSecret, SECRET_CANCELLED } from "./prompt.js"
import { createInstallers } from "./registry.js"
import type {
  CliOptions,
  HarnessInstaller,
  InstallContext,
  InstallResult,
} from "./types.js"
import {
  disableAnsiColors,
  errorMessage,
  fetchLatestNpmVersion,
  outdatedVersionWarning,
  packageRunnerName,
  resolvePackageRunner,
  runInteractiveCommand,
  selfUpdateAvailable,
  setTerminalTitle,
} from "./utils.js"

const APP_NAME = "chadAI Setup"

/** Non-interactive example spelled with the launcher that started the CLI. */
function nonInteractiveExample(env: NodeJS.ProcessEnv = process.env): string {
  return `${packageRunnerName(env)} chadai-setup --no-tui --programs=dsh,opencode -t=<your-api-key>`
}

/** Package version read next to both `src/index.ts` and `dist/index.js`. */
function packageVersion(): string {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8")
    const parsed = JSON.parse(raw) as { version?: string }
    return parsed.version ?? "0.0.0"
  } catch {
    return "0.0.0"
  }
}

/** Banner with the running version, printed on every start. */
function appTitle(): string {
  return `${APP_NAME} ${packageVersion()}`
}

type TokenCheck =
  | { kind: "valid" }
  | { kind: "invalid"; status: number }
  | { kind: "unknown"; reason: string }

interface Progress {
  start(message: string): void
  stop(message: string): void
}

/** Spinner for the TUI. */
function clackProgress(): Progress {
  const progress = spinner()
  let running = false
  return {
    start(message) {
      progress.start(message)
      running = true
    },
    stop(message) {
      if (running) progress.stop(message)
      else console.log(message)
      running = false
    },
  }
}

/** Plain log lines for `--no-tui` (no ANSI animation in CI logs). */
const plainProgress: Progress = {
  start(message) {
    console.log(message)
  },
  stop(message) {
    console.log(message)
  },
}

async function checkToken(
  token: string,
  baseUrl: string,
  progress: Progress = clackProgress(),
): Promise<TokenCheck> {
  progress.start("Проверяю API ключ…")
  try {
    // Cheap public gate requested by the setup flow.
    const site = await verifyChadAIToken({ token, timeoutMs: 15_000 })
    if (site.status === 401 || site.status === 403) {
      progress.stop(`API ключ отклонён (HTTP ${site.status})`)
      return { kind: "invalid", status: site.status }
    }

    // The public page itself may answer 200 for every visitor (it is a static
    // site), so confirm the key against the actual models endpoint as well.
    const api = await verifyChadAIToken({
      token,
      verifyURL: modelsURL({ baseURL: baseUrl }),
      timeoutMs: 15_000,
    })
    if (api.status === 401 || api.status === 403) {
      progress.stop(`API отклонил ключ (HTTP ${api.status})`)
      return { kind: "invalid", status: api.status }
    }
    if (api.ok) {
      progress.stop("API ключ принят")
      return { kind: "valid" }
    }

    progress.stop(`Сервер ответил HTTP ${api.status}`)
    return { kind: "unknown", reason: `HTTP ${api.status}` }
  } catch (error) {
    progress.stop("Проверка недоступна")
    return { kind: "unknown", reason: errorMessage(error) }
  }
}

async function openKeyPage(): Promise<void> {
  try {
    await open(KEY_PAGE_URL)
    note(
      `Открыл ${KEY_PAGE_URL} в браузере.\nСкопируйте ключ и вставьте его в поле ниже.`,
      "Получение ключа",
    )
  } catch (error) {
    note(
      `Не удалось открыть браузер автоматически.\nОткройте ${KEY_PAGE_URL} вручную.\n${errorMessage(error)}`,
      "Получение ключа",
    )
  }
}

async function askToken(baseUrl: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error(
      `Нет TTY для интерактивного ввода. Используйте: ${nonInteractiveExample()}`,
    )
  }

  note(
    [
      `API ключ можно получить здесь: ${KEY_PAGE_URL}`,
      "Нажмите «Создать ключ», введите любое имя (например, Harness) и сразу скопируйте ключ.",
      "Посмотреть ключ снова не получится — при потере придётся создать новый.",
    ].join("\n\n"),
    "Получение API ключа",
  )

  for (;;) {
    const value = await askSecret({
      message: "API ключ chad AI",
      hint: "[ Enter ] — открыть в браузере",
      onEmpty: openKeyPage,
    })

    if (value === SECRET_CANCELLED) {
      cancel("Настройка отменена.")
      process.exit(0)
    }

    const token = value.trim()
    if (!token) continue

    const check = await checkToken(token, baseUrl)
    if (check.kind === "valid") return token
    if (check.kind === "invalid") {
      note(
        `API ключ отклонён сервером (HTTP ${check.status}). Скопируйте действующий ключ и попробуйте снова.`,
        "Неверный API ключ",
      )
      continue
    }

    const proceed = await confirm({
      message: `Не удалось проверить API ключ (${check.reason}). Продолжить с этим API ключом?`,
      initialValue: false,
    })
    if (isCancel(proceed)) {
      cancel("Настройка отменена.")
      process.exit(0)
    }
    if (proceed) return token
  }
}

interface TokenCandidate {
  token: string
  source: string
}

/** Saved keys from the harness configs this tool can read. */
async function collectSavedTokens(detections: Detection[]): Promise<TokenCandidate[]> {
  const result: TokenCandidate[] = []
  for (const { installer, detected } of detections) {
    if (!detected) continue
    try {
      if (installer.id === "opencode") {
        const token = await readOpenCodeApiKey()
        if (token) result.push({ token, source: "OpenCode config" })
      } else if (installer.id === "dsh") {
        const token = await readDshApiKey()
        if (token) result.push({ token, source: "DSH credentials" })
      }
    } catch {
      // A broken config simply does not become a candidate.
    }
  }
  return result
}

async function obtainToken(
  options: CliOptions,
  baseUrl: string,
  saved: TokenCandidate[],
): Promise<string> {
  if (options.tokenExplicitEmpty) return askToken(baseUrl)

  const candidates: TokenCandidate[] = []
  if (options.token && options.tokenSource === "cli") {
    candidates.push({ token: options.token, source: "аргумент/--token" })
  }
  if (options.tokenSource !== "cli") candidates.push(...saved)
  if (options.token && options.tokenSource === "env") {
    candidates.push({ token: options.token, source: "CHADAI_API_KEY" })
  }

  const seen = new Set<string>()
  const unique = candidates.filter((candidate) => {
    const value = candidate.token.trim()
    if (!value || seen.has(value)) return false
    seen.add(value)
    return true
  })

  for (const candidate of unique) {
    const check = await checkToken(candidate.token, baseUrl)
    if (check.kind === "valid") {
      if (candidate.source !== "аргумент/--token") {
        note(`Использую API ключ из ${candidate.source}.`, "API ключ")
      }
      return candidate.token
    }
    if (check.kind === "invalid") continue

    if (candidate.source === "аргумент/--token") {
      const proceed = await confirm({
        message: `Не удалось проверить API ключ (${check.reason}). Продолжить?`,
        initialValue: true,
      })
      if (isCancel(proceed)) {
        cancel("Настройка отменена.")
        process.exit(0)
      }
      if (proceed) return candidate.token
    }
  }

  if (unique.length > 0) {
    note("Сохранённый или переданный API ключ не подошёл. Введите новый.", "Неверный API ключ")
  }
  return askToken(baseUrl)
}

/** Static catalogs left by chadai-connect in the selected harnesses. */
async function collectStaticArtifacts(
  installers: HarnessInstaller[],
): Promise<Array<{ installer: HarnessInstaller; description: string }>> {
  const found: Array<{ installer: HarnessInstaller; description: string }> = []
  for (const installer of installers) {
    if (!installer.findStaticCatalog) continue
    try {
      for (const description of await installer.findStaticCatalog()) {
        found.push({ installer, description })
      }
    } catch {
      // Detection is best-effort; installation still works.
    }
  }
  return found
}

async function removeStaticArtifacts(
  installers: HarnessInstaller[],
  backup = true,
): Promise<string[]> {
  const messages: string[] = []
  for (const installer of installers) {
    if (!installer.removeStaticCatalog) continue
    try {
      messages.push(...(await installer.removeStaticCatalog(backup)))
    } catch (error) {
      messages.push(`${installer.name}: не удалось удалить статический каталог: ${errorMessage(error)}`)
    }
  }
  return messages
}

interface Detection {
  installer: HarnessInstaller
  detected: boolean
  detail: string
}

async function detectAll(installers: HarnessInstaller[]): Promise<Detection[]> {
  return Promise.all(
    installers.map(async (installer) => {
      try {
        const result = await installer.detect()
        return { installer, detected: result.detected, detail: result.detail }
      } catch (error) {
        return { installer, detected: false, detail: `ошибка проверки: ${errorMessage(error)}` }
      }
    }),
  )
}

function selectPrograms(
  ids: readonly string[],
  installers: HarnessInstaller[],
): HarnessInstaller[] {
  const available = installers.map((installer) => installer.id)
  const unknown = ids.filter((id) => !available.includes(id))
  if (unknown.length > 0) {
    throw new Error(
      `Неизвестная программа: ${unknown.join(", ")}. Доступны: ${available.join(", ")}`,
    )
  }
  return installers.filter((installer) => ids.includes(installer.id))
}

async function pickPrograms(detections: Detection[]): Promise<HarnessInstaller[]> {
  const selected = await multiselect({
    message: "В какие программы подключить chad AI?",
    options: detections.map(({ installer, detail, detected }) => ({
      value: installer.id,
      label: installer.name,
      hint: `${installer.description} — ${detected ? `найдено: ${detail}` : `не найдено: ${detail}`}`,
    })),
    initialValues: detections.filter((item) => item.detected).map((item) => item.installer.id),
    required: false,
  })

  if (isCancel(selected)) {
    cancel("Настройка отменена.")
    process.exit(0)
  }
  if (!Array.isArray(selected) || selected.length === 0) return []

  return detections
    .filter((item) => selected.includes(item.installer.id))
    .map((item) => item.installer)
}

async function askLegacy(): Promise<boolean> {
  note(
    [
      "chad AI — актуальные модели, например:",
      "  OpenAI gpt-6.3-astra · Anthropic claude-5.5-opus · Google gemini-4-argon",
      "",
      "chad AI (Legacy) — устаревшие модели тех же компаний:",
      "  OpenAI gpt-4.1 · Anthropic claude-4.1-opus · Google gemini-2.5-pro",
      "",
      "Legacy обычно дешевле, но слабее и без новых возможностей.",
    ].join("\n"),
    "Какие модели подключить",
  )

  const answer = await confirm({
    message: "Подключить legacy-модели?",
    initialValue: false,
  })
  if (isCancel(answer)) {
    cancel("Настройка отменена.")
    process.exit(0)
  }
  return answer
}

function summaryText(
  results: Array<{ installer: HarnessInstaller; result: InstallResult }>,
): string {
  return results
    .flatMap(({ installer, result }) => [
      `${installer.name}: ${result.ok ? "подключено" : "частично / с предупреждениями"}`,
      ...result.messages.map((message) => `  • ${message}`),
      ...(result.backupPaths ?? []).map((path) => `  ↳ бэкап: ${path}`),
      ...result.warnings.map((warning) => `  ⚠ ${warning}`),
    ])
    .join("\n")
}

function groupsText(showLegacy: boolean): string {
  return showLegacy
    ? "• chad AI — актуальные модели\n• chad AI (Legacy) — устаревшие модели"
    : "• chad AI — актуальные модели"
}

async function runInstallers(
  installers: HarnessInstaller[],
  context: InstallContext,
  interactive: boolean,
): Promise<Array<{ installer: HarnessInstaller; result: InstallResult }>> {
  const results: Array<{ installer: HarnessInstaller; result: InstallResult }> = []

  for (const installer of installers) {
    if (interactive) {
      const progress = spinner()
      progress.start(`Настраиваю ${installer.name}…`)
      try {
        const result = await installer.install(context)
        progress.stop(
          result.ok ? `${installer.name}: готово` : `${installer.name}: с предупреждениями`,
        )
        results.push({ installer, result })
      } catch (error) {
        progress.stop(`${installer.name}: ошибка`)
        results.push({
          installer,
          result: {
            ok: false,
            messages: [],
            warnings: [errorMessage(error)],
            configPaths: [],
          },
        })
      }
      continue
    }

    console.log(`Настраиваю ${installer.name}…`)
    try {
      const result = await installer.install(context)
      console.log(`${installer.name}: ${result.ok ? "готово" : "с предупреждениями"}`)
      results.push({ installer, result })
    } catch (error) {
      console.log(`${installer.name}: ошибка`)
      results.push({
        installer,
        result: {
          ok: false,
          messages: [],
          warnings: [errorMessage(error)],
          configPaths: [],
        },
      })
    }
  }

  return results
}

async function runUninstall(
  installers: HarnessInstaller[],
  dryRun: boolean,
  interactive: boolean,
  backup = true,
): Promise<Array<{ installer: HarnessInstaller; result: InstallResult }>> {
  const results: Array<{ installer: HarnessInstaller; result: InstallResult }> = []

  for (const installer of installers) {
    const action = installer.uninstall
    const run = async (): Promise<InstallResult> => {
      if (!action) {
        return {
          ok: false,
          messages: [],
          warnings: [`Удаление для ${installer.name} не поддерживается`],
          configPaths: [],
        }
      }
      return action({ dryRun, backup })
    }

    if (interactive) {
      const progress = spinner()
      progress.start(`Удаляю ${installer.name}…`)
      try {
        const result = await run()
        progress.stop(result.ok ? `${installer.name}: готово` : `${installer.name}: с предупреждениями`)
        results.push({ installer, result })
      } catch (error) {
        progress.stop(`${installer.name}: ошибка`)
        results.push({
          installer,
          result: { ok: false, messages: [], warnings: [errorMessage(error)], configPaths: [] },
        })
      }
      continue
    }

    console.log(`Удаляю ${installer.name}…`)
    try {
      const result = await run()
      console.log(`${installer.name}: ${result.ok ? "готово" : "с предупреждениями"}`)
      results.push({ installer, result })
    } catch (error) {
      console.log(`${installer.name}: ошибка`)
      results.push({
        installer,
        result: { ok: false, messages: [], warnings: [errorMessage(error)], configPaths: [] },
      })
    }
  }

  return results
}

function uninstallSummary(
  results: Array<{ installer: HarnessInstaller; result: InstallResult }>,
): string {
  return results
    .flatMap(({ installer, result }) => [
      `${installer.name}: ${result.ok ? "удалено" : "с предупреждениями"}`,
      ...result.messages.map((message) => `  • ${message}`),
      ...(result.backupPaths ?? []).map((path) => `  ↳ бэкап: ${path}`),
      ...result.warnings.map((warning) => `  ⚠ ${warning}`),
    ])
    .join("\n")
}

function requireToken(
  options: { token?: string },
  baseUrl: string,
): Promise<string> {
  if (!options.token) {
    return Promise.reject(
      new Error(`Не хватает API ключа: -t=<your-api-key>\nПример: ${nonInteractiveExample()}`),
    )
  }
  const token = options.token
  return checkToken(token, baseUrl, plainProgress).then((check) => {
    if (check.kind === "valid") return token
    if (check.kind === "invalid") {
      throw new Error(`API ключ отклонён сервером (HTTP ${check.status})`)
    }
    throw new Error(`Не удалось проверить API ключ: ${check.reason}`)
  })
}

/** Manual update command spelled with the detected launcher. */
function selfUpdateHint(latest: string): string {
  return `${packageRunnerName()} chadai-setup@${latest}`
}

/** Non-interactive runs report an outdated build instead of prompting. */
async function warnIfOutdated(env: NodeJS.ProcessEnv): Promise<void> {
  const current = packageVersion()
  const latest = await fetchLatestNpmVersion("chadai-setup", fetch, 3_000)
  if (!latest || !selfUpdateAvailable(current, latest)) return
  console.warn(outdatedVersionWarning(current, latest, packageRunnerName(env)))
}

/**
 * Check npm for a newer `chadai-setup` and, in interactive mode, offer to
 * re-run the newer build with the same arguments.
 *
 * Returns `true` when the caller should stop: either the newer build ran or the
 * user cancelled the prompt.
 */
async function offerSelfUpdate(argv: readonly string[]): Promise<boolean> {
  const current = packageVersion()
  const latest = await fetchLatestNpmVersion("chadai-setup")
  if (!selfUpdateAvailable(current, latest) || !latest) return false

  const answer = await confirm({
    message: `Доступна chadai-setup ${latest} (у вас ${current}). Обновить и перезапустить?`,
    initialValue: true,
  })
  if (isCancel(answer)) {
    cancel("Отменено.")
    return true
  }
  if (!answer) {
    note(`Продолжаю в ${current}. Обновить позже: ${selfUpdateHint(latest)}`, "Обновление")
    return false
  }

  const code = await runSelfUpdate(latest, argv)
  if (code === null) {
    note(
      `Не удалось запустить ${resolvePackageRunner().command}. Продолжаю в ${current}; обновить вручную: ${selfUpdateHint(latest)}`,
      "Обновление",
    )
    return false
  }
  process.exitCode = code
  return true
}

/**
 * Relaunch the newer build with the package manager that started Setup.
 * Falls back to `npx` when the detected runner is not installed.
 */
async function runSelfUpdate(
  latest: string,
  argv: readonly string[],
): Promise<number | null> {
  const runner = resolvePackageRunner()
  const spec = `chadai-setup@${latest}`
  const code = await runInteractiveCommand(runner.command, [...runner.prefix, spec, ...argv])
  if (code !== null || runner.command === "npx") return code
  return runInteractiveCommand("npx", ["--yes", spec, ...argv])
}

/**
 * Run the interactive setup.
 *
 * Exported for tests and embedding; the process guard at the bottom only runs
 * when the file is executed as the package binary.
 */
export async function main(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const options = parseArgs(argv, env)
  const launcher = packageRunnerName(env)
  if (options.help) {
    console.log(buildUsage(packageVersion(), launcher))
    return
  }

  if (options.version) {
    console.log(packageVersion())
    return
  }

  const installers = createInstallers()
  const requested = options.programs
    ? selectPrograms(options.programs, installers)
    : undefined

  if (options.uninstall) {
    const nonInteractive = options.noTui || requested !== undefined
    if (options.noTui && !requested) {
      throw new Error("Для --no-tui с --uninstall нужен --programs=opencode,dsh")
    }
    if (nonInteractive) await warnIfOutdated(env)
    if (!nonInteractive && !process.stdin.isTTY) {
      throw new Error(
        "Нет TTY для интерактивного режима.\nИспользуйте: " +
          `${launcher} chadai-setup --uninstall --no-tui --programs=opencode,dsh`,
      )
    }
    if (!nonInteractive && (await offerSelfUpdate(argv))) return

    setTerminalTitle(APP_NAME)
    disableAnsiColors()
    const detections = requested ? undefined : await detectAll(installers)
    if (nonInteractive) console.log(appTitle())
    else intro(`${appTitle()} — удаление`)

    const selected = requested ?? (await pickPrograms(detections ?? []))
    if (selected.length === 0) {
      if (nonInteractive) console.log("Ничего не выбрано.")
      else {
        note("Ничего не выбрано — конфигурация не изменялась.", "Пропуск")
        outro("Готово.")
      }
      return
    }

    const results = await runUninstall(selected, options.dryRun, !nonInteractive, options.backup)
    if (nonInteractive) {
      console.log("")
      console.log(options.dryRun ? "План удаления (--dry-run)" : "Итог:")
      console.log(uninstallSummary(results))
      return
    }

    note(uninstallSummary(results), "Итог")
    outro(
      options.dryRun
        ? "План удаления готов. Файлы не изменены."
        : "Готово. Перезапустите приложения, если они были открыты.",
    )
    return
  }

  const nonInteractive =
    options.noTui || (requested !== undefined && options.token !== undefined)

  if (options.noTui) {
    const missing: string[] = []
    if (!options.token) missing.push("-t=<your-api-key>")
    if (!requested || requested.length === 0) missing.push("--programs=dsh,opencode")
    if (missing.length > 0) {
      throw new Error(
        `Для --no-tui не хватает: ${missing.join(", ")}\nПример: ${nonInteractiveExample(env)}`,
      )
    }
  }
  if (nonInteractive) await warnIfOutdated(env)

  if (!nonInteractive && !process.stdin.isTTY) {
    throw new Error(
      `Нет TTY для интерактивного режима.\nИспользуйте: ${nonInteractiveExample(env)}`,
    )
  }
  if (!nonInteractive && (await offerSelfUpdate(argv))) return

  setTerminalTitle(APP_NAME)
  disableAnsiColors()

  const showLegacy = options.showLegacy ?? true

  if (nonInteractive) {
    console.log(appTitle())
    console.log(`Base URL: ${options.baseUrl}`)
    const token = await requireToken(options, options.baseUrl)
    const results = await runInstallers(
      requested ?? [],
      { token, baseUrl: options.baseUrl, showLegacy, dryRun: options.dryRun, backup: options.backup },
      false,
    )

    const artifacts = await collectStaticArtifacts(requested ?? [])
    if (artifacts.length > 0) {
      console.log("")
      console.log("Найден провайдер chadai в статическом конфиге:")
      for (const artifact of artifacts) {
        console.log(`  ⚠ ${artifact.installer.name}: ${artifact.description}`)
      }
      console.log("  Удаляется только запись провайдера chadai, остальной конфиг сохраняется.")
      console.log("  В режиме --no-tui ничего не удаляется: удалите вручную или запустите без --no-tui.")
    }

    console.log("")
    console.log(options.dryRun ? "План изменений (--dry-run)" : "Итог:")
    console.log(summaryText(results))
    if (!options.dryRun) {
      console.log("")
      console.log(groupsText(showLegacy))
    }
    return
  }

  intro(appTitle())
  const detections = await detectAll(installers)
  const saved = await collectSavedTokens(detections)
  const token = await obtainToken(options, options.baseUrl, saved)

  const selected = requested ?? (await pickPrograms(detections))
  if (selected.length === 0) {
    note("Ничего не выбрано — конфигурация не изменялась.", "Пропуск")
    outro("Готово.")
    return
  }

  const artifacts = await collectStaticArtifacts(selected)
  let cleanupMessages: string[] = []
  if (artifacts.length > 0) {
    note(
      [
        ...artifacts.map(({ installer, description }) => `• ${installer.name}: ${description}`),
        "",
        "Будет удалена только запись провайдера chadai (провайдер и его модели).",
        "Остальные настройки файлов сохраняются, перед изменением делается бэкап.",
      ].join("\n"),
      "Найден провайдер chadai в статическом конфиге",
    )
    if (options.dryRun) {
      note("При обычном запуске будет предложено удаление провайдера chadai.", "Очистка")
    } else {
      const remove = await confirm({
        message: "Удалить статический провайдер chadai перед установкой плагина?",
        initialValue: true,
      })
      if (isCancel(remove)) {
        cancel("Настройка отменена.")
        process.exit(0)
      }
      if (remove) cleanupMessages = await removeStaticArtifacts(selected, options.backup)
    }
  }

  const legacy = options.showLegacy ?? (await askLegacy())

  const results = await runInstallers(
    selected,
    {
      token,
      baseUrl: options.baseUrl,
      showLegacy: legacy,
      dryRun: options.dryRun,
      backup: options.backup,
    },
    true,
  )

  note(summaryText(results), "Итог")
  if (cleanupMessages.length > 0) note(cleanupMessages.join("\n"), "Очистка")
  if (!options.dryRun) note(groupsText(legacy), "Доступные группы моделей")
  outro(
    options.dryRun
      ? "План готов. Файлы не изменены."
      : "Готово. Перезапустите приложения, если они были открыты.",
  )
}

const entry = process.argv[1]
if (entry) {
  // Compare real paths: `npm link` and `npx` execute the binary through a
  // symlink, while `import.meta.url` already points at the resolved file.
  try {
    const self = realpathSync(fileURLToPath(import.meta.url))
    if (realpathSync(entry) === self) {
      main().catch((error: unknown) => {
        cancel(errorMessage(error))
        process.exitCode = 1
      })
    }
  } catch {
    // Not executed as a file (or the path disappeared); stay importable.
  }
}