import { DEFAULT_BASE_URL, KEY_PAGE_URL } from "chadai-plugin-core"
import type { CliOptions } from "./types.js"

/** Human-readable usage text, with the launcher that started the CLI. */
export function buildUsage(version: string, launcher = "npx"): string {
  return `chadAI Setup ${version}
Устанавливает плагины chad AI для OpenCode и DeepSeek Harness.

Использование:
  ${launcher} chadai-setup [опции]

Опции:
  -t, --token <token>     API ключ chad AI. Если не задан, сначала пробуются API ключи
                          из конфигов, затем будет запрошен новый. Пустое значение
                          (--token=) отключает использование сохранённых API ключей.
      --programs <list>   Harness через запятую: opencode,dsh (по умолчанию — выбор в TUI)
      --no-tui            Без интерактивного режима. Нужны --programs и -t.
      --legacy            Подключить устаревшие модели (chad AI Legacy).
      --no-legacy         Только актуальные модели.
      --dry-run           Показать план изменений, ничего не записывать
      --uninstall         Удалить плагины и их конфигурацию
      --no-backup         Не создавать резервные копии
      --base-url <url>    Base URL API (по умолчанию ${DEFAULT_BASE_URL})
  -h, --help              Показать справку
  -v, --version           Показать версию

Примеры:
  ${launcher} chadai-setup
  ${launcher} chadai-setup -t=chad-…
  ${launcher} chadai-setup --no-tui --programs=dsh,opencode --no-legacy -t=<your-api-key>
  ${launcher} chadai-setup --uninstall --programs=opencode,dsh

Обновление Setup:
  Интерактивный запуск проверяет npm и, если версия новее, предлагает
  перезапуститься на ней тем же менеджером, которым запущен Setup.
  Неинтерактивный режим ничего не спрашивает, но печатает WARN, если
  используется устаревшая версия.

API ключ:
  Получить: ${KEY_PAGE_URL}
  Нажмите «Создать ключ», введите любое имя (например, Harness) и сразу
  скопируйте ключ. Посмотреть его снова не получится.

Переменные окружения:
  CHADAI_API_KEY         API ключ, если не передан через --token
  CHADAI_BASE_URL        Base URL API (по умолчанию ${DEFAULT_BASE_URL})
  DSH_HOME               Каталог DeepSeek Harness (по умолчанию ~/.dsh)
  OPENCODE_CONFIG        Путь к opencode.json
  OPENCODE_CONFIG_DIR    Каталог конфигурации OpenCode
  XDG_CONFIG_HOME        Базовый XDG-каталог конфигурации
  NO_COLOR               Отключить цвета
`.trim()
}

function normalizeBaseURL(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "")
  if (!trimmed) return DEFAULT_BASE_URL
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Некорректный base URL: ${value}`)
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Base URL должен начинаться с http:// или https://: ${value}`)
  }
  return trimmed
}

function parsePrograms(value: string): string[] {
  const ids = value
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  if (ids.length === 0) throw new Error("--programs требует список: opencode,dsh")
  return ids
}

/** Read the value of an option given as `--flag value` or `--flag=value`. */
function optionValue(
  argv: readonly string[],
  index: number,
  argument: string,
  name: string,
): { value: string; consumed: number } {
  const prefix = `${name}=`
  if (argument.startsWith(prefix)) {
    const inline = argument.slice(prefix.length)
    if (inline) return { value: inline, consumed: 0 }
    // PowerShell may split `-t=<token>` into `-t=` and `<token>`.
    const next = argv[index + 1]
    if (!next || next.startsWith("-")) throw new Error(`${name} требует значение`)
    return { value: next, consumed: 1 }
  }
  const value = argv[index + 1]
  if (!value || value.startsWith("-")) throw new Error(`${name} требует значение`)
  return { value, consumed: 1 }
}

/**
 * Parse `chadai-setup [--token <token>] [--programs a,b] [--no-tui]`.
 *
 * Environment precedence: explicit flag > `CHADAI_API_KEY`/`CHADAI_BASE_URL`
 * > built-in defaults. A positional token argument loses to `-t/--token`.
 */
export function parseArgs(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): CliOptions {
  let token: string | undefined
  let tokenSource: CliOptions["tokenSource"]
  let tokenExplicitEmpty = false
  let baseUrl = env.CHADAI_BASE_URL?.trim() || DEFAULT_BASE_URL
  let help = false
  let version = false
  let noTui = false
  let dryRun = false
  let uninstall = false
  let backup = true
  let showLegacy: boolean | undefined
  const programs: string[] = []

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === undefined) continue

    if (argument === "-h" || argument === "--help") {
      help = true
      continue
    }

    if (argument === "-v" || argument === "--version") {
      version = true
      continue
    }

    if (argument === "-t" || argument === "--token" || argument.startsWith("-t=") || argument.startsWith("--token=")) {
      const name = argument.startsWith("--token") ? "--token" : "-t"
      if (argument === name || argument === `${name}=`) {
        const next = argv[index + 1]
        if (next && !next.startsWith("-")) {
          token = next
          tokenSource = "cli"
          index += 1
          continue
        }
        token = ""
        tokenSource = "cli"
        tokenExplicitEmpty = true
        continue
      }
      const { value, consumed } = optionValue(argv, index, argument, name)
      token = value
      tokenSource = "cli"
      index += consumed
      continue
    }

    if (argument === "--programs" || argument.startsWith("--programs=")) {
      const { value, consumed } = optionValue(argv, index, argument, "--programs")
      programs.push(...parsePrograms(value))
      index += consumed
      continue
    }

    if (argument === "--no-tui") {
      noTui = true
      continue
    }

    if (argument === "--dry-run") {
      dryRun = true
      continue
    }

    if (argument === "--uninstall") {
      uninstall = true
      continue
    }

    if (argument === "--no-backup") {
      backup = false
      continue
    }

    if (argument === "--legacy") {
      showLegacy = true
      continue
    }

    if (argument === "--no-legacy") {
      showLegacy = false
      continue
    }

    if (argument === "--base-url" || argument.startsWith("--base-url=")) {
      const { value, consumed } = optionValue(argv, index, argument, "--base-url")
      baseUrl = value
      index += consumed
      continue
    }

    if (argument.startsWith("-")) {
      throw new Error(`Неизвестная опция: ${argument}`)
    }

    throw new Error(`Лишний аргумент: ${argument}`)
  }

  const environmentToken = env.CHADAI_API_KEY?.trim()
  const selectedPrograms = programs.length > 0 ? [...new Set(programs)] : undefined
  const finalToken = tokenExplicitEmpty ? undefined : token?.trim() || environmentToken
  const finalSource = tokenExplicitEmpty
    ? undefined
    : token?.trim()
      ? "cli"
      : environmentToken
        ? "env"
        : undefined
  return {
    ...(finalToken ? { token: finalToken } : {}),
    ...(finalToken && finalSource ? { tokenSource: finalSource } : {}),
    ...(tokenExplicitEmpty ? { tokenExplicitEmpty: true } : {}),
    baseUrl: normalizeBaseURL(baseUrl),
    help,
    version,
    noTui,
    dryRun,
    uninstall,
    backup,
    ...(selectedPrograms ? { programs: selectedPrograms } : {}),
    ...(showLegacy !== undefined ? { showLegacy } : {}),
  }
}