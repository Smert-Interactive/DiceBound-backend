### API / OpenAPI

Backend использует Swagger (OpenAPI) для автоматической генерации документации HTTP API.

Документация доступна при `NODE_ENV=development`.

Для локального просмотра запустите backend:

```bash
npm run start:dev
```

При `PORT=3000` доступны следующие адреса:

| Назначение | URL |
|---|---|
| Base URL API | `http://localhost:3000` |
| Swagger UI | `http://localhost:3000/docs` |
| OpenAPI JSON | `http://localhost:3000/docs-json` |

Все API-ответы, описанные в OpenAPI, используют формат JSON. Структура ответа зависит от конкретного endpoint.

#### GET /health

Проверяет доступность HTTP API. Не выполняет проверку подключения к PostgreSQL.

**Метод:** `GET`  
**Путь:** `/health`  
**Авторизация:** не требуется  
**Успешный статус:** `200 OK`  
**Content-Type:** `application/json`

Ответ:

```json
{
  "status": "ok"
}
```

Для проверки из терминала:

```bash
curl -i http://localhost:3000/health
```

Swagger UI и OpenAPI JSON доступны только в development-окружении.

Новые endpoint'ы документируются через декораторы `@nestjs/swagger` в соответствующих контроллерах.
## Авторизация

| Метод | Путь | Результат |
|---|---|---|
| POST | `/api/v1/auth/register` | 201 + User, без сессии |
| POST | `/api/v1/auth/login` | 200 + User, сессионная cookie |
| POST | `/api/v1/auth/logout` | 204, отзыв текущей сессии |
| GET | `/api/v1/auth/me` | 200 + CurrentUser |

Register принимает `email`, `password` (8–1024 символа),
`password_confirmation`. Login принимает `email`, `password` (1–1024 символа).
Email нормализуется, максимум — 254 символа. Username генерируется сервером.
User содержит `id`, `username`, `email`, `created_at`.
CurrentUser дополнительно содержит `owned_characters_count` (включая EDIT-копии)
и `shared_characters_count` (только VIEW).

Cookie: `dicebound_session`, HttpOnly, SameSite=Lax, Path=/api/v1,
Secure в production; TTL — 7 дней без автоматического продления.
Logout и me требуют действующую сессию. Повторный login с текущей cookie
отзывает прежний токен этого браузера.

Для всех изменяющих запросов, включая register/login/logout, обязателен
разрешённый `Origin`. Отсутствующий или чужой Origin возвращает 403.
Браузерный frontend должен использовать `credentials: 'include'`.

Пример регистрации:

```bash
curl -i http://localhost:3000/api/v1/auth/register \
  -H 'Origin: http://localhost:5173' \
  -H 'Content-Type: application/json' \
  -d '{"email":"player@example.com","password":"safe-password-123","password_confirmation":"safe-password-123"}'
```

Пример входа и проверки сессии:

```bash
curl -i -c /tmp/dicebound-cookies.txt http://localhost:3000/api/v1/auth/login \
  -H 'Origin: http://localhost:5173' \
  -H 'Content-Type: application/json' \
  -d '{"email":"player@example.com","password":"safe-password-123"}'
curl -i -b /tmp/dicebound-cookies.txt http://localhost:3000/api/v1/auth/me
curl -i -X POST -b /tmp/dicebound-cookies.txt -c /tmp/dicebound-cookies.txt \
  -H 'Origin: http://localhost:5173' http://localhost:3000/api/v1/auth/logout
```

Ошибки содержат `statusCode`, `timestamp`, `path`, `code`, `message` (строка):
400 BAD_REQUEST, 401 UNAUTHORIZED, 403 FORBIDDEN, 409 CONFLICT,
429 TOO_MANY_REQUESTS, 500 INTERNAL_ERROR.
Для неверного email и пароля сообщение одинаковое: `Invalid email or password`.
Лимит на IP: login — 10 запросов/минуту, register — 5; при превышении есть Retry-After.

[Пошаговое объяснение реализации и альтернатив](auth-implementation.md).

## Игровые системы и схемы листов

Все методы требуют действующую сессию. POST и DELETE также требуют Origin
из `ALLOWED_ORIGINS`. Ответы GET и POST используют `Cache-Control: private, no-store`.

