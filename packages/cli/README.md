# chadAI Setup

Кроссплатформенная CLI/TUI-утилита, которая **устанавливает и настраивает плагины**
[chad AI](https://chadgpt.ru) для OpenCode и DeepSeek Harness (DSH).

```bash
npx chadai-setup
npx chadai-setup -t=chad-xxxxxxxxxxxxxxxx
npx chadai-setup --programs=opencode,dsh -t=chad-xxxxxxxxxxxxxxxx
npx chadai-setup --no-tui --programs=dsh,opencode --no-legacy -t=<your-api-key>
```

![chadAI Setup: скрытый ввод токена, выбор программ, legacy-модели и итог](assets/chadai-setup.png)

## Чем отличается от `npx chadai-connect`

Обе утилиты подключают chad AI, но делают это по-разному.

**`npx chadai-connect`** — разовый генератор статического конфига:

- забирает `/v1/models` один раз и показывает модели колонками по `owned_by`;
- записывает выбранные модели прямо в конфиг: в OpenCode V2 — в
  `providers.chadai.models`, в V1 — в массив `provider.chadai.models`, в DSH —
  в маршрут `llm-pi-ai`;
- контекст, vision и reasoning берёт из эвристик по семейству модели (таблица в
  его README), а не из models.dev;
- синхронизирует список с API: модели, исчезнувшие из ответа, удаляются из
  конфига;
- перезаписывает JSONC как обычный JSON — комментарии теряются;
- не делит модели на активные и legacy и не создаёт effort-варианты для
  OpenCode V2;
- после запуска ничего не обновляет: новые модели и цены появятся только после
  повторного запуска.

**`chadai-setup`** — установщик плагинов:

- ставит `opencode-chadai` или `dsh-chadai` и прописывает провайдер в конфиг
  harness;
- каталог моделей загружает сам плагин из `/v1/models` при работе и обогащает
  его из models.dev: лимиты, цены, vision и reasoning обновляются без повторного
  запуска установщика;
- делит каталог на `chad AI` (активные) и `chad AI (Legacy)`;
- строит effort-варианты (`low`, `medium`, `high`, `max`, …) из
  `reasoning_options` models.dev для OpenCode V2;
- поддерживает OpenCode V1 и V2 одним пакетом и не трогает существующих
  провайдеров (например, `chadai3`);
- редактирует `opencode.jsonc` через `jsonc-parser`, сохраняя комментарии;
- настраивает DSH-плагин и профиль.

Итого: `chadai-connect` — если нужен статический снимок каталога на выбранные
модели. `chadai-setup` — если нужен плагин с живым каталогом, отдельной
legacy-группой и effort-режимами.

## Что происходит

1. Токен берётся из `-t/--token`, позиционного аргумента или
   `CHADAI_API_KEY`.
2. Если токена нет — открывается TUI:
   - ввод токена скрыт, виден только префикс `chad-`;
   - пустой `Enter` открывает <https://chadgpt.ru/profile/public-api> в
     браузере, после чего поле ввода возвращается;
   - `Ctrl+C` отменяет настройку;
   - токен проверяется запросом `GET https://chadgpt.ru/profile/public-api` с
     `Authorization: Bearer <token>`, затем контрольным
     `GET {baseURL}/models` (публичная страница отвечает `200` даже на
     неверный ключ, поэтому нужна проверка API);
   - `401/403` — токен отклонён, поле запрашивается заново;
   - сетевой сбой — предупреждение с возможностью продолжить.
3. Утилита ищет установленные программы:
   - **OpenCode** — `~/.config/opencode` или бинарник `opencode`;
   - **DSH** — профили `~/.dsh/profiles` или бинарник `dsh`.
4. В мультиселекте найденные программы отмечены по умолчанию. С
   `--programs=…` вопрос пропускается.
5. Спрашивается, подключать ли legacy-модели:
   - `chad AI` — например, OpenAI `gpt-6.3-astra`, Anthropic
     `claude-5.5-opus`, Google `gemini-4-argon`;
   - `chad AI (Legacy)` — например, OpenAI `gpt-4.1`, Anthropic
     `claude-4.1-opus`, Google `gemini-2.5-pro`.
6. Для выбранных программ обновляются их собственные конфиги.
7. В конце выводится сводка и подключённые группы моделей.

## Опции

| Опция | Описание |
| --- | --- |
| `-t`, `--token <token>` | API-токен chad AI |
| `[token]` | то же, позиционным аргументом (совместимость) |
| `--programs <list>` | `opencode,dsh` — без интерактивного выбора |
| `--no-tui` | без вопросов; нужны `--programs` и `-t` |
| `--legacy` / `--no-legacy` | подключить или исключить legacy-модели |
| `--base-url <url>` | Base URL API, по умолчанию `https://chadgpt.ru/api/v1` |
| `-h`, `--help` | Справка |

Если переданы и `--programs`, и токен, утилита работает без вопросов даже без
`--no-tui`. С `--no-tui` недостающие параметры выводятся в подсказке:

```text
Для --no-tui не хватает: -t=<your-api-key>
Пример: npx chadai-setup --no-tui --programs=dsh,opencode -t=<your-api-key>
```

Переменные окружения:

| Переменная | Значение |
| --- | --- |
| `CHADAI_API_KEY` | токен, если не передан аргументом |
| `CHADAI_BASE_URL` | base URL, если не передан флагом |
| `DSH_HOME` | альтернативный home DSH |
| `XDG_CONFIG_HOME` | альтернативный конфиг-рут OpenCode |

## OpenCode

Файл выбирается так:

1. существующий `~/.config/opencode/opencode.jsonc`;
2. иначе существующий `~/.config/opencode/opencode.json`;
3. иначе создаётся `opencode.jsonc`.

Утилита определяет major-версию `opencode`:

- **OpenCode 1.x** — `["opencode-chadai", { showLegacy }]` добавляется в массив
  `"plugin"`, токен пишется в `provider.chadai.options.apiKey`;
- **OpenCode 2.x** — плагин добавляется в `"plugins"` объектом
  `{ package: "opencode-chadai", options: { apiKey, showLegacy } }`;
  существующие провайдеры (например, `chadai3`) не изменяются.

Обновление выполняется через `jsonc-parser`, поэтому комментарии и остальные
настройки сохраняются. Для V1 `baseURL` пишется только если он нестандартный.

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
<https://github.com/Kopchan/chadai-plugins/tree/main/packages/opencode#readme>

## DeepSeek Harness

Профиль ищется в `$DSH_HOME/profiles` (по умолчанию `~/.dsh/profiles`).
Предпочтение: `web`, затем `tui`, затем `desktop`, затем первый найденный.

- Если найден `dsh`, выполняется
  `dsh plugin --profile <profile> add dsh-chadai`.
- Если профилей ещё нет, утилита пробует документированную команду без
  `--profile`, затем инициализирует `web`/`tui`.
- Токен сохраняется в общий `$DSH_HOME/.credentials.yaml`, а в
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

Остальные `refs`, `records` и комментарии сохраняются. YAML редактируется через
Document API `yaml`. Если CLI `dsh` не найден, конфиги всё равно записываются,
а в сводке появляется команда для ручной установки плагина.

Вручную:

```bash
dsh plugin --profile web add dsh-chadai
```

Подробности плагина:
<https://github.com/Kopchan/chadai-plugins/tree/main/packages/dsh#readme>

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

Новый клиент (Cline, Roo Code, Continue, LibreChat) добавляется одним
объектом в `src/registry.ts`.

## Безопасность

- В TUI токен вводится скрыто: на экране остаётся только префикс `chad-`.
- В OpenCode токен записывается в конфигурацию клиента открытым текстом (как
  обычный API-ключ).
- В DSH токен лежит в `$DSH_HOME/.credentials.yaml`, а не в профильном патче.
- Токен не отправляется никуда, кроме `https://chadgpt.ru` для проверки.
  Не коммитьте итоговые конфиги в публичные репозитории.