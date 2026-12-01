[← Справочник API](api.md) · [Back to README](../README.md)

# Разработка и тесты

Сборка, проверки и правила внесения изменений.

## Подготовка

```sh
npm ci
```

Нужны Node.js с поддержкой встроенного `node --test` и TypeScript-файлов в тестах, а также CLI `bb` для сборки плагина.

## Скрипты

| Команда | Что делает |
|---------|------------|
| `npm run embed` | встраивает `python/*.py` в `src/embedded-assets.generated.ts` |
| `npm run build` | `embed`, затем `bb plugin build` — собирает `dist/` |
| `npm run typecheck` | проверка типов `tsc --noEmit` |
| `npm test` | модульные тесты `tests/*.test.ts` |
| `npm run test:host` | интеграционные тесты машины `tests/host-*.integration.mjs` |
| `npm run test:server` | интеграционный тест сервера `tests/server-integration.mjs` |
| `npm run test:ui` | тесты интерфейса `tests/*-ui.integration.*` через `tsx`, `jsdom` и Testing Library |

`test:host` и `test:server` работают со сборкой из `dist/`, поэтому перед ними нужен `npm run build`.

## Полная проверка

Порядок из README проекта:

```sh
npm test
npm run typecheck
npm run build
npm run test:host
npm run test:ui
npm run test:server
```

Минимум перед сдачей изменения — `npm test` и `npm run typecheck`. При правке машины, сервера или интерфейса прогоните всю последовательность.

## Тесты

- Фреймворк — встроенный `node:test` с `node:assert/strict`.
- Модульные тесты лежат в `tests/<модуль>.test.ts`, интеграционные — в `tests/*.integration.mjs|tsx`.
- Название теста — короткая фраза о проверяемом поведении, по-русски или по-английски.
- `tests/dictionary-completeness.test.ts` проверяет, что в каждом словаре интерфейса те же ключи, что в английском, и все сообщения заполнены.

## Правила изменений

| Что меняете | Что сделать |
|-------------|-------------|
| Файлы в `python/` | запустить `npm run embed` (входит в `build`); окончания строк — только LF |
| `src/embedded-assets.generated.ts` | не править руками — он пересоздаётся |
| Текст для пользователя | добавить строку во все 8 словарей `src/i18n/` |
| RPC-метод или поле конфига | сначала схема Zod в `src/contract.ts` или `rpcContract`, затем обработчик и вызов |
| Логику, нужную и серверу, и машине | класть в `src/pipeline.ts`, а не копировать |
| Ключи провайдеров | не возвращать значения в RPC, конфиг и журнал |

Подробные соглашения по коду — в [.ai-factory/rules/base.md](../.ai-factory/rules/base.md), правила слоёв — в [.ai-factory/ARCHITECTURE.md](../.ai-factory/ARCHITECTURE.md).

## See Also

- [Устройство плагина](architecture.md) — части плагина и их связи
- [Справочник API](api.md) — контракты, которые проверяют тесты
- [Быстрый старт](getting-started.md) — установка собранного плагина в BB