| Метод | Путь | Успех |
|---|---|---|
| GET | `/api/v1/systems` | 200 + GameSystemSummary[] |
| GET | `/api/v1/systems/:id` | 200 + GameSystemSummary |
| GET | `/api/v1/systems/:id/schemas` | 200 + SheetSchemaSummary[] |
| GET | `/api/v1/schemas/:id` | 200 + SheetSchema |
| POST | `/api/v1/systems/import/validate` | 200 + SchemaValidationResult |
| POST | `/api/v1/systems/import` | 201 + ImportedSystemResult |
| DELETE | `/api/v1/systems/:id` | 204 без тела |

### Чтение и права доступа

Список содержит активные встроенные D&D 5e / Call of Cthulhu и собственные
импортированные системы. Данные читаются из PostgreSQL, поэтому для встроенных
систем нужно предварительно выполнить `npm run db:seed`.
Порядок списка: source, created_at, id; порядок схем: created_at, id.
Пагинация в MVP не используется.

GameSystemSummary:

```json
{
  "id": "10000000-0000-4000-8000-000000000001",
  "owner_id": null,
  "name": "D&D 5e (simplified)",
  "description": "Simplified DiceBound MVP sheet; not a complete rules implementation.",
  "source": "BUILT_IN",
  "character_count": 0,
  "created_at": "2026-10-10T12:00:00.000Z"
}
```

`source` принимает `BUILT_IN` или `IMPORTED`. В БД остаётся значение `BUILTIN`.
`character_count` включает всех персонажей данной системы, независимо от их
владельца, в том числе независимые EDIT-копии.

SheetSchemaSummary содержит `id`, `game_system_id`, `name`, `created_at`.
Полная SheetSchema дополнительно содержит `schema` как JSON-объект с `sections`
и `fields`, без повторной сериализации в строку.
Для доступной системы без схем возвращается `[]`; для недоступной системы — 404.

Полную схему можно читать, если система доступна для выбора **или** по этой
конкретной схеме есть персонаж, принадлежащий пользователю либо доступный ему
по VIEW. Второе условие сохраняет чтение схемы после архивирования системы.
Старая EDIT-запись сама по себе не даёт доступа: право появляется через
независимую копию, владельцем которой стал получатель.
Доступ к одной схеме не раскрывает остальные схемы чужой системы.

### Проверка JSON

Запрос:

```json
{"schema_text":"{\"sections\":[]}"}
```

Корректная схема:

```json
{
  "valid": true,
  "errors": [],
  "summary": {"sections_count": 0, "fields_count": 0},
  "schema": {"sections": []}
}
```

Некорректный JSON или схема возвращают **200**, а не 422:

```json
{
  "valid": false,
  "errors": [{"path":"sections[0].fields[1].type","message":"Unsupported field type","line":null}],
  "summary": null,
  "schema": null
}
```

`line` — номер строки с единицы, только если JSON-парсер сообщил точную позицию
синтаксической ошибки. Для структурных и семантических ошибок возвращается null.
Проверка JSON не создаёт систему или схему в БД.

### Импорт

Запрос:

```json
{
  "system_name": "My RPG",
  "sheet_schema_name": "My sheet",
  "schema_text": "{\"sections\":[{\"id\":\"core\",\"label\":\"Core\",\"fields\":[{\"id\":\"energy\",\"type\":\"number\",\"label\":\"Energy\",\"min\":0,\"max\":100},{\"id\":\"bonus\",\"type\":\"calculated\",\"label\":\"Bonus\",\"formula\":\"floor(energy / 10)\"}]}]}"
}
```

Названия обрезаются по краям и должны содержать от 1 до 255 символов.
Владелец берётся из сессии, source задаётся сервером. Дополнительные поля
запроса, включая owner_id/source, отклоняются с 400.

Ответ: `{"system": GameSystemSummary, "sheet_schema": SheetSchema}`.
GameSystem и SheetSchema создаются одной транзакцией; отказ второй записи
откатывает первую. Повторный импорт создаёт новые идентификаторы даже при
совпадающих названиях.

Невалидная схема при импорте возвращает **422 VALIDATION_ERROR**:

```json
{
  "statusCode": 422,
  "timestamp": "2026-10-26T12:00:00.000Z",
  "path": "/api/v1/systems/import",
  "code": "VALIDATION_ERROR",
  "message": "Invalid sheet schema",
  "details": [{"path":"sections[0].fields[1].formula","message":"Unknown field 'missing'","line":null}]
}
```

