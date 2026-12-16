# chadAI Plugins

Монорепозиторий интеграций OpenAI-совместимого API [chad AI](https://chadgpt.ru) в ИИ-клиенты
(harnesses). Один общий слой нормализации, два готовых адаптера:

| Пакет | Назначение |
| --- | --- |
| `packages/core` — `chadai-plugin-core` | Загрузка `/v1/models`, кэш, models.dev, `NormalizedModel`, `active`/`legacy` |
| `packages/opencode` — `opencode-chadai` | Плагин OpenCode с хуком `config(config)` |
| `packages/dsh` — `dsh-chadai` | Плагин DeepSeek Harness (Cordis) с `apply(ctx, config)` |
| `packages/cli` — `chadai-setup` | Интерактивная настройка OpenCode и DSH через `npx` |

## Что умеет core

- `GET {baseURL}/models` с `Authorization: Bearer {apiKey}`;
- TTL-кэш в памяти и на диске (по умолчанию `/models` — 5 минут,
  models.dev — 24 часа);
- понимает расширенный ответ `/v1/models`:
  - стандартные `id`, `object`, `created`, `owned_by`;
  - `is_old_model`;
  - OpenRouter-совместимые `name`, `context_length`, `pricing`,
    `architecture`, `top_provider`, `supported_parameters`;
  - legacy-поля `input_cost_per_million_tokens`,
    `output_cost_per_million_tokens`, `cached_cost_per_million_tokens`,
    `cost_per_minute_rub`;
- скачивает и кэширует каталог `https://models.dev/api.json`;
- при недоступности models.dev использует: свежий кэш → устаревший кэш →
  `@opencode-ai/models/snapshot` (если установлен) → встроенный снимок;
- нормализует модели с приоритетом данных chad AI:
  - цены из `pricing` (OpenRouter, за токен) → legacy-цены (за 1M) →
    models.dev;
  - лимиты `context`/`output` и возможности `reasoning`, `tool_call`,
    `modalities` добирает из models.dev;
  - матчинг id устойчив к префиксам и вариантам написания:
    `openai/gpt-6.3-astra`, `claude-4.5-opus` → `claude-opus-4-5`,
    `grok-4.7-thinking-with-web-search` → `grok-4.7`;
- возвращает `NormalizedCatalog`:
  - `active` — `is_old_model !== true` (провайдер `chad AI`);
  - `legacy` — `is_old_model === true` (провайдер `chad AI (Legacy)`);
  - `all` и `meta` (источники, время, предупреждения).

### Быстрый старт core

```ts
import { createChadAIClient } from "chadai-plugin-core"

const client = createChadAIClient({
  apiKey: process.env.CHADAI_API_KEY,
  // baseURL по умолчанию: https://chadgpt.ru/api/v1
})

const catalog = await client.load()
console.log(catalog.active.length, catalog.legacy.length)
console.log(catalog.active[0]?.limit, catalog.active[0]?.cost)
```

### Добавление нового harness

Адаптеру нужен только один маппер из `NormalizedModel`:

```ts
import { createHarnessAdapter } from "chadai-plugin-core"

export const clineAdapter = createHarnessAdapter("cline", (catalog) => ({
  models: catalog.active.map((model) => ({
    id: model.id,
    name: model.name,
    contextWindow: model.limit.context,
    maxTokens: model.limit.output,
    supportsImages: model.modalities.input.includes("image"),
    supportsTools: model.capabilities.toolCall,
    inputPrice: model.cost.input,
    outputPrice: model.cost.output,
  })),
}))
```

`buildProviderSpecs()` и `toProviderModelSpec()` дают промежуточный
`ProviderSpec`, если целевому клиенту нужны провайдер и модели отдельно.

## Быстрый старт

```bash
npx chadai-setup
```

`chadAI Setup` проведёт по шагам: проверит API ключ, найдёт OpenCode/DSH,
спросит программы и нужны ли legacy-модели, затем обновит конфиги. API ключ можно
передать сразу, а с `--programs` — пропустить вопросы:

```bash
npx chadai-setup -t=chad-xxxxxxxxxxxxxxxx
npx chadai-setup --programs=opencode,dsh -t=chad-xxxxxxxxxxxxxxxx
npx chadai-setup --no-tui --programs=dsh,opencode --no-legacy -t=<your-api-key>
```

`--no-tui` требует `--programs` и API ключ: без них утилита подскажет, чего не
хватает. В интерактивном режиме ввод API ключа скрыт, а пустой `Enter` открывает
<https://chadgpt.ru/profile/public-api>.

В интерактивном режиме Setup также проверяет npm: если опубликована более новая
версия `chadai-setup`, он предлагает перезапуститься на ней (по умолчанию — да).
Перезапуск идёт тем же менеджером, которым запущен Setup: `npx`, `pnpm dlx`,
`yarn dlx` или `bunx`. Неинтерактивный режим ничего не спрашивает, но печатает
`WARN`, если используется устаревшая версия.

![chadAI Setup](packages/cli/assets/chadai-setup.png)

Подробности: [`packages/cli/README.md`](packages/cli/README.md).

## Установка из репозитория

```bash
pnpm install
pnpm build
pnpm test
```

Зависимости окружения:

```bash
# Linux/macOS
export CHADAI_API_KEY="chad-..."
export CHADAI_BASE_URL="https://chadgpt.ru/api/v1"

# PowerShell
$env:CHADAI_API_KEY = "chad-..."
```

В репозитории есть `.env.example`; локальный `.env` уже создан и исключён из
git. API-ключ никогда не пишется в кэш и не попадает в генерируемый
`NormalizedCatalog`.

## Ручная настройка OpenCode

Плагин универсальный: V1 получает хук `config(config)`, V2 — `setup(ctx)` с
`ctx.provider.transform`. В обоих случаях регистрируются:

- `chadai` → **chad AI**;
- `chadai-legacy` → **chad AI (Legacy)** при `showLegacy: true`.

V1 использует `@ai-sdk/openai-compatible`, V2 — 
`@opencode/ai/providers/openai-compatible`.

`opencode.jsonc` (V1):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": [["opencode-chadai", { "showLegacy": true }]],
  "provider": {
    "chadai": { "options": { "apiKey": "chad-…" } }
  },
  "model": "chadai/gpt-6.3-astra"
}
```

`opencode.jsonc` (V2):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-chadai",
      "options": { "apiKey": "chad-…", "showLegacy": true }
    }
  ],
  "model": "chadai/gpt-6.3-astra"
}
```

