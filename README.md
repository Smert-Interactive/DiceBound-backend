# DiceBound-backend

Backend платформы **DiceBound**, построенный на NestJS, TypeScript, Prisma ORM и PostgreSQL.

## Структура проекта

```text
src/
├── common/          # Общая инфраструктура и обработка ошибок
├── config/          # Конфигурация и валидация окружения
├── database/        # PrismaService и PrismaModule
├── generated/       # Сгенерированный Prisma Client
├── modules/         # Бизнес-модули
├── app.module.ts    # Корневой модуль NestJS
└── main.ts          # Точка входа

prisma/
├── schema.prisma    # Модели Prisma Client
├── migrations/      # SQL-миграции Prisma Migrate
├── seed.mjs         # Запуск seed через Prisma CLI
└── seeds/           # Две встроенные системы и схемы листов
```

Бизнес-логика размещается в `src/modules/`. Работа с PostgreSQL осуществляется через Prisma ORM. Конфигурация приложения загружается из environment variables и валидируется через Zod.

## Локальный запуск

### Требования

- Node.js 24
- npm
- Доступная PostgreSQL (для запуска backend)

### 1. Установка зависимостей

```bash
npm ci
```

### 2. Конфигурация окружения

```bash
cp .env.example .env
```

Указать в `.env` параметры подключения к PostgreSQL:

```dotenv
NODE_ENV=development
PORT=3000
DATABASE_URL="postgresql://dicebound:change_me@localhost:5432/dicebound"
```

База данных и пользователь PostgreSQL должны быть предоставлены заранее. Значения в примере необходимо заменить своими.
Для CLI, seed и приложения используется один `DATABASE_URL`.

### 3. Подготовка Prisma

```bash
npm run db:generate
```

Для применения миграций к БД без таблиц DiceBound:

```bash
npm run db:migrate:deploy
npm run db:seed
```

**Если таблицы уже созданы старым SQL-runner, сначала выполните сверку и baseline
по [инструкции перехода](docs/database.md#переход-существующей-серверной-бд-baseline).**
Повторно создавать таблицы или сбрасывать серверную БД не нужно.
Seed и генерация Prisma Client в Prisma 7 запускаются явно.

### 4. Запуск backend

```bash
npm run start:dev
```

API будет доступен по адресу `http://localhost:3000`.

### 5. Проверка работоспособности

```bash
curl http://localhost:3000/health
```

Ожидаемый ответ:

```json
{
  "status": "ok"
}
```

Endpoint проверяет работоспособность API. Подключение к PostgreSQL проверяется отдельно при запуске приложения.

## Полезные команды

| Команда | Назначение |
|---|---|
| `npm run start:dev` | Запуск в режиме разработки |
| `npm run build` | Сборка приложения |
| `npm run start:prod` | Запуск production-сборки |
| `npm run lint` | Проверка линтером |
| `npm test` | Unit-тесты |
| `npm run test:e2e` | E2E-тесты |
| `npm run db:generate` | Генерация Prisma Client |
| `npm run db:migrate:dev` | Создание и применение миграций |
| `npm run db:migrate:deploy` | Применение готовых миграций |
| `npm run db:migrate:status` | Состояние истории миграций |
| `npm run db:seed` | Встроенные системы и схемы листов |
| `npm run test:seed` | Проверка seed без БД |
| `npm run test:db` | Интеграционные проверки во временных схемах существующей БД |
| `npm run test:characters:db` | Characters HTTP и транзакции во временной PostgreSQL-схеме |
| `npm run test:history:db` | История и восстановление во временной PostgreSQL-схеме |
| `npm run test:sharing:db` | VIEW, EDIT-копии, конкурентные выдачи и rollback в PostgreSQL |
| `npm run db:studio` | Интерфейс Prisma Studio |

## Документация

- [База данных, миграции, seed и переход существующей БД](docs/database.md)
- [Конфигурация приложения](docs/configuration.md)
- [Логирование](docs/logging.md)
- [Описание API](docs/API.md)

## Игровые системы и JSON-импорт

Авторизованный пользователь может получить встроенные и собственные игровые
системы, их схемы листов, проверить/импортировать JSON и архивировать свою систему.
API: `/api/v1/systems`, `/api/v1/systems/:id`, `/api/v1/systems/:id/schemas`,
`/api/v1/schemas/:id`, `/api/v1/systems/import/validate`, `/api/v1/systems/import`.
Архивирование использует DELETE `/api/v1/systems/:id` и сохраняет персонажей и историю.

Используются существующие модели и миграции. Перед запуском примените текущие
миграции и seed (`npm run db:migrate:deploy`, `npm run db:seed`), если они ещё
не применены; отдельной миграции для Game Systems API не добавлено.
Новых переменных окружения и зависимостей нет.

`npm run test:systems:db` проверяет импорт, доступы, rollback, soft delete и
сценарий третьей НРИ в случайной временной PostgreSQL-схеме с автоматическим
удалением. Используется DATABASE_URL; рабочие таблицы не очищаются.
Подробные форматы, правила формул и ограничения — в [описании API](docs/API.md#игровые-системы-и-схемы-листов).

## Персонажи

Characters API предоставляет список, создание, чтение, сохранение и удаление
собственных персонажей: `/api/v1/characters` и `/api/v1/characters/:id`.
Создание записывает черновой лист и v1. PUT полностью заменяет пользовательские
значения, проверяет их по SheetSchema, вычисляет calculated и атомарно создаёт
следующий полный snapshot. Параллельные сохранения сериализуются блокировкой
строки персонажа. Удаление сохраняет независимые EDIT-копии у получателей.

Миграции и новые зависимости не требуются. VIEW-чтение, история,
restore и управление Sharing реализованы в том же модуле Characters.
Контракты и примеры — в [описании Characters API](docs/API.md#персонажи).

Для PostgreSQL-тестов выполните `npm run test:characters:db`.
Используется DATABASE_URL из окружения или `.env`. Отдельная база не нужна:
тесты создают случайную временную схему без `public` в search_path,
проверяют изоляцию и удаляют схему после завершения. Рабочие таблицы не очищаются.
Пользователю PostgreSQL нужны права на создание и удаление собственных схем.

## Sharing VIEW / EDIT

Владелец управляет выдачами через GET/POST `/api/v1/characters/:id/shares`
и DELETE `/api/v1/characters/:id/shares/:shareId`. Получатель задаётся по email.
VIEW открывает оригинал только для чтения; история доступна при
`history_visible: true`. Отзыв VIEW закрывает чтение персонажа и его истории.
EDIT атомарно создаёт независимую копию у получателя с текущими данными и v1.
Получатель управляет копией как владелец; EDIT-выдачу отозвать нельзя.

`npm run test:sharing:db` проверяет API на настоящих миграциях в изолированной
схеме: права, отзыв, каскады, независимость копии, архивирование системы,
одновременные выдачи, сериализацию с save/restore и rollback при сбое v1.
Контракт — в [описании Sharing API](docs/API.md#sharing-view--edit).