`details` добавляется только к явно созданной ошибке валидации схемы или данных персонажа.
Внутренние ошибки Prisma/PostgreSQL не передаются клиенту.

### Правила SheetSchema

Объекты схемы, секций, полей и select-вариантов проверяются строго:
неизвестные свойства отклоняются. Секция содержит `id`, `label`, `fields`;
поле — `id`, `type`, `label` и необязательный boolean `required`.
`section.id` уникален по схеме, `field.id` уникален среди всех её секций.

| Тип | Допустимые дополнительные свойства |
|---|---|
| text | maxLength: положительное целое |
| number | min/max: конечные числа, min ≤ max |
| select | непустые options[] с уникальными строковыми value и непустыми label |
| checkbox | нет |
| resource | min: конечное число; current/max находятся в Character.data |
| calculated | непустая formula |

Пустые `sections` и `fields` допустимы. ID: 1–128 символов, без пробелов по краям.
Все `field.id` должны соответствовать `[A-Za-z_][A-Za-z0-9_]*`, чтобы ссылки
в формулах читались однозначно. Дефисы, пробелы, точки и другие символы
в ID полей отклоняются при валидации. Это ограничение не распространяется
на `section.id`: секции не используются как переменные формул.
`__proto__`, `prototype`, `constructor` зарезервированы.
Подписи и значения select — непустые строки до 255 символов.

Формулы поддерживают `+`, `-`, `*`, `/`, унарные знаки, скобки и функции
`floor`, `ceil`, `round` (один аргумент), `min`, `max` (один или более).
Имена полей в формулах имеют вид `[A-Za-z_][A-Za-z0-9_]*`.
Ссылки разрешены только на number/calculated; неизвестные ссылки, циклы,
постоянное деление на ноль, неограниченные числа, доступ к свойствам,
вызовы других функций и JavaScript отклоняются.
Деление на ноль при конкретных данных персонажа проверяется при вычислении.

Числа и результаты используют JavaScript `number` (IEEE 754 double precision);
строки и boolean не преобразуются в числа. `NaN`, бесконечность и переполнение
отклоняются. `round` следует `Math.round`: половины округляются к +∞,
поэтому `round(1.5) = 2`, `round(-1.5) = -1`, `round(-0.5) = -0`
(в JSON сохраняется `0`). `floor(-1.5) = -2`, `ceil(-1.5) = -1`.
Доступ к `resource.current` и `resource.max` не поддерживается.

Импорт схем и расчёт Character используют общий `compileFormulaGraph(schema)`:
он проверяет AST и числовые ссылки, затем строит план алгоритмом Кана.
Порядок секций и полей не влияет на зависимости. Например, даже если
`attack_bonus` объявлен раньше `strength_modifier` и `strength`, формулы
`strength_modifier = floor((strength - 10) / 2)` и
`attack_bonus = strength_modifier + 2` дают соответственно `3` и `5`
при `strength = 16`, `-1` и `1` при `strength = 9`.

Ограничения обработки: schema_text — до 64 KiB UTF-8; максимум 64 секции,
256 полей в секции, 1024 поля в схеме, 1024 select-варианта у поля.
Формула — до 2048 символов, 512 токенов и 64 уровней вложенности.
В ответе возвращается максимум 50 ошибок.
Некорректный HTTP-объект или превышение размера schema_text даёт 400;
превышение общего лимита HTTP-тела может быть отклонено сервером с 413.

### Архивирование системы

DELETE доступен только владельцу активной импортированной системы.
Он устанавливает `deleted_at` и возвращает 204. Система исчезает из выбора,
но GameSystem, SheetSchema, Character, CharacterVersion и копии сохраняются.

- Встроенная система: 403 FORBIDDEN.
- Чужая, отсутствующая или уже архивированная система: 404 NOT_FOUND.
- Неверный UUID: 400 BAD_REQUEST.
- Нет сессии: 401 UNAUTHORIZED.
- Нет разрешённого Origin: 403 FORBIDDEN.

Новые персонажи требуют активную доступную систему. Доступ к существующему
персонажу определяется его владельцем/VIEW, а не активностью исходной системы.
Связи и история сохраняются; опубликованную схему менять нельзя.

### Примеры curl

После login с сохранением cookie в `/tmp/dicebound-cookies.txt`:

