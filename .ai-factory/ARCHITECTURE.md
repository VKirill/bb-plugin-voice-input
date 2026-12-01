---
title: Архитектура BB Voice Input
pattern: Layered Architecture (адаптирована к трём средам выполнения BB-плагина)
updated: 2026-12-01
sources:
  - .ai-factory/DESCRIPTION.md
  - server.ts
  - host.ts
  - app.tsx
  - src/
---

# Архитектура: многослойная, по средам выполнения

## Обзор

BB Voice Input — небольшой плагин одного автора с одной поставкой: BB собирает его в `dist/` и запускает. Сложность проекта не в предметной модели, а в том, что код выполняется в **трёх средах**: на сервере BB, на машине распознавания (BB host) и в браузере. Поэтому выбрана простая многослойная архитектура (Layered), где роль «контроллеров» играют три точки входа, а общий код в `src/` разделён на слои по тому, какой ввод-вывод ему разрешён.

Документ описывает **существующую структуру**, а не идеальную: переносить файлы в папки `Controllers/` или `Services/` не нужно. Схема компонентов и путь записи для читателей-людей — в `docs/architecture.md`.

## Обоснование выбора

- **Тип проекта:** BB-плагин (Plugin SDK `0.6.104`) — ИИ-сервис распознавания речи, страница настроек, действия композера, CLI.
- **Стек:** TypeScript (strict, ES-модули), React 19, Zod 4, Python 3 для локальных движков.
- **Главный фактор:** один разработчик, низкая сложность предметной области, одна единица развёртывания. Модули (Structured Modules) и Explicit Architecture дали бы лишнюю формальность, а микросервисы не нужны: среды выполнения задаёт BB, а не проект.
- **Что важно на самом деле:** жёсткие границы между средами выполнения и между чистой логикой текста и кодом с вводом-выводом.

## Структура папок

```text
bb-plugin-voice-input/
├── server.ts                  # ВХОД: сервер BB — RPC настроек, ИИ-сервис local-voice, CLI, рассылка конфига
├── host.ts                    # ВХОД: машина распознавания — hostContract, транскрипция, improveText, история
├── app.tsx                    # ВХОД: браузер — страница настроек, действия композера, жизненный цикл записи
├── src/
│   ├── contract.ts            # КОНТРАКТЫ: схема конфига, движки, managementContract (Zod)
│   ├── host-contract.ts       #   hostContract = managementContract
│   ├── settings-store.ts      #   валидация и значения по умолчанию для настроек плагина
│   ├── ai-pass-prompts.ts     #   промпты ИИ-прохода и их лимиты
│   ├── i18n/                  #   словари интерфейса (8 языков) — без зависимостей
│   │
│   ├── vocabulary.ts          # ЧИСТАЯ ЛОГИКА (без ввода-вывода)
│   ├── term-repair.ts         #   починка терминов по словарю
│   ├── cleanup.ts             #   детерминированная очистка текста
│   ├── cleanup-rules.ts       #   правила очистки
│   ├── ai-pass-guard.ts       #   защита от искажений ИИ-прохода
│   ├── key-resolution.ts      #   выбор ключа провайдера
│   ├── providers.ts           #   справочник провайдеров для UI
│   ├── ai-service-compat.ts   #   регистрация ИИ-сервиса для разных версий SDK
│   │
│   ├── pipeline.ts            # СЕРВИСЫ (сеть, общие для сервера и машины): оркестрация распознавания и постобработки
│   ├── cloud.ts               #   HTTP-вызовы OpenAI-совместимых API и Google Gemini
│   ├── ai-pass.ts             #   HTTP-вызов ИИ-прохода
│   │
│   ├── paths.ts               # ИНФРАСТРУКТУРА МАШИНЫ (node:fs, процессы) — только для host.ts
│   ├── secret-store.ts        #   secrets.json с правами 0600
│   ├── daemon.ts              #   запуск, ping и остановка Python-демона
│   ├── setup.ts               #   Python-окружения движков, поиск python и ffmpeg
│   ├── download.ts            #   загрузка моделей
│   ├── model-store.ts         #   модели на диске
│   ├── embedded-assets.generated.ts  # встроенные Python-файлы (генерируется npm run embed)
│   │
│   └── frontend/              # БРАУЗЕР — только для app.tsx
│       ├── recorder-lifecycle.ts, voice-interceptor.ts, hotkey.ts
│       ├── global-voice-session.ts   # единственная сессия записи на странице
│       ├── composer-insert.ts, composer-delivery.ts
│       ├── manual-improvement.ts, improvement-actions.tsx
│       └── dictation-behavior.ts, dictation-settings.ts, words.ts
├── components/ui/, lib/, hooks/      # shadcn-компоненты и утилиты UI (алиас @/*)
├── python/                    # локальные движки: voiced.py (демон), engines.py, download.py
├── scripts/embed-assets.mjs   # встраивание python/ в src/embedded-assets.generated.ts
├── skills/voice-input/        # навык плагина для агентов BB
├── tests/                     # node:test: *.test.ts — модульные, *.integration.* — по сборке dist/
└── docs/                      # документация проекта
```

