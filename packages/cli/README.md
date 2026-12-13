# chadAI Setup

Интерактивная CLI/TUI-утилита для подключения chad AI к OpenCode и DeepSeek
Harness (DSH).

```bash
npx chadai-setup
npx chadai-setup chad-xxxxxxxxxxxxxxxx
npx chadai-setup chad-xxxxxxxxxxxxxxxx --base-url https://proxy.example/v1
```

## Что происходит

1. Токен берётся из аргумента или `CHADAI_API_KEY`.
2. Если токена нет — открывается TUI:
   - пустой `Enter` открывает <https://chadgpt.ru> в браузере и снова
     показывает поле ввода;
   - `Ctrl+C` отменяет настройку;
   - токен проверяется запросом `GET https://chadgpt.ru` с
     `Authorization: Bearer <token>`, затем контрольным
     `GET {baseURL}/models` (публичная страница отвечает `200` даже на
     неверный ключ, поэтому нужна проверка API);
   - `401/403` — токен отклонён, поле запрашивается заново;
   - сетевой сбой — предупреждение с возможностью продолжить.
3. Утилита ищет установленные программы:
   - **OpenCode** — `~/.config/opencode` или бинарник `opencode`;
   - **DSH** — профили `~/.dsh/profiles` или бинарник `dsh`.
4. В мультиселекте найденные программы отмечены по умолчанию.
5. Для выбранных программ обновляются их собственные конфиги.
6. В конце выводится сводка и доступные группы моделей:
   - `chad AI` — активные модели;
   - `chad AI (Legacy)` — устаревшие модели.

## Опции

| Опция | Описание |
| --- | --- |
| `[token]` | API-токен chad AI |
| `--base-url <url>` | Base URL API, по умолчанию `https://chadgpt.ru/api/v1` |
| `-h`, `--help` | Справка |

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

- **OpenCode 1.x** — `"opencode-chadai"` добавляется в массив `"plugin"`,
  токен пишется в `provider.chadai.options.apiKey`;
- **OpenCode 2.x** — плагин добавляется в `"plugins"` объектом
  `{ package: "opencode-chadai", options: { apiKey, … } }`; существующие
  провайдеры (например, `chadai3`) не изменяются.

Обновление выполняется через `jsonc-parser`, поэтому комментарии и остальные
настройки сохраняются. Для V1 `baseURL` пишется только если он нестандартный.

## DeepSeek Harness

Профиль ищется в `$DSH_HOME/profiles` (по умолчанию `~/.dsh/profiles`).
Предпочтение: `web`, затем `tui`, затем `desktop`, затем первый найденный.

- Если найден `dsh`, выполняется
  `dsh plugin --profile <profile> add dsh-chadai`.
- Если профилей ещё нет, утилита пробует документированную команду без
  `--profile`, затем инициализирует `web`/`tui`.
- В `profiles/<name>/cordis.patch.yml` добавляется/обновляется патч:

```yaml
- id: chadai
  config:
    apiKey: chad-…
    baseURL: https://proxy.example/v1 # только для нестандартного URL
    showLegacy: true
```

YAML редактируется через `yaml` Document API, поэтому комментарии и другие
патчи сохраняются. Если CLI `dsh` не найден, конфиг всё равно записывается,
а в сводке появляется команда для ручной установки плагина.

## Расширение

Реестр находится в `src/registry.ts`:

```ts
export interface HarnessInstaller {
  id: string
  name: string
  description: string
  detect(): Promise<{ detected: boolean; detail: string }>
  install(context: { token: string; baseUrl: string }): Promise<InstallResult>
}
```

Новый клиент (Cline, Roo Code, Continue, LibreChat) добавляется одним
объектом в `src/registry.ts`.

## Безопасность

Токен по требованию сценария записывается в конфигурацию клиента открытым
текстом (как и обычный API-ключ). Он не отправляется никуда, кроме
`https://chadgpt.ru` для проверки. Не коммитьте итоговые конфиги в публичные
репозитории.

## Разработка

```bash
pnpm --filter chadai-setup build
pnpm --filter chadai-setup typecheck
pnpm test
node packages/cli/dist/index.js --help
```

`tsup` собирает `dist/index.js` с shebang, а `scripts/set-executable.mjs`
выставляет executable-бит. Пакет объявляет:

```json
"bin": {
  "chadai-setup": "./dist/index.js"
}
```

## Лицензия

MIT.