```bash
curl -b /tmp/dicebound-cookies.txt http://localhost:3000/api/v1/systems
curl -b /tmp/dicebound-cookies.txt \
  http://localhost:3000/api/v1/systems/10000000-0000-4000-8000-000000000001/schemas
curl -b /tmp/dicebound-cookies.txt \
  http://localhost:3000/api/v1/schemas/20000000-0000-4000-8000-000000000001
```

Тела POST формируются как JSON с текстом схемы внутри `schema_text`.
Файл `test/fixtures/third-game-system.json` содержит пример третьей НРИ,
используемый интеграционными тестами без ветвления по идентификатору системы.

Проверка с PostgreSQL: `npm run test:systems:db`. Нужен DATABASE_URL и права
на создание/удаление временной схемы. Рабочие таблицы тест не изменяет.
Сценарий третьей НРИ проверяет создание и сохранение персонажа через Characters
HTTP API, включая пересчёт формул после архивирования системы.

## Персонажи

Все маршруты требуют сессию; POST, PUT и DELETE также требуют разрешённый
Origin. UUID проверяется до обращения к персонажу. Отсутствующий и чужой
персонаж одинаково возвращают `404 NOT_FOUND`.

| Метод | Маршрут | Ответ |
|---|---|---|
| GET | `/api/v1/characters` | 200 CharacterList |
| POST | `/api/v1/characters` | 201 Character |
| GET | `/api/v1/characters/:id` | 200 CharacterDetails |
| PUT | `/api/v1/characters/:id` | 200 CharacterDetails |
| DELETE | `/api/v1/characters/:id` | 204 без тела |

### Создание и чтение

```json
{
  "game_system_id": "10000000-0000-4000-8000-000000000001",
  "sheet_schema_id": "20000000-0000-4000-8000-000000000001",
  "name": "Arin"
}
```

Имя обрезается по краям, длина — от 1 до 255 символов. Неизвестные свойства
запроса отклоняются с 400. Схема должна принадлежать выбранной активной системе:
встроенной либо импортированной текущим пользователем. Недоступная или
несовместимая схема возвращает 404.

Создание атомарно записывает Character и полный snapshot v1. Начальные text
равны `""`, checkbox — `false`; number, select и resource отсутствуют.
`min` не используется как значение по умолчанию. Вычисляются константные
формулы и цепочки с доступными зависимостями; остальные calculated отсутствуют
до заполнения листа. Обязательность полей проверяется при PUT.

Character содержит `id`, `owner_id`, `game_system_id`, `sheet_schema_id`,
`name`, `data`, `created_at`, `updated_at`, `current_version_number`.
CharacterDetails дополнительно возвращает `access: "OWNER" | "VIEW"`,
`can_edit`, `can_view_history`, `owner_username`. У владельца оба флага true;
у VIEW can_edit=false, а can_view_history определяется выдачей. Полная схема
получается отдельно через `/api/v1/schemas/:id`.

CharacterList имеет форму `{"owned": [], "shared_view": []}`.
В `owned` входят все собственные персонажи и независимые EDIT-копии, включая
персонажей на архивированных системах. Сортировка: updated_at по убыванию,
затем id. CharacterSummary содержит `id`, `name`, `game_system_id`,
`game_system_name`, `updated_at`, `access`, `owner_username`,
`copy_source_owner_name` (имя источника копии либо null).
`shared_view` содержит персонажей с активной VIEW-выдачей текущему пользователю
и `access: "VIEW"`, с той же сортировкой. EDIT-запись сама по себе не даёт
доступа к оригиналу. PUT и DELETE персонажа доступны исключительно владельцу.

### Полная замена данных и snapshot

```json
{
  "data": {
    "name": "Arin",
    "level": 1,
    "class": "fighter",
    "strength": 16,
    "dexterity": 12,
    "constitution": 14,
    "intelligence": 10,
    "wisdom": 8,
    "charisma": 10,
    "armor_class": 16,
    "inspiration": false,
    "hit_points": {"current": 8, "max": 12}
  }
}
```

PUT принимает полный набор пользовательских полей, без calculated. Пропущенные
необязательные поля удаляются. Неизвестные field.id, calculated во входных
данных и неверные значения возвращают 422; строковые числа и boolean не
преобразуются. `0` и `false` допустимы. Обязательный text не может быть пустым
или состоять из пробелов. text проверяется по maxLength, number — по конечности
и min/max, select — по options, checkbox должен быть boolean. resource — строго
`{current, max}` с конечными числами и `min <= current <= max` при заданном min.