## Правила зависимостей

```mermaid
flowchart TD
  subgraph entries["Точки входа"]
    server["server.ts"]
    host["host.ts"]
    app["app.tsx"]
  end
  frontend["src/frontend/"]
  services["Сервисы: pipeline, cloud, ai-pass"]
  infra["Инфраструктура машины: paths, secret-store, daemon, setup, download, model-store"]
  pure["Чистая логика: vocabulary, term-repair, cleanup, ai-pass-guard, key-resolution"]
  contracts["Контракты: contract, host-contract, settings-store, ai-pass-prompts, i18n"]

  server --> services
  host --> services
  host --> infra
  app --> frontend
  services --> pure
  services --> contracts
  infra --> contracts
  frontend --> contracts
  pure --> contracts
```

- ✅ Точки входа импортируют модули из `src/`; связь между средами — только через RPC (`host.call`, `rpcContract`, `managementContract`).
- ✅ `server.ts` и `host.ts` используют общий `src/pipeline.ts`, а не копируют логику распознавания друг у друга.
- ✅ `app.tsx` может импортировать из `server.ts` **только тип** (`import type { rpcContract } from "./server"`).
- ✅ Чистая логика зависит только от контрактов и других чистых модулей; поэтому её проверяют модульные тесты без сети и файлов.
- ❌ Модули `src/` не импортируют точки входа `server.ts`, `host.ts`, `app.tsx`.
- ❌ `src/frontend/` не импортирует `node:*` и инфраструктуру машины (`paths`, `secret-store`, `daemon`, `setup`).
- ❌ `server.ts` не импортирует инфраструктуру машины: файлы и демоны машины доступны серверу только через `host.call(...)`.
- ❌ Чистая логика не делает сетевых вызовов и не читает файлы; сеть живёт в `cloud.ts`, `ai-pass.ts`, `pipeline.ts`.
- ❌ `src/i18n/` ни от чего в проекте не зависит, чтобы словари были доступны любой среде.

## Взаимодействие слоёв и сред

- **Браузер → сервер:** RPC страницы плагина по `rpcContract` из `server.ts` (`transcribeAudio`, настройки, управление движком).
- **Сервер → машина:** `host.call(method, input, { hostId, timeoutMs })` по `managementContract`. Таймаут задаётся для каждой операции отдельно.
- **Конфиг:** сервер хранит настройки в KV плагина и рассылает их машинам через `applyConfig` без значений ключей. Ключи доставляются отдельно через `setSecret`.
- **Машина → локальный движок:** JSON-строки по Unix-сокету (`src/daemon.ts` ↔ `python/voiced.py`).
- **Облако на сервере:** при ключе из Env Catalog сервер сам вызывает `transcribeCloud` и постобработку из `src/pipeline.ts` (`transcribeOnServer`) и не обращается к машине.
- **Ответы распознавания и улучшения текста:** `transcribeDirect` и `improveText` возвращают размеченное объединение `{ ok: true, ... } | { ok: false, error }`, а не выбрасывают исключение.

## Ключевые принципы

