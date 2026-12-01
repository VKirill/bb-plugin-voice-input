# Базовые правила проекта BB Voice Input

> [!NOTE]
> Соглашения найдены автоматически по коду (версия 0.2.23). Правьте файл при необходимости.

## Именование

- **Файлы TypeScript:** `kebab-case` (`src/key-resolution.ts`, `src/frontend/global-voice-session.ts`); React-модули с JSX — `.tsx`.
- **Сгенерированные файлы:** суффикс `.generated.ts` (`src/embedded-assets.generated.ts`); их не правят руками, а пересоздают через `npm run embed`.
- **Переменные и функции:** `camelCase` (`resolveProviderKey`, `transcribeCloud`, `mountRecorderLifecycle`).
- **Константы модуля:** `UPPER_SNAKE_CASE` с единицей в имени, если она есть (`PROMPT_BUDGET_CHARS`, `AI_PASS_TIMEOUT_MS`, `ENGINE_IDS`).
- **Типы, интерфейсы, React-компоненты:** `PascalCase` (`VoiceConfig`, `KeySource`, `VoiceInputSettings`).
- **Zod-схемы и контракты:** `camelCase` с суффиксом `Schema` / `Contract` (`voiceConfigSchema`, `managementContract`).
- **Python:** `snake_case` для функций и модулей, `PascalCase` для классов, приватные помощники с префиксом `_` (`_to_wav`, `_lock`).
- **Тесты:** `tests/<модуль>.test.ts` для модульных, `tests/<область>.integration.mjs|tsx` для интеграционных; имя теста — короткая фраза о проверяемом поведении, по-русски или по-английски (в проекте встречаются оба варианта).

## Структура модулей

- `server.ts`, `host.ts`, `app.tsx` в корне — три точки входа (сервер BB, машина распознавания, браузер). Они собирают модули из `src/`, но не делят код друг с другом напрямую.
- `src/contract.ts` и `src/host-contract.ts` — единственный источник RPC-контрактов и схемы конфига. Новый метод или поле сначала описывается здесь через Zod.
- `src/settings-store.ts` — валидация и значения по умолчанию для настроек; патчи проверяются по известным ключам.
- `src/pipeline.ts` — общий код облачного распознавания и постобработки для сервера и машины. Логику, нужную обоим, кладут сюда, а не дублируют.
- `src/frontend/` — только браузерный код (запись, горячие клавиши, доставка в композер). Node-API здесь не используются.
- `src/i18n/` — словари интерфейса. Новый текст для пользователя добавляется во **все 8 словарей**; полноту проверяет `tests/dictionary-completeness.test.ts`.
- `components/ui/`, `lib/`, `hooks/` — shadcn-компоненты и утилиты UI с алиасом `@/*`.
- `python/` — локальные движки. После правки Python-файла нужен `npm run embed` (входит в `npm run build`), иначе машина получит старую версию. Окончания строк — только LF.
- Стиль импортов повторяет соседний файл: в `src/` относительные импорты с расширением `.ts`, в `server.ts` / `host.ts` — с `.js`, в `app.tsx` — без расширения.

## Обработка ошибок

- Ожидаемые сбои внутри модулей — `throw new Error(...)` с понятным пользователю текстом; в общих модулях текст берётся из словаря `dictionary(language)`.
- Распознавание и улучшение текста на машине (`transcribeDirect`, `improveText`) возвращают размеченное объединение `{ ok: true, ... } | { ok: false, error }`, а не выбрасывают исключение.
- Неизвестную ошибку превращают в строку через `error instanceof Error ? error.message : String(error)` (помощник `describe` в `server.ts`).
- Пустой `catch {}` допустим только для действий «по возможности» (запись истории, проверка сокета, разбор необязательного JSON). Основной путь распознавания так не глушат.
- Ошибки устаревшего контекста плагина (`PluginContextStaleError`) завершают работу молча и не роняют сервер (`isStaleContext`).
- Ошибки облачных провайдеров называют реального провайдера (Groq, OpenAI или Google) и HTTP-статус.
- Сетевые вызовы ограничены таймаутом через `AbortController`; величину выбирают по операции.

## Control Flow

- Prefer flat, readable control flow over deeply nested conditionals. Use guard clauses, early `return`/`continue`, small named helper methods, or explicit classification logic when they make the code easier to follow. Handle edge cases and irrelevant branches early so the main path stays visible.

## Логирование

- Серверный журнал — только через `bb.log` из Plugin SDK (`bb.log.warn` для сбоев «по возможности», `bb.log.info` для служебных событий), по-английски, с причиной через `describe(error)`.
- `console.*` и сторонние библиотеки логирования в коде не используются; не добавляйте их.
- Сбои доходят до пользователя через результат RPC и всплывающие уведомления UI, а диагностика — через `bb voice-input status`.
- Успешные расшифровки на машине пишутся в JSONL-историю (`bb voice-input history`); облачные запуски на сервере историю не ведут.

## Безопасность и секреты

- Значения ключей никогда не возвращаются в RPC настроек и не попадают в рассылаемый конфиг: наружу отдаются только флаги «ключ задан».
- Файлы секретов на машине пишутся с правами `0600`.
- В настройках хранится только имя ключа из Env Catalog. Значение сервер читает через RPC `env_get_value` при облачном распознавании и доставляет на машину через `setSecret`; в репозиторий и документацию значения не попадают.

## Комментарии и документация

- Комментарии и JSDoc пишутся по-русски и объясняют причину решения, а не пересказывают код.
- Документация для людей ведётся в `README.md` (лендинг) и `docs/` по структуре `/aif-docs`; поведение для пользователя — в `docs/usage.md` и `docs/configuration.md`.

## Проверка изменений

- Минимум перед сдачей: `npm test` и `npm run typecheck`.
- При правке машины, сервера или UI дополнительно `npm run build`, затем `npm run test:host`, `npm run test:server`, `npm run test:ui`.