Общая функция `calculateFields` использует существующий безопасный AST-парсер
и определяет порядок по графу зависимостей. Для strength=16 результат
strength_modifier=3. Неизвестные/нечисловые ссылки, циклы, отсутствующие значения,
деление на ноль и бесконечный результат отклоняются. При сохранении отсутствие
даже необязательного number отклоняется, если от него зависит формула.

Сохранение получает блокировку строки `SELECT ... FOR UPDATE` с условием
владельца. После блокировки читается максимальный номер версии, выполняется
валидация и расчёт, затем обновляются Character.data и CharacterVersion с
номером max+1. Всё происходит в одной транзакции READ COMMITTED. Каждое успешное
PUT, включая повтор с идентичными значениями, создаёт ровно один snapshot.
Ошибка валидации, формулы или БД откатывает всё, включая updated_at.

```json
{
  "statusCode": 422,
  "timestamp": "2026-10-27T10:00:00.000Z",
  "path": "/api/v1/characters/44444444-4444-4444-8444-444444444444",
  "code": "VALIDATION_ERROR",
  "message": "Invalid character data",
  "details": [{"field": "data.strength", "message": "Must be less than or equal to 30"}]
}
```

### Удаление и проверка

DELETE применяет условие владельца непосредственно к удалению. PostgreSQL
каскадно удаляет историю и shares. Независимые EDIT-копии сохраняют свои данные,
историю и имя исходного владельца, а source_character_id становится null.
История, restore и управление Sharing описаны ниже.

Интеграционные проверки: `npm run test:characters:db`. Используется DATABASE_URL
из окружения или `.env`; отдельная база и дополнительные переменные не нужны.
Внутри базы создаётся случайная временная схема без `public` в search_path.
Перед запуском проверяется, что Prisma работает именно в этой схеме;
миграции, seed, очистка данных и тестовые ограничения применяются только к ней.
После тестов схема удаляется. Пользователю PostgreSQL нужны права на создание
и удаление собственных схем. CI использует собственную `dicebound_test`.

Проверяются rollback создания и сохранения при реальном отказе PostgreSQL,
восемь одновременных сохранений без пропусков/дубликатов версий, совпадение
snapshot с ответом и Character.data, ownership, каскады и сохранность копий.

## История персонажа и восстановление

Все три маршрута требуют сессию; POST restore также требует разрешённый Origin.
Ответы имеют `Cache-Control: private, no-store`. `id` должен быть UUID, а
`versionNumber` — целым числом от 1 до 2147483647; неверные параметры дают
`400 BAD_REQUEST` до обращения к персонажу.

| Метод | Маршрут | Ответ |
|---|---|---|
| GET | `/api/v1/characters/:id/versions` | 200 CharacterVersionSummary[] |
| GET | `/api/v1/characters/:id/versions/:versionNumber` | 200 CharacterVersion |
| POST | `/api/v1/characters/:id/versions/:versionNumber/restore` | 200 RestoreResult |

| Операция | OWNER | VIEW с history_visible=true | VIEW с history_visible=false | EDIT-запись на оригинале |
|---|---|---|---|---|
| Список версий | Да | Да | Нет | Нет |
| Чтение snapshot | Да | Да | Нет | Нет |
| Restore | Да | Нет | Нет | Нет |

Получатель EDIT становится владельцем независимой копии и управляет её
собственной историей. Одна EDIT-запись не даёт доступа к истории оригинала.
История использует CharacterShare, создаваемые через Sharing API.
Недоступные персонажи, закрытая история и
отсутствующие версии возвращают `404 NOT_FOUND`, не раскрывая их существование.

### Список версий

```json
[
  {
    "id": "55555555-5555-4555-8555-555555555555",
    "version_number": 4,
    "created_at": "2026-10-28T12:30:00.000Z",
    "is_current": true
  },
  {
    "id": "66666666-6666-4666-8666-666666666666",
    "version_number": 3,
    "created_at": "2026-10-28T11:45:00.000Z",
    "is_current": false
  }
]
```

Версии сортируются по version_number по убыванию. Только первая имеет
is_current=true. JSONB data для списка не загружается.

### Исторический snapshot