1. **Граница среды выполнения важнее границы функции.** Перед правкой определите, где выполняется код: на сервере, на машине или в браузере. От этого зависят доступные API и место файла.
2. **Контракт сначала.** Новый RPC-метод или поле конфига начинается с Zod-схемы в `src/contract.ts` (или `rpcContract` в `server.ts`), затем обработчик, затем вызов.
3. **Секреты не путешествуют.** Значения ключей не попадают в рассылаемый конфиг, в ответы RPC настроек и в логи; наружу отдаются только флаги «ключ задан».
4. **Чистое ядро обработки текста.** Починка терминов, очистка и защита ИИ-прохода — чистые функции; сеть и файлы подключаются слоем выше.
5. **Один источник истины для общей логики.** Всё, что нужно и серверу, и машине, живёт в `src/pipeline.ts`.
6. **Python — встроенный ресурс.** Код из `python/` попадает на машину только через `npm run embed`; машина сама раскладывает файлы перед запуском демона.

## Организация кода

- **Новые функции:** следуют слоям и правилам зависимостей из этого документа.
- **Существующий код:** документирован как есть. Крупные точки входа (`server.ts` ~1000 строк, `app.tsx` ~1100 строк) не нужно дробить попутно; выносите код в `src/` только когда он нужен в другом месте или его надо проверить тестом.
- **Совместимость:** если новому коду нужен существующий, используйте его экспортированные функции и контракты, а не перестраивайте модуль ради структуры.

## Примеры кода

### Новый метод машины: контракт → обработчик → вызов с сервера

```typescript
// src/contract.ts — сначала контракт
export const managementContract = defineRpcContract({
  // ...существующие методы
  clearHistory: {
    input: z.object({}).strict(),
    output: z.object({ removed: z.number().int() }).strict(),
  },
});

// host.ts — обработчик на машине: только здесь доступны файлы машины
clearHistory: async (_input, context) => {
  const paths = hostPaths(context.experimental_paths.dataDir);
  return { removed: await removeHistory(paths) };
},

// server.ts — сервер не трогает файлы машины, а вызывает метод по RPC
const { removed } = await host.call("clearHistory", {}, { hostId, timeoutMs: 15_000 });
```

### Чистая логика отдельно от сети

```typescript
// src/term-repair.ts — чистая функция: без fetch, fs и словарей интерфейса
export function repairTerms(text: string, terms: string[]): string {
  // ...сравнение по согласному костяку, непохожее не трогается
}

// src/pipeline.ts — сервис собирает чистые шаги и сетевой ИИ-проход (сокращённо)
const entries = parseVocabulary(config.vocabulary);
let text = rawText;
if (config.vocabularyRepair && entries.length > 0) {
  text = repairTerms(text, entries);
}
text = cleanupText(text, { fillers: config.cleanupFillers, quotes: config.cleanupQuotes, language: config.language });
if (config.aiPass.enabled /* ...и остальные условия */) {
  const corrected = await runAiPass(text, { /* baseUrl, model, apiKey, timeoutMs: AI_PASS_TIMEOUT_MS, ... */ });
  text = guardAiPass(text, corrected, entries);
}

// tests/term-repair.test.ts — чистую логику проверяют без сети и файлов
test("костяк держится на живых искажениях DeepSeek", () => {
  assert.equal(skeleton("DeepSeek"), "dpsk");
});
```

> [!NOTE]
> Первый пример условный: методов `clearHistory` и `removeHistory` в коде нет, он показывает только порядок «контракт → обработчик → вызов». Второй пример сокращён из `src/pipeline.ts` и `tests/term-repair.test.ts`.

## Антипаттерны

- ❌ **Импорт инфраструктуры машины в `server.ts` или `src/frontend/`.** Сервер и браузер работают на другой машине, и такой код либо упадёт, либо прочитает чужие файлы.
- ❌ **Дублирование облачного распознавания в `server.ts` и `host.ts`.** Общая логика живёт в `src/pipeline.ts`.
- ❌ **Значение ключа в ответе RPC, в `applyConfig` или в `bb.log`.**
- ❌ **Новый пользовательский текст строкой в коде** вместо записи во все 8 словарей `src/i18n/`.
- ❌ **Правка `src/embedded-assets.generated.ts` руками** вместо `npm run embed`.
- ❌ **Сетевой вызов без таймаута.** Каждая операция получает свой `timeoutMs` или `AbortController`.
- ❌ **Исключение из `transcribeDirect` или `improveText`** вместо ответа `{ ok: false, error }`: браузер ждёт результат, а не обрыв RPC.
