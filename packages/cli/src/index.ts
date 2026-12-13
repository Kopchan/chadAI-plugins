import { pathToFileURL } from "node:url"
import {
  cancel,
  confirm,
  intro,
  isCancel,
  multiselect,
  note,
  outro,
  spinner,
  text,
} from "@clack/prompts"
import { KEY_PAGE_URL, modelsURL, verifyChadAIToken } from "chadai-plugin-core"
import open from "open"
import { parseArgs, USAGE } from "./args.js"
import { createInstallers } from "./registry.js"
import type { HarnessInstaller, InstallResult } from "./types.js"
import { errorMessage } from "./utils.js"

type TokenCheck =
  | { kind: "valid" }
  | { kind: "invalid"; status: number }
  | { kind: "unknown"; reason: string }

async function checkToken(token: string, baseUrl: string): Promise<TokenCheck> {
  const progress = spinner()
  progress.start("Проверяю токен…")
  try {
    // Cheap public gate requested by the setup flow.
    const site = await verifyChadAIToken({ token, timeoutMs: 15_000 })
    if (site.status === 401 || site.status === 403) {
      progress.stop(`Токен отклонён (HTTP ${site.status})`)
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
      progress.stop(`API отклонил токен (HTTP ${api.status})`)
      return { kind: "invalid", status: api.status }
    }
    if (api.ok) {
      progress.stop("Токен принят")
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
      `Откройте ${KEY_PAGE_URL}, скопируйте API-ключ и вставьте его в поле ниже.`,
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
      "Нет TTY для интерактивного ввода. Передайте действующий токен аргументом или в CHADAI_API_KEY.",
    )
  }
  for (;;) {
    const value = await text({
      message: "API-токен chad AI",
      placeholder: "chad-…",
    })

    if (isCancel(value)) {
      cancel("Настройка отменена.")
      process.exit(0)
    }

    const token = value.trim()
    if (!token) {
      // Empty Enter is the shortcut for "take me to the key page", then show
      // the prompt again. Ctrl+C is handled above.
      await openKeyPage()
      continue
    }

    const check = await checkToken(token, baseUrl)
    if (check.kind === "valid") return token
    if (check.kind === "invalid") {
      note(
        `Токен отклонён сервером (HTTP ${check.status}). Скопируйте действующий ключ и попробуйте снова.`,
        "Неверный токен",
      )
      continue
    }

    const proceed = await confirm({
      message: `Не удалось проверить токен (${check.reason}). Продолжить с этим токеном?`,
      initialValue: false,
    })
    if (isCancel(proceed)) {
      cancel("Настройка отменена.")
      process.exit(0)
    }
    if (proceed) return token
  }
}

async function obtainToken(
  initial: string | undefined,
  baseUrl: string,
): Promise<string> {
  if (!initial) return askToken(baseUrl)

  const check = await checkToken(initial, baseUrl)
  if (check.kind === "valid") return initial
  if (check.kind === "invalid") {
    note(
      `Токен из аргумента/CHADAI_API_KEY отклонён (HTTP ${check.status}). Введите другой.`,
      "Неверный токен",
    )
    return askToken(baseUrl)
  }

  const proceed = await confirm({
    message: `Не удалось проверить токен (${check.reason}). Продолжить?`,
    initialValue: true,
  })
  if (isCancel(proceed)) {
    cancel("Настройка отменена.")
    process.exit(0)
  }
  return proceed ? initial : askToken(baseUrl)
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

function summaryText(results: Array<{ installer: HarnessInstaller; result: InstallResult }>): string {
  return results
    .flatMap(({ installer, result }) => [
      `${installer.name}: ${result.ok ? "подключено" : "частично / с предупреждениями"}`,
      ...result.messages.map((message) => `  • ${message}`),
      ...result.warnings.map((warning) => `  ⚠ ${warning}`),
    ])
    .join("\n")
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
  if (options.help) {
    console.log(USAGE)
    return
  }

  if (!process.stdin.isTTY) {
    throw new Error(
      "Нет TTY для интерактивного ввода. Запустите chadai-setup в терминале.",
    )
  }

  intro("chad AI setup")
  note(`${KEY_PAGE_URL}\nBase URL: ${options.baseUrl}`, "Подключение")

  const token = await obtainToken(options.token, options.baseUrl)
  const installers = createInstallers()
  const detections = await detectAll(installers)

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
  if (!Array.isArray(selected) || selected.length === 0) {
    note("Ничего не выбрано — конфигурация не изменялась.", "Пропуск")
    outro("Готово.")
    return
  }

  const chosen = detections.filter((item) => selected.includes(item.installer.id))
  const results: Array<{ installer: HarnessInstaller; result: InstallResult }> = []

  for (const { installer } of chosen) {
    const progress = spinner()
    progress.start(`Настраиваю ${installer.name}…`)
    try {
      const result = await installer.install({ token, baseUrl: options.baseUrl })
      progress.stop(result.ok ? `${installer.name}: готово` : `${installer.name}: с предупреждениями`)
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
  }

  note(summaryText(results), "Итог")
  note(
    "• chad AI — активные модели\n• chad AI (Legacy) — устаревшие модели",
    "Доступные группы моделей",
  )
  outro("Готово. Перезапустите приложения, если они были открыты.")
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    cancel(errorMessage(error))
    process.exitCode = 1
  })
}