```json
{
  "id": "55555555-5555-4555-8555-555555555555",
  "character_id": "44444444-4444-4444-8444-444444444444",
  "version_number": 4,
  "data": {"name": "Arin", "strength": 16, "strength_modifier": 3},
  "created_at": "2026-10-28T12:30:00.000Z"
}
```

data возвращается целиком, включая сохранённые calculated-поля, без повторной
валидации или вычислений. Собственная копия схемы в версии не хранится:
Character.sheetSchemaId и опубликованная SheetSchema неизменяемы. Схема
получается через существующий `GET /api/v1/schemas/:sheetSchemaId`.

### Restore

POST не требует тела. Ответ RestoreResult содержит `character` с обычными
полями Character и `deleted_versions_count`:

```json
{
  "character": {
    "id": "44444444-4444-4444-8444-444444444444",
    "owner_id": "77777777-7777-4777-8777-777777777777",
    "game_system_id": "10000000-0000-4000-8000-000000000001",
    "sheet_schema_id": "20000000-0000-4000-8000-000000000001",
    "name": "Arin",
    "data": {"name": "Arin", "strength": 16, "strength_modifier": 3},
    "created_at": "2026-10-27T10:00:00.000Z",
    "updated_at": "2026-10-28T13:00:00.000Z",
    "current_version_number": 4
  },
  "deleted_versions_count": 3
}
```

При restore v4 из v7 Character.data становится точной копией snapshot v4,
а v5–v7 удаляются. Новый snapshot не создаётся; сохранённые v1–v4 остаются
неизменными. Следующий PUT создаёт v5. Можно восстановить и начальный черновик
v1 с незаполненными обязательными полями. Имя и привязка персонажа к схеме
сохраняются; восстанавливается только data.

Restore выполняется в одной READ COMMITTED транзакции: owner-scoped
`SELECT ... FOR UPDATE`, чтение целевой и последней версии, обновление data,
удаление более новых snapshots, чтение итогового персонажа. Блокировка та же,
что у save(), поэтому параллельные save и restore последовательно работают
с актуальной историей. Любая ошибка откатывает data, updated_at и удаления.

| Ситуация | HTTP | code |
|---|---|---|
| Нет сессии | 401 | UNAUTHORIZED |
| Неверный UUID или номер версии | 400 | BAD_REQUEST |
| Нет допустимого Origin для restore | 403 | FORBIDDEN |
| Персонаж/версия отсутствуют или недоступны | 404 | NOT_FOUND |
| VIEW или чужой пользователь пытается сделать restore | 404 | NOT_FOUND |
| Restore текущей версии | 409 | RESTORE_NOT_ALLOWED |

`409 RESTORE_NOT_ALLOWED` не изменяет данные и историю. Остальные конфликты
сохраняют стандартный `CONFLICT`. Внутренние ошибки по-прежнему возвращают
`500 INTERNAL_ERROR` без деталей БД.

### Проверки истории

`npm run test:history:db` использует тот же createPostgresApp и случайную
изолированную PostgreSQL-схему, что проверки персонажей. Suite проверяет
сортировку, полные snapshots, права OWNER/VIEW/EDIT и отзыв VIEW, независимую
копию, restore v4 с удалением v5–v7, следующий save v5, restore черновика и
сохранность исторических calculated-значений. BEFORE DELETE trigger намеренно
вызывает ошибку БД после обновления Character, чтобы проверить полный rollback.
Конкурентные save/restore проверяются в обоих порядках: отдельная транзакция
удерживает строку, а pg_blocking_pids подтверждает постановку HTTP-запросов
в очередь блокировки. CI запускает suite отдельным шагом.

## Sharing VIEW / EDIT

Все маршруты требуют сессию и владение исходным персонажем. Чужой или
отсутствующий персонаж возвращает `404 NOT_FOUND`, включая запросы от
получателей VIEW/EDIT. POST и DELETE требуют разрешённый Origin. Параметры
`id` и `shareId` должны быть UUID. GET и POST возвращают
`Cache-Control: private, no-store`.

| Метод | Маршрут | Ответ |
|---|---|---|
| GET | `/api/v1/characters/:id/shares` | 200 CharacterShare[] |
| POST | `/api/v1/characters/:id/shares` | 201 ShareResult |
| DELETE | `/api/v1/characters/:id/shares/:shareId` | 204 без тела; только VIEW |

### Выдача и ответы

```json
{
  "recipient_email": "friend@example.com",
  "permission": "VIEW",
  "history_visible": false
}
```

Email нормализуется так же, как при входе: обрезаются пробелы и применяется
нижний регистр. Для VIEW `history_visible` — boolean, по умолчанию false.
Для EDIT отправляются только `recipient_email` и `permission: "EDIT"`;
поле `history_visible` запрещено даже со значением false. Неизвестные поля
в обоих вариантах дают `400 BAD_REQUEST`.

```json
{
  "share": {
    "id": "55555555-5555-4555-8555-555555555555",
    "character_id": "44444444-4444-4444-8444-444444444444",
    "user_id": "66666666-6666-4666-8666-666666666666",
    "recipient_email": "friend@example.com",
    "permission": "VIEW",
    "history_visible": false,
    "created_at": "2026-10-30T10:00:00.000Z"
  },
  "copy_character_id": null
}
```

GET возвращает массив таких `share`, включая VIEW и завершённые EDIT-передачи,
по created_at по возрастанию, затем id. В ответе EDIT `history_visible` равно
null, а `copy_character_id` в результате POST содержит UUID новой копии.
В БД у EDIT `history_visible=false`.

VIEW даёт чтение актуального оригинала в `shared_view`. Оба GET истории
доступны только при `history_visible=true`. Сохранение, удаление, restore
и управление выдачами остаются доступны исключительно владельцу.
DELETE VIEW немедленно закрывает доступ к оригиналу и истории. Для изменения
видимости истории нужно отозвать VIEW и выдать заново; PATCH/PUT выдачи нет.

EDIT создаёт самостоятельный Character с именем `"{имя} (копия)"`, текущими
данными оригинала, той же системой/схемой и единственным snapshot v1.
Старые версии не копируются. Происхождение сохраняется в source_character_id,
source_owner_id, source_owner_username и copied_at. У получателя копия
находится в `owned` с `access="OWNER"`; её можно редактировать, восстанавливать,
удалять и предоставлять другим независимо от оригинала.

Выдача, создание копии и v1 выполняются одной READ COMMITTED транзакцией.
Owner-scoped `SELECT ... FOR UPDATE` синхронизирует чтение оригинала с
save/restore и параллельными выдачами. Ошибка на любом шаге откатывает всю
операцию. Повторная выдача той же паре character_id/user_id, включая замену
VIEW на EDIT, возвращает 409; уникальный индекс остаётся защитой от дубликатов.

EDIT нельзя отозвать. Запись передачи сохраняется и после удаления копии
получателем. Удаление оригинала каскадно удаляет его историю и VIEW/EDIT-записи,
но копия сохраняет данные, историю и имя источника; source_character_id
становится null. Архивирование исходной импортированной системы сохраняет
существующих персонажей, их схемы и возможность создавать EDIT-копии.

| Ситуация | HTTP | code |
|---|---|---|
| Нет сессии | 401 | UNAUTHORIZED |
| Неверный UUID или тело | 400 | BAD_REQUEST |
| Нет допустимого Origin для POST/DELETE | 403 | FORBIDDEN |
| Персонаж/выдача отсутствуют или недоступны | 404 | NOT_FOUND |
| Получатель недоступен или совпадает с владельцем | 422 | SHARE_UNAVAILABLE |
| Выдача уже существует | 409 | CONFLICT |
| Отзыв EDIT | 409 | SHARE_IRREVOCABLE |

`SHARE_UNAVAILABLE` использует единое сообщение
`Cannot grant access to this recipient`, без уточнения регистрации email.
`SHARE_IRREVOCABLE` возвращает `EDIT shares cannot be revoked`.
Непредвиденные ошибки дают `500 INTERNAL_ERROR` без деталей БД.

### Проверки Sharing

`npm run test:e2e` включает HTTP-контракт Sharing: DTO, статусы, авторизацию,
Origin, ошибки и Swagger. `npm run test:sharing:db` проверяет реальные HTTP-запросы
и PostgreSQL в случайной изолированной схеме через createPostgresApp.
Проверяются права VIEW, закрытая история по прямому URL, отзыв, независимость
EDIT, каскады, скрытая система, параллельные выдачи и rollback при сбое вставки
v1. Для гонок с save/restore pg_blocking_pids подтверждает очередь блокировок
до чтения снимка для EDIT. CI запускает PostgreSQL suite отдельным шагом.
