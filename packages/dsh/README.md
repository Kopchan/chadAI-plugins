# DSH chadAI

Плагин DeepSeek Harness (Cordis) для OpenAI-совместимого API chad AI.

Экспортирует:

- `name = "chadai"`, `inject = ["llm"]`;
- `Config` — schemastery-схема;
- `apply(ctx, config)` — регистрация маршрутов на `ctx.llm`;
- `dsh.bundle.patch` в `package.json` и `cordis.patch.yml`.

## Маршруты

| ID | Имя | Модели |
| --- | --- | --- |
| `chadai` | chad AI | `is_old_model !== true` |
| `chadai-legacy` | chad AI (Legacy) | `is_old_model === true`, только при `showLegacy: true` |

Модели передаются в pi-ai как `openai-completions`:

- `contextWindow` и `maxTokens` из нормализованных лимитов;
- `cost.input` / `cost.output` / `cost.cacheRead` / `cost.cacheWrite`;
- `reasoning`, `input` (`text`, `image`);
- `maxTokens` ограничен `contextWindow`.

## Установка

```bash
dsh plugin --profile web add file:C:\path\to\chadai-plugins\packages\dsh
```

или из npm:

```bash
dsh plugin --profile web add dsh-chadai
```

Локальная сборка без публикации:

```bash
# из корня репозитория
npm pack ./packages/dsh --pack-destination ./artifacts
dsh plugin --profile desktop add file:<abs-path>/artifacts/dsh-chadai-0.1.0.tgz
```

Плагин собирается с встроенным `chadai-plugin-core`, поэтому профилю не нужен
доступ к ещё не опубликованному core. После установки перезапустите DSH
Desktop: профиль `desktop` принадлежит Electron-приложению, CLI не умеет его
загружать.

Проверка:

```bash
dsh --profile web --dump-config
```

В конфигурации появится группа `chadai`; при `showLegacy: true` — ещё и
`chadai-legacy`.

## Конфигурация

```yaml
- id: chadai
  name: dsh-chadai
  config:
    apiKey: ${CHADAI_API_KEY}
    baseURL: https://chadgpt.ru/api/v1
    showLegacy: true
    modelsTtlMs: 300000
    modelsDevTtlMs: 86400000
```

| Поле | По умолчанию | Описание |
| --- | --- | --- |
| `apiKey` | `CHADAI_API_KEY` | Bearer-токен |
| `baseURL` | `https://chadgpt.ru/api/v1` | база API |
| `showLegacy` | `false` | включить `chad AI (Legacy)` |
| `includeNonChat` | `false` | embedding/transcription |
| `cacheDir` | платформенный кэш | каталог кэша |
| `modelsTtlMs` | 300000 | TTL `/models` |
| `modelsDevTtlMs` | 86400000 | TTL models.dev |
| `modelsDevURL` | `https://models.dev/api.json` | каталог метаданных |
| `timeoutMs` | 30000 | таймаут |
| `offline` | false | без сети |
| `persist` | true | диск-кэш |
| `costMultiplier` | 1 | множитель цен |
| `activeProviderID` | `chadai` | id активного маршрута |
| `activeProviderName` | `chad AI` | имя активного маршрута |
| `legacyProviderID` | `chadai-legacy` | id legacy-маршрута |
| `legacyProviderName` | `chad AI (Legacy)` | имя legacy-маршрута |

## Как работает

`apply()` синхронный в Cordis. Поэтому он:

1. берёт встроенный каталог и сразу регистрирует модели;
2. запускает фоновую загрузку `/v1/models` + models.dev;
3. подменяет live-списки моделей, не пересоздавая адаптер.

Сетевые ошибки не пробрасываются: при недоступности источников остаётся
кэш или встроенный снимок.

## Программное использование

```ts
import { apply } from "dsh-chadai"

apply(ctx, {
  apiKey: process.env.CHADAI_API_KEY,
  showLegacy: true,
})
```

## Зависимости

Плагин ожидает от harness:

- `@deepseek-ai/cordis`;
- `@deepseek-ai/dsh-llm`;
- `@deepseek-ai/dsh-llm-pi-ai`;
- `@deepseek-ai/schemastery`;
- `@earendil-works/pi-ai`.

Они объявлены как optional peer dependencies, потому что поставляет их сам
DSH.

## Лицензия

MIT.