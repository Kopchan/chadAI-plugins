# OpenCode chadAI

Плагин OpenCode для OpenAI-совместимого API [chad AI](https://chadgpt.ru).

Регистрирует два провайдера:

| ID | Имя | Модели |
| --- | --- | --- |
| `chadai` | chad AI | `is_old_model !== true` |
| `chadai-legacy` | chad AI (Legacy) | `is_old_model === true` |

Оба провайдера используют пакет `@ai-sdk/openai-compatible` и один и тот же
`baseURL`.

## Подключение

Отдельно устанавливать пакет не нужно: OpenCode сам скачивает плагин из npm по
имени из конфига.

`opencode.jsonc` (V1):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["opencode-chadai"],
  "model": "chadai/gpt-6.3-astra"
}
```

V2:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-chadai",
      "options": { "showLegacy": true }
    }
  ],
  "model": "chadai/gpt-6.3-astra"
}
```

С опциями:

```jsonc
{
  "plugin": [
    ["opencode-chadai", {
      "showLegacy": true,
      "includeNonChat": false,
      "apiKey": "{env:CHADAI_API_KEY}"
    }]
  ]
}
```

Ручной `pnpm add opencode-chadai` нужен только для нестандартных сценариев:

- вы импортируете пакет из своего кода (`import … from "opencode-chadai"`);
- локальная разработка через `pnpm add ./packages/opencode` или `pnpm link`;
- нужно зафиксировать конкретную версию в lockfile проекта.

Для обычного подключения достаточно записи в `opencode.jsonc`.

OpenCode кэширует npm-плагины по спецификации (`opencode-chadai@latest`) и не
обновляет их автоматически. После выхода новой версии выполните:

```bash
opencode plugin check
opencode plugin update opencode-chadai
```

Ключ также читается из `CHADAI_API_KEY`, поэтому обычно его не нужно
указывать в конфиге.

## Опции

| Опция | По умолчанию | Описание |
| --- | --- | --- |
| `apiKey` | `CHADAI_API_KEY` | Bearer API ключ |
| `baseURL` | `https://chadgpt.ru/api/v1` | база API |
| `showLegacy` | `true` | регистрировать `chadai-legacy` |
| `includeNonChat` | `false` | добавлять embedding/transcription |
| `providerID` | `chadai` | id активного провайдера |
| `providerName` | `chad AI` | имя активного провайдера |
| `legacyProviderID` | `chadai-legacy` | id legacy-провайдера |
| `legacyProviderName` | `chad AI (Legacy)` | имя legacy-провайдера |
| `cacheDir` | платформенный кэш | каталог кэша |
| `modelsTtlMs` | 300000 | TTL `/models` |
| `modelsDevTtlMs` | 86400000 | TTL models.dev |
| `modelsDevURL` | `https://models.dev/api.json` | каталог метаданных |
| `timeoutMs` | 30000 | таймаут |
| `offline` | false | без сети |
| `persist` | true | диск-кэш |
| `costMultiplier` | 1 | множитель цен |
| `headers` | — | дополнительные заголовки |

## Что попадает в конфиг

Для каждой модели:

- `limit.context` / `limit.output`;
- `cost.input` / `cost.output` / `cost.cache_read` / `cost.cache_write`;
- `reasoning`, `tool_call`, `attachment`, `temperature`;
- `modalities.input` / `modalities.output`.

Пользовательские значения в `provider` не затираются: сгенерированные
модели и опции объединяются с существующими, явные override побеждают.

## Программное использование

```ts
import {
  createOpenCodeProviderConfig,
  applyOpenCodeConfig,
} from "opencode-chadai"
import { createChadAIClient } from "chadai-plugin-core"

const catalog = await createChadAIClient({
  apiKey: process.env.CHADAI_API_KEY,
}).load()

const provider = createOpenCodeProviderConfig(catalog, {
  showLegacy: true,
})

const config = applyOpenCodeConfig({}, provider)
```

## Поведение при сбоях

Если `/v1/models` или models.dev недоступны, плагин применяет встроенный
каталог. Ошибка конфигурации провайдера не мешает OpenCode запуститься.

## Версия OpenCode: V1 и V2

Пакет универсальный. Один default export содержит:

- `server()` — V1-фабрику с хуком `config(config)`;
- `setup(ctx)` — V2-хук, который добавляет провайдеров через
  `ctx.provider.transform`.

V1 читает `plugin` + `provider`, V2 читает `plugins` и использует
`@opencode/ai/providers/openai-compatible`. Поэтому один и тот же пакет
работает в OpenCode 1.18.29+ и в OpenCode 2.x.

```ts
import plugin from "opencode-chadai"

// V2: plugin.id, plugin.setup
// V1: plugin.server(input, options)
```

