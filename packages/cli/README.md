# chadAI Setup

Кроссплатформенная CLI/TUI-утилита, которая устанавливает **плагины**
[chad AI](https://chadgpt.ru) для **OpenCode** и **DeepSeek Harness** (DSH)
и подключает модели агрегатора.

Интерактивный режим:

```bash
npx chadai-setup
```

Без вопросов:

```bash
npx chadai-setup --no-tui --programs=dsh,opencode --no-legacy -t=<ваш-api-ключ>
```

![chadAI Setup: скрытый ввод API ключа, выбор программ, legacy-модели и итог](assets/chadai-setup.png)

## Чем отличается от [chadAI Connect](https://npmjs.com/package/chadai-connect)

Обе утилиты подключают chad AI, но делают это по-разному.

**`npx chadai-connect`** — разовый генератор статического конфига:

- забирает `/v1/models` один раз и показывает модели колонками;
- записывает выбранные модели прямо в конфиг;
- переиспользует API ключ из конфигов для опроса списка;
- контекст, vision и reasoning берёт из эвристик по семейству модели;
- новые модели и цены появятся только после повторного запуска.

**`npx chadai-setup`** — установщик плагинов:

- ставит плагины (`opencode-chadai`, `dsh-chadai`) в harness;
- каталог моделей загружает сам плагин из `/v1/models` при запуске harness;
- пополняет недостающую информацию о моделях из [models.dev](https://models.dev);
- лимиты, цены, vision и reasoning обновляются без повторного запуска установщика;
- делит каталог на `chad AI` (активные) и `chad AI (Legacy)`.

Итого: `chadai-connect` — если нужен статический снимок каталога на выбранные
модели. `chadai-setup` — если нужен плагин с живым каталогом и отдельной
legacy-группой.

## API ключ

API ключ chad AI можно получить здесь: <https://chadgpt.ru/profile/public-api>.
Нажмите «Создать ключ», введите любое имя (например, Harness) и сразу
скопируйте ключ. Посмотреть его снова не получится.

Порядок поиска:

1. `-t` / `--token` (явно переданный).
2. Ключи, сохранённые в конфигах OpenCode и DSH (в TUI-режиме).
3. `CHADAI_API_KEY`.
4. Запрос в TUI; пустой `Enter` открывает страницу ключей.

Найденный или введённый ключ проверяется запросами к `https://chadgpt.ru` и
`{baseURL}/models`.

Пустой `-t` / `--token` (без значения) заставляет запросить ключ заново и не
использовать сохранённые ключи и переменные окружения.

## Опции запуска

| Опция | Описание |
| --- | --- |
| `-t`, `--token <token>` | API ключ chad AI. Если не задан, сначала пробуются API ключи из конфигов, затем будет запрошен новый. Пустое значение (`--token=`) отключает использование сохранённых API ключей |
| `--programs <list>` | Harness через запятую: `opencode,dsh` (по умолчанию — выбор в TUI) |
| `--no-tui` | Без интерактивного режима. Нужны `--programs` и `-t` |
| `--legacy` / `--no-legacy` | Подключить устаревшие модели (chad AI Legacy) / только актуальные |
| `--base-url <url>` | Base URL API (по умолчанию `https://chadgpt.ru/api/v1`) |
| `--dry-run` | Показать план изменений, ничего не записывать |
| `--uninstall` | Удалить плагины и их конфигурацию |
| `--no-backup` | Не создавать резервные копии |
| `-h`, `--help` | Показать справку |
| `-v`, `--version` | Показать версию |

С `--no-tui` недостающие параметры выводятся в подсказке:

```text
Для --no-tui не хватает: -t=<your-api-key>
Пример: npx chadai-setup --no-tui --programs=dsh,opencode -t=<your-api-key>
```

## Проверка обновлений

При интерактивном запуске Setup спрашивает npm о последней версии
`chadai-setup`. Если она новее текущей, появляется вопрос:

```text
Доступна chadai-setup 0.1.7 (у вас 0.1.6). Обновить и перезапустить?
```

По умолчанию выбран ответ «да»: Setup перезапускает новую версию тем же
пакетным менеджером, которым был запущен сам (`npx`, `pnpm dlx`/`pnpx`,
`yarn dlx`, `bunx`), и передаёт ей те же аргументы. Если менеджер не найден,
используется `npx`. При отказе работа продолжается на текущей версии.

Неинтерактивный режим (`--no-tui`, `--programs` вместе с `-t`, `--uninstall`
с `--programs`) ничего не спрашивает, но проверяет npm и при устаревшей версии
печатает в stderr:

```text
WARN: используется chadai-setup 0.1.6, доступна 0.1.7 — обновите: npx chadai-setup@latest
```

Справка `-h` и подсказки об ошибках тоже подставляют тот же менеджер: при
запуске через `bunx` примеры будут начинаться с `bunx chadai-setup`.

### Переменные окружения:

| Переменная | Описание |
| --- | --- |
| `CHADAI_API_KEY` | API ключ, если не передан `-t/--token` |
| `CHADAI_BASE_URL` | Base URL API, если не передан `--base-url` |
| `DSH_HOME` | альтернативный home DeepSeek Harness |
| `OPENCODE_CONFIG` | точный путь к `opencode.json`/`opencode.jsonc` |
| `OPENCODE_CONFIG_DIR` | каталог конфигурации OpenCode |
| `XDG_CONFIG_HOME` | базовый XDG-каталог конфигурации |
| `NO_COLOR` | отключить цвета |

Приоритет пути конфига OpenCode: `OPENCODE_CONFIG` → `OPENCODE_CONFIG_DIR` →
`XDG_CONFIG_HOME/opencode` → `~/.config/opencode`.

## Что происходит

1. API ключ ищется в порядке: `-t/--token` → сохранённые конфиги OpenCode/DSH
   → `CHADAI_API_KEY` → TUI.
2. Если ключа нет — открывается TUI:
   - ввод скрыт, виден только префикс `chad-`;
   - пустой `Enter` открывает <https://chadgpt.ru/profile/public-api> в
     браузере, после чего поле ввода возвращается;
   - `Ctrl+C` отменяет настройку;
   - `401/403` — ключ отклонён, поле запрашивается заново;
   - сетевой сбой — предупреждение с возможностью продолжить.
3. Утилита ищет установленные программы:
   - **OpenCode** — `~/.config/opencode` или бинарник `opencode`;
   - **DSH** — профили `~/.dsh/profiles` или бинарник `dsh`.
4. В мультиселекте найденные программы отмечены по умолчанию.
5. Спрашивается, подключать ли legacy-модели.
6. Если найден статический каталог от `chadai-connect`
   (`provider.chadai.models` или `llm-pi-ai.providers.chadai`), утилита
   предупреждает и предлагает удалить его перед установкой плагина.
7. Для выбранных программ обновляются их конфиги, затем выводится сводка.

## Что записывается

### OpenCode

Файл выбирается так:

1. существующий `~/.config/opencode/opencode.jsonc`;
2. иначе существующий `~/.config/opencode/opencode.json`;
3. иначе создаётся `opencode.jsonc`.

Утилита определяет major-версию `opencode`:

- **OpenCode 1.x** — `["opencode-chadai", { showLegacy }]` добавляется в массив
  `"plugin"`, API ключ пишется в `provider.chadai.options.apiKey`;
- **OpenCode 2.x** — плагин добавляется в `"plugins"` объектом
  `{ package: "opencode-chadai", options: { apiKey, showLegacy } }`;
  существующие провайдеры (например, `chadai3`) не изменяются.

Обновление выполняется через `jsonc-parser`, поэтому комментарии и остальные
настройки сохраняются.

Вручную (OpenCode 2.x):

```jsonc
{
  "plugins": [
    {
      "package": "opencode-chadai",
      "options": { "apiKey": "chad-…", "showLegacy": true }
    }
  ]
}
```

Вручную (OpenCode 1.x):

```jsonc
{
  "plugin": [["opencode-chadai", { "showLegacy": true }]],
  "provider": { "chadai": { "options": { "apiKey": "chad-…" } } }
}
```

Подробности плагина:
<https://github.com/Kopchan/chadAI-plugins/tree/main/packages/opencode#readme>

OpenCode кэширует npm-плагины по спецификации (`opencode-chadai@latest`) и не
переустанавливает их сам при выходе новой версии. Setup после записи конфига
выполняет `opencode plugin update opencode-chadai`. Вручную:

```bash
opencode plugin check
opencode plugin update opencode-chadai
```

### DeepSeek Harness

Профиль ищется в `$DSH_HOME/profiles` (по умолчанию `~/.dsh/profiles`).
Предпочтение: `web`, затем `tui`, затем `desktop`, затем первый найденный.

- Если найден `dsh`, выполняется
  `dsh plugin --profile <profile> add dsh-chadai`.
- Если профилей ещё нет, утилита пробует команду без `--profile`, затем
  инициализирует `web`/`tui`.
- API ключ сохраняется в общий `$DSH_HOME/.credentials.yaml`, а в
  `profiles/<name>/cordis.patch.yml` пишется только ссылка:

```yaml
# cordis.patch.yml
- id: chadai
  config:
    apiKeyEnv: CHADAI_API_KEY
    baseURL: https://proxy.example/v1 # только для нестандартного URL
    showLegacy: true
```

```yaml
# $DSH_HOME/.credentials.yaml
version: 1
refs:
  CHADAI_API_KEY: chad-…
```

Остальные `refs`, `records` и комментарии сохраняются.

Подробности плагина:
<https://github.com/Kopchan/chadAI-plugins/tree/main/packages/dsh#readme>

## Удаление

```bash
npx chadai-setup --uninstall --programs=opencode,dsh
npx chadai-setup --uninstall --dry-run --programs=opencode,dsh
```

Удаляет плагин и провайдер `chadai` в OpenCode, блок `chadai` и
`providers.chadai` в DSH. API ключ в `$DSH_HOME/.credentials.yaml` остаётся.
Перед изменением файлов создаются копии `<файл>.before-chadai.bak` (установка)
и `<файл>.before-chadai-uninstall.bak` (удаление), если не передан
`--no-backup`. Все созданные бэкапы перечисляются в итоговом отчёте строками
`↳ бэкап: <путь>`. Для `--no-tui` нужен `--programs`.

Если в конфиге найден статический провайдер `chadai`, Setup сообщает об этом
явно: `Найден провайдер chadai в статическом конфиге`. Удаляется только запись
`providers.chadai` (или `provider.chadai` в OpenCode), остальные настройки
файла сохраняются.

## Расширение

Реестр находится в `src/registry.ts`:

```ts
export interface HarnessInstaller {
  id: string
  name: string
  description: string
  detect(): Promise<{ detected: boolean; detail: string }>
  install(context: { token: string; baseUrl: string; showLegacy: boolean }): Promise<InstallResult>
}
```

Новый клиент (Cline, Roo Code, Continue, LibreChat) добавляется одним объектом
в `src/registry.ts`.

## Безопасность

- В TUI API ключ вводится скрыто: на экране остаётся только префикс `chad-`.
- В OpenCode ключ записывается в конфигурацию клиента открытым текстом.
- В DSH ключ лежит в `$DSH_HOME/.credentials.yaml`, а не в профильном патче.
- Ключ не отправляется никуда, кроме `https://chadgpt.ru` для проверки.
  Не коммитьте итоговые конфиги в публичные репозитории.

## Известные ограничения

- Метаданные моделей (лимиты, vision, reasoning и цены) берутся из
  [models.dev](https://models.dev); при недоступности используется кэш или
  встроенный снимок. API chad AI сейчас отдаёт только `id`, `owned_by`,
  `is_old_model` и цены, поэтому OpenRouter-поля поддерживаются, но
  заполняются только если появятся в ответе API.
- В `--no-tui` ключ берётся только из `-t/--token` или `CHADAI_API_KEY`;
  сохранённые конфиги читаются в TUI-режиме.
- Провайдер `chadai`, созданный другой утилитой, может быть обновлён:
  `apiKey`/`baseURL` перезаписываются, остальные поля объединяются.
- Статический каталог `chadai-connect` не удаляется автоматически в
  `--no-tui`: выводится предупреждение.