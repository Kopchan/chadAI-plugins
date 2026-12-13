# chadAI Plugin Core

Общий слой для адаптеров [chad AI](https://chadgpt.ru). Умеет читать расширенный
`GET /v1/models`, обогащать модели из models.dev и отдавать единый
`NormalizedModel`.

## Установка

```bash
pnpm add chadai-plugin-core
```

## Использование

```ts
import { createChadAIClient } from "chadai-plugin-core"

const client = createChadAIClient({
  apiKey: process.env.CHADAI_API_KEY,
  cacheDir: "~/.cache/chadai",
  modelsTtlMs: 5 * 60_000,
  modelsDevTtlMs: 24 * 60 * 60_000,
})

const catalog = await client.load()

catalog.active  // is_old_model !== true
catalog.legacy  // is_old_model === true
catalog.all
catalog.meta    // источники, время загрузки, warnings
```

`load()` не бросает исключение при сетевой ошибке: используется кэш или
встроенный снимок. Для принудительного обновления:

```ts
await client.load({ forceRefresh: true })
```

## Конфигурация

| Поле | По умолчанию | Описание |
| --- | --- | --- |
| `baseURL` | `https://chadgpt.ru/api/v1` | к `baseURL` добавляется `/models` |
| `modelsURL` | — | полный URL, приоритетнее `baseURL` |
| `apiKey` | `CHADAI_API_KEY` | Bearer API ключ |
| `headers` | — | дополнительные заголовки |
| `cacheDir` | `%LOCALAPPDATA%/chadai/cache` или `~/.cache/chadai` | диск-кэш |
| `modelsTtlMs` | 300000 | TTL `/models` |
| `modelsDevTtlMs` | 86400000 | TTL models.dev |
| `modelsDevURL` | `https://models.dev/api.json` | каталог метаданных |
| `timeoutMs` | 30000 | таймаут запроса |
| `offline` | false | только кэш и встроенные данные |
| `forceRefresh` | false | игнорировать свежий кэш |
| `persist` | true | писать ли диск-кэш |
| `useModelsDevPackage` | true | использовать `@opencode-ai/models/snapshot` |
| `costMultiplier` | 1 | множитель для всех цен |
| `fetch` | `globalThis.fetch` | подмена для тестов/прокси |

## Нормализация

Цены:

1. `pricing.prompt` / `pricing.completion` / `pricing.cache_read`
   (OpenRouter, за токен) умножаются на 1 000 000;
2. legacy `*_cost_per_million_tokens` (уже за 1M);
3. models.dev — только если chad AI не вернул ни одной цены;
4. иначе `0`.

Если chad AI вернул хотя бы одну цену, остальные поля остаются в той же
валюте и не смешиваются с USD-ценами models.dev. `costMultiplier` можно
использовать для пересчёта валюты.

Лимиты:

- `context`: `context_length` → `top_provider.context_length` →
  `models.dev.limit.context` → 128000;
- `output`: `top_provider.max_completion_tokens` →
  `models.dev.limit.output` → 8192;
- `output` всегда ограничивается `context`.

Возможности:

- `tool_call` и `reasoning` выводятся из `supported_parameters` и id, затем
  добираются из models.dev;
- `modalities` берутся из `architecture`, затем из models.dev;
- `attachment` = наличие нетекстовых входных модальностей или models.dev.

Матчинг models.dev устойчив к:

- префиксам провайдера (`openai/gpt-6.3-astra`);
- суффиксам (`-thinking`, `-latest`, `-with-web-search`);
- перестановке версии Claude (`claude-4.5-opus` → `claude-opus-4-5`).

## Адаптеры

```ts
import { defineHarnessAdapter } from "chadai-plugin-core"

const adapter = defineHarnessAdapter("my-client", (catalog, ctx) => ({
  baseUrl: ctx.config.baseURL ?? "https://chadgpt.ru/api/v1",
  models: catalog.active.map((model) => ({
    id: model.id,
    context: model.limit.context,
    output: model.limit.output,
    tools: model.capabilities.toolCall,
    reasoning: model.capabilities.reasoning,
    price: { input: model.cost.input, output: model.cost.output },
  })),
}))

const config = await adapter.load({ apiKey: process.env.CHADAI_API_KEY })
```

`buildProviderSpecs()` сразу делит каталог на `chadai`/`chadai-legacy` и
фильтрует не-чат модели (по умолчанию).

## Экспорты

- `createChadAIClient`, `loadChadAICatalog`
- `createFallbackCatalog` — синхронный каталог из встроенных данных
- `normalizeModel`, `normalizeModels`, `splitCatalog`, `isChatModel`
- `ModelsDevIndex`, `loadModelsDev`
- `buildProviderSpecs`, `toProviderModelSpec`, `defineHarnessAdapter`
- `DiskCache`, `MemoryCache`, `HttpError`, `fetchJson`
- все типы (`NormalizedModel`, `NormalizedCatalog`, `RawModel`,
  `ModelsDevCatalog`, `ChadAIConfig`, ...)