Опции плагина:

```jsonc
{
  "plugin": [
    ["opencode-chadai", {
      "showLegacy": true,
      "includeNonChat": false,
      "modelsTtlMs": 300000,
      "modelsDevTtlMs": 86400000,
      "costMultiplier": 1
    }]
  ]
}
```

Подробности: [opencode-chadai](https://github.com/Kopchan/chadAI-plugins/tree/main/packages/opencode#readme).

## Ручная настройка DeepSeek Harness (Cordis)

Плагин экспортирует `apply(ctx, config)`, schema `Config` и поле
`dsh.bundle` в `package.json`. Регистрирует маршруты `chadai` и, при
`showLegacy: true`, `chadai-legacy`. Лимиты, возможности и цены передаются в
pi-ai-модели.

```bash
dsh plugin --profile web add dsh-chadai
```

Профильный патч — только ссылка на ключ:

```yaml
# ~/.dsh/profiles/web/cordis.patch.yml
- id: chadai
  config:
    apiKeyEnv: CHADAI_API_KEY
    showLegacy: true
```

Сам ключ лежит в общем credentials-файле:

```yaml
# ~/.dsh/.credentials.yaml
version: 1
refs:
  CHADAI_API_KEY: chad-…
```

Плагин резолвит `${CHADAI_API_KEY}` через `ctx.credentials` при каждом запросе,
поэтому ключ можно менять без правки профиля и перезапуска.

Подробности: [dsh-chadai](https://github.com/Kopchan/chadAI-plugins/tree/main/packages/dsh#readme).

## Публикация через npm Trusted Publishers

В репозитории есть `.github/workflows/release.yml`. Он запускается по тегу
`v*` или вручную (`workflow_dispatch`), собирает и публикует все четыре
пакета без `NPM_TOKEN`:

```text
chadai-plugin-core
opencode-chadai
dsh-chadai
chadai-setup
```

Workflow использует OIDC:

```yaml
permissions:
  contents: read
  id-token: write
```

### Первичная привязка пакетов на npmjs.com

Trusted Publishers настраиваются для уже существующего пакета. Для самого
первого релиза опубликуйте пакеты один раз вручную (или через временный
npm-токен), затем привяжите workflow:

1. Откройте `https://www.npmjs.com/package/<package>`.
2. **Settings** → **Trusted Publisher** → **GitHub Actions**.
3. Укажите:
   - владельца/организацию GitHub;
   - имя репозитория;
   - имя workflow-файла: `release.yml`;
   - окружение (если используете GitHub Environment; иначе оставьте пустым).
4. Повторите для всех четырёх пакетов:
   - `chadai-plugin-core`;
   - `opencode-chadai`;
   - `dsh-chadai`;
   - `chadai-setup`.
5. Убедитесь, что в GitHub Actions нет секретов `NPM_TOKEN` /
   `NODE_AUTH_TOKEN`: при Trusted Publishing они не нужны и мешают
   provenance.
6. Поднимите версии изменённых пакетов, закоммитьте, создайте тег:

```bash
git tag v0.1.6
git push origin v0.1.6
```

Workflow проверит, что версии пакетов находятся в одной версионной линии с
тегом: для `1.x` — совпадает major, для `0.x` — `0.minor` (потому что
`^0.1.5` не допускает `0.2.0`). Версия пакета не может быть выше версии тега.
Затем workflow прогонит `pnpm typecheck`, `pnpm test`, `pnpm build`, проверит
shebang/executable-бит CLI и выполнит:

```bash
pnpm -r publish --access public --provenance --no-git-checks
```

Пакеты, версия которых уже есть в npm, пропускаются.

`pnpm -r` публикует в топологическом порядке: сначала `chadai-plugin-core`,
затем зависящие от него `opencode-chadai`, `dsh-chadai` и `chadai-setup`.

Для ручного запуска используйте **Actions → Release → Run workflow**. При
`workflow_dispatch` проверка тега пропускается, поэтому версии нужно поднять
заранее.

## Переменные окружения

| Переменная | Значение |
| --- | --- |
| `CHADAI_API_KEY` | Bearer API ключ |
| `CHADAI_BASE_URL` | База API, по умолчанию `https://chadgpt.ru/api/v1` |
| `CHADAI_CACHE_DIR` | Каталог кэша |
| `CHADAI_MODELS_TTL_MS` | TTL `/models` |
| `CHADAI_METADATA_TTL_MS` | TTL models.dev |

## Поведение при сбоях

- `/models` недоступен → свежий кэш → устаревший кэш → встроенный снимок
  каталога (97 моделей на момент генерации);
- models.dev недоступен → свежий кэш → устаревший кэш →
  `@opencode-ai/models` → встроенный снимок метаданных;
- ошибки кэша (read-only FS, битый JSON) игнорируются;
- ни `config`-хук OpenCode, ни `apply` DSH не выбрасывают исключение из-за
  сети.

## Структура

```text
packages/
  core/
    src/
      adapter.ts        # ProviderSpec + createHarnessAdapter
      cache.ts          # память + атомарный дисковый кэш
      client.ts         # ChadAICatalogClient
      http.ts           # fetchJson, HttpError
      models.ts         # GET /models + fallback
      models-dev.ts     # models.dev + индекс матчинга
      normalize.ts      # NormalizedModel, цены, лимиты, возможности
      fallback/         # встроенный каталог (генерируется)
  opencode/
    src/config.ts       # config hook -> provider/models
    src/index.ts        # Plugin
  dsh/
    src/config.ts       # schemastery Config
    src/mapper.ts       # NormalizedModel -> pi-ai Model
    src/index.ts        # apply(ctx, config)
  cli/
    src/index.ts        # TUI-сценарий и финальная сводка
    src/opencode.ts     # JSONC-обновление с сохранением комментариев
    src/dsh.ts          # установка плагина + YAML-патч профиля
    src/registry.ts     # расширяемый реестр HarnessInstaller
scripts/
  generate-fallback.mjs # обновляет встроенный каталог
.github/workflows/
  release.yml           # OIDC Trusted Publishers release
```

## Обновление встроенного каталога

```bash
node scripts/generate-fallback.mjs
```

Скрипт заново читает `/v1/models` и models.dev, кладёт сжатый снимок в
`packages/core/src/fallback/` и не сохраняет API ключ.