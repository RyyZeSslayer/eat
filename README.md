# QR-ST — сервис отметки питания в столовой

Сервис для столовой: отмечает факт питания **не более 1 раза в день** по QR-коду.  
Рассчитан на работу внутри **MAX**: бот + мини-приложение.  
Конфигурация и запуск сразу рассчитаны на **удалённый сервер (Ubuntu 24.04)**, а не на localhost.

## Состав проекта

- `backend/` — Node.js (Express) API + опрос обновлений бота MAX
- `miniapp/` — React (Vite) мини-приложение (сканер QR, профиль, админка)
- `db/schema.sql` — схема PostgreSQL
- `docker-compose.yml` — контейнеры PostgreSQL + backend + miniapp (Nginx)

## Что реализовано (MVP)

- Регистрация пользователя: имя, группа, номер телефона (10 цифр)
- Отметка питания **1 раз в день** (гарантируется ограничением в БД)
- Бот MAX:
  - `/start` — приветствие и инструкция
  - `/start eat` (переход по QR-ссылке) — отметка питания
- Мини-приложение:
  - сканер QR с доступом к камере
  - профиль (заполнение данных при первом запуске)
  - админка: льготы, студенты, выгрузка в Excel
- Временный эндпоинт выдачи админки по номеру телефона

## Схема работы

Постоянная ссылка для QR-кода (отдаётся столовой, не меняется):
```text
https://max.ru/<BOT_USERNAME>?start=eat
```

Поведение при сканировании/переходе:
- пользователь зарегистрирован и сегодня ещё не ел → создаётся запись в БД, ответ: **«Приятного аппетита»**
- пользователь уже ел сегодня → **«Вы сегодня уже ели. Приходите завтра»**
- пользователь ещё не зарегистрирован → просьба заполнить профиль (имя, группа, телефон)

Сканер мини-приложения принимает QR с любой ссылкой/текстом, содержащим `start=eat`.

---

## Откуда взять `INITDATA_SECRET`

`INITDATA_SECRET` — это секретный ключ для проверки подписи `initData`, который мини-приложение MAX передаёт в backend.  
Он нужен, чтобы злоумышленник не смог подделать запрос от имени другого пользователя MAX.

### Где искать

1. Откройте **кабинет разработчика MAX / панель управления ботом**, где зарегистрировано ваше мини-приложение.
2. В настройках мини-приложения (WebApp / Mini App) найдите поле типа:
   - **Secret Key**, **Client Secret**, **WebApp Secret**, **initData Secret** или **Секретный ключ**.
3. Скопируйте это значение в `.env`:
   ```env
   INITDATA_SECRET=<скопированный_секрет>
   ```

Если в интерфейсе MAX секрет называется иначе, backend также принимает переменные `MAX_INITDATA_SECRET` и `MAX_WEBAPP_SECRET` — можно задать любую из них.

### Важно

- **Не придумывайте этот секрет сами** и не используйте токен бота (`MAX_BOT_TOKEN`) — это разные вещи.
- Если точного поля с секретом в кабинете MAX нет, нужно свериться с актуальной документацией MAX Mini Apps (раздел про проверку `initData` / подписи `hash`) и скопировать секрет оттуда.
- **В продакшене на удалённом сервере `INITDATA_SECRET` обязан быть задан.**  
  Если оставить его пустым, проверка подписи отключается, и любой сможет подделать `max_user_id`.
- Для локального теста без MAX можно пока оставить его пустым и использовать `VITE_DEV_MAX_USER_ID`, но на боевом сервере так делать нельзя.

> Текущая реализация проверки `initData` использует схему HMAC-SHA256, близкую к Telegram WebApp. Как только получите реальный пример `initData` от MAX, стоит сверить алгоритм с документацией MAX и при необходимости поправить `backend/src/services/initData.js`.

---

## Установка и запуск на удалённом сервере (Ubuntu 24.04)

### 0. Подготовка

Потребуется:
- сервер с Ubuntu 24.04 и доступом по SSH
- домен, направленный на IP сервера (например `eat-max.sytes.net`)
- открытые порты `80` и `443` (в фаерволе/панели хостинга)

### 1. Установка Docker

```bash
sudo apt update
sudo apt install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

Проверка:
```bash
docker --version
docker compose version
```

### 2. Загрузка проекта на сервер

Например, в `/opt/qr-st`:

```bash
sudo mkdir -p /opt/qr-st
sudo chown -R $USER:$USER /opt/qr-st
cd /opt/qr-st
```

Скопируйте файлы проекта в `/opt/qr-st` (через `scp`, `rsync` или git).

### 3. Настройка `.env`

```bash
cp .env.example .env
nano .env
```

Заполните:

```env
POSTGRES_PASSWORD=<надёжный_пароль>
PUBLIC_WEB_URL=https://eat-max.sytes.net

MAX_BOT_TOKEN=<токен_бота_MAX>
BOT_USERNAME=<имя_бота_без_@>
INITDATA_SECRET=<секрет_из_кабинета_MAX>

VITE_DEV_MAX_USER_ID=
```

> `VITE_DEV_MAX_USER_ID` на удалённом сервере оставьте **пустым**.

### 4. Запуск контейнеров

```bash
docker compose up -d --build
```

Проверка:
```bash
docker compose ps
docker compose logs -f backend
docker compose logs -f miniapp
```

Что работает внутри сервера:
- miniapp: `127.0.0.1:8080` (не доступна напрямую снаружи)
- backend: только во внутренней сети Docker, `/api` проксируется через miniapp
- PostgreSQL: только во внутренней сети Docker

### 5. Nginx + HTTPS (обязательно для удалённого сервера)

MAX мини-приложение должно открываться по **HTTPS-домену**. Установим Nginx и сертификат Let's Encrypt:

```bash
sudo apt install -y nginx certbot python3-certbot-nginx
```

Готовый конфиг лежит в `deploy/qr-st.nginx.conf`. Замените в нём `eat-max.sytes.net` на ваш домен и установите:

```bash
sudo cp deploy/qr-st.nginx.conf /etc/nginx/sites-available/qr-st
sudo sed -i 's/eat-max.sytes.net/ВАШ_ДОМЕН/g' /etc/nginx/sites-available/qr-st
sudo ln -s /etc/nginx/sites-available/qr-st /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

Получите SSL-сертификат:

```bash
sudo certbot --nginx -d eat-max.sytes.net
```

После этого мини-приложение будет доступно по адресу:

```text
https://eat-max.sytes.net
```

Этот адрес нужно указать в настройках мини-приложения в кабинете MAX.

### 6. Обновление проекта

```bash
cd /opt/qr-st
docker compose down
git pull   # если используете git; иначе скопируйте новые файлы
docker compose up -d --build
```

### 7. Остановка

```bash
docker compose down
```

С удалением данных БД (**осторожно, удалит все отметки!**):
```bash
docker compose down -v
```

---

## Переменные окружения (`.env`)

| Переменная | Назначение |
|---|---|
| `POSTGRES_DB` | Имя базы данных (по умолчанию `qr_st`) |
| `POSTGRES_USER` | Пользователь PostgreSQL |
| `POSTGRES_PASSWORD` | Пароль PostgreSQL (обязателен) |
| `MINIAPP_PORT` | Порт miniapp на `127.0.0.1` сервера (по умолчанию `8080`) |
| `PUBLIC_WEB_URL` | Публичный HTTPS-адрес мини-приложения |
| `MAX_BOT_TOKEN` | Токен бота MAX |
| `MAX_API_BASE` | Базовый URL API MAX |
| `BOT_USERNAME` | Имя бота для ссылки `https://max.ru/<BOT_USERNAME>?start=eat` |
| `INITDATA_SECRET` | Секрет проверки `initData` (обязателен в продакшене) |
| `VITE_DEV_MAX_USER_ID` | Только для теста в браузере без MAX; на сервере пусто |

---

## База данных

Схема: `db/schema.sql`

- `users` — пользователи (`max_user_id`, имя, группа, телефон)
- `students` — профиль студента + `benefit_ids` (ID льгот через запятую, как в ТЗ)
- `benefits` — справочник льгот
- `admins` — список админов
- `meals` — отметки питания, уникальность `user_id + meal_date` (1 раз в день)

> В MVP есть и `users`, и `students` (синхронизируются backend), чтобы соответствовать ТЗ и упростить развитие.

## API (основное)

### Пользователь / мини-приложение
Запросы авторизуются заголовком `x-max-init-data` (значение `initData` от MAX WebApp).

- `GET /api/me` — статус пользователя (зарегистрирован / ел сегодня / последняя отметка)
- `POST /api/me/register` — регистрация/обновление профиля  
  Тело: `{ "name": "...", "group": "...", "phone": "9001234567" }`
- `POST /api/me/eat` — отметить питание (1 раз в день)

### Админка
- `GET /api/admin/me` — проверка прав админа
- `GET|POST|PUT|DELETE /api/admin/benefits` — CRUD льгот
- `GET|POST|PUT|DELETE /api/admin/students` — CRUD студентов
- `GET /api/admin/export/meals.xlsx` — выгрузка в Excel

Параметры выгрузки:
- `date=YYYY-MM-DD` — за конкретный день
- `from=YYYY-MM-DD&to=YYYY-MM-DD` — за период
- `sort=time|alpha|group|benefit|none` — сортировка
- `benefitId=<id>` — только выбранная льгота
- `userId=<id>` — только выбранный пользователь

### Временный эндпоинт (как просили)
- `POST /api/admin/grant-by-phone` — выдать админку по номеру телефона (10 цифр)

Пример (выполнять на сервере, не наружу):
```bash
curl -X POST http://127.0.0.1:8080/api/admin/grant-by-phone \
  -H "Content-Type: application/json" \
  -d '{"phone":"9001234567"}'
```

⚠️ После назначения админов этот эндпоинт нужно **удалить или защитить**.

## Примечания по MAX

- Реализация бота и парсинга `initData` сделана гибкой, так как точные поля payload MAX могут отличаться в зависимости от версии платформы.
- Кнопка `request_contact` зависит от возможностей MAX. Backend сохраняет номер, если контакт приходит в сообщении.
- Для продакшена обязательны: `MAX_BOT_TOKEN`, `BOT_USERNAME`, `INITDATA_SECRET`, HTTPS-домен.
