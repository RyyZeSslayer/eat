# QR-ST — сервис отметки питания в столовой

## Что это

Сервис для столовой, который отмечает факт питания не более одного раза в день по QR-коду. Работает внутри мессенджера MAX: бот + мини-приложение. Пользователь сканирует QR (или переходит по ссылке), бот/мини-апп делают отметку в базе. Администратор видит список студентов, льготы и выгружает отчёт в Excel.

Сервер уже развёрнут и настроен. Ничего трогать, кроме `.env`, не нужно — ни код, ни `docker-compose.yml`, ни Nginx, ни сертификаты, ни БД. Ниже — что уже стоит, и как менять только `.env`.

## Что уже готово на сервере

- Ubuntu 24.04, публичный IP, домен с A-записью (например `eat.sytes.net`).
- Node.js 20, Docker + Docker Compose.
- Проект в `/opt/qr-st`.
- Сертификаты Минцифры установлены в систему, собран `certs/ca-bundle.pem`, прокинут в backend через volume + `NODE_EXTRA_CA_CERTS`.
- Nginx на хосте: 80 → редирект на 443, 443 → `127.0.0.1:8080` (miniapp).
- Let's Encrypt сертификат получен (`certbot --nginx`), автопродление настроено.
- Контейнеры `db`, `backend`, `miniapp` подняты, `db` — healthy.
- В `miniapp/index.html` подключён MAX Bridge (`https://st.max.ru/js/max-web-app.js`).
- Сканер QR в MAX работает через `window.WebApp.openCodeReader` + `PermissionsManager`; в браузере — fallback на `html5-qrcode`.
- Проверка `initData` настроена по схеме MAX: `secret_key = HMAC_SHA256('WebAppData', BOT_TOKEN)`, затем `HMAC_SHA256(secret_key, launch_params)`. В логах backend — `verify= true reason= ok`.
- В кабинете MAX указан URL мини-приложения `https://<ваш_домен>`.

## Что можно менять — только .env

Файл: `/opt/qr-st/.env`.

После правки `.env` нужно перезапустить контейнеры, чтобы новые значения подхватились:

```bash
cd /opt/qr-st
git clone https://github.com/RyyZeSslayer/eat.git
docker compose up -d
```

`docker compose up -d` пересоздаст контейнеры с новыми переменными. `--build` не нужен, если вы не меняли код.

### Переменные .env

| Переменная | Что значит | Когда менять |
|---|---|---|
| `POSTGRES_DB` | Имя БД (по умолчанию `qr_st`) | Обычно не трогать |
| `POSTGRES_USER` | Пользователь PostgreSQL | Обычно не трогать |
| `POSTGRES_PASSWORD` | Пароль PostgreSQL | При смене пароля (и пересоздании БД) |
| `MINIAPP_PORT` | Порт miniapp на `127.0.0.1` (по умолчанию `8080`) | Если конфликт портов |
| `PUBLIC_WEB_URL` | Публичный HTTPS-адрес мини-приложения | При смене домена |
| `MAX_BOT_TOKEN` | Токен бота MAX | При смене бота |
| `MAX_API_BASE` | Базовый URL API MAX (`https://botapi.max.ru`) | Обычно не трогать |
| `BOT_USERNAME` | Имя бота без `@` для ссылки `https://max.ru/<BOT_USERNAME>?start=eat` | При смене бота |
| `INITDATA_SECRET` | Секрет из кабинета MAX | Можно оставить; в текущей схеме проверки не используется (проверка по `MAX_BOT_TOKEN`) |
| `VITE_DEV_MAX_USER_ID` | Только для локальной отладки без MAX | На сервере — пусто |

### Типовые изменения .env

#### Сменить домен

В `.env`:

```env
PUBLIC_WEB_URL=https://new.example.ru
```

В кабинете MAX укажите новый URL мини-приложения.

Nginx-конфиг и сертификат — это уже не `.env`; если домен меняется, потребуется отдельная настройка Nginx/certbot. Если домен тот же — только `.env` и кабинет MAX.

Перезапуск:

```bash
cd /opt/qr-st && docker compose up -d
```

#### Сменить бота (токен и username)

В `.env`:

```env
MAX_BOT_TOKEN=<новый_токен>
BOT_USERNAME=<новое_имя_без_@>
```

В кабинете MAX привяжите мини-приложение к новому боту (URL мини-приложения остаётся `https://<ваш_домен>`).

Перезапуск:

```bash
cd /opt/qr-st && docker compose up -d
```

Проверьте логи:

```bash
docker compose logs -f backend
```

Должно быть `[бот] запущен опрос обновлений без ошибки TLS`.

#### Сменить пароль PostgreSQL

В `.env`:

```env
POSTGRES_PASSWORD=<новый_пароль>
```

Если БД уже создана со старым паролем, одного `.env` недостаточно — пароль хранится в volume. Нужно либо сменить его в самой БД (`ALTER USER`), либо пересоздать volume (`docker compose down -v` — удалит данные). Это уже не «только `.env`», поэтому без необходимости не трогайте.

#### Включить/выключить dev-режим

На боевом: `VITE_DEV_MAX_USER_ID=` (пусто).

Для локальной отладки без MAX: `VITE_DEV_MAX_USER_ID=<любой_id>`. Но это требует пересборки miniapp (`docker compose up -d --build miniapp`) — на боевом не нужно.

### Проверка после правки .env

```bash
cd /opt/qr-st
docker compose up -d
docker compose ps
docker compose logs --tail=30 backend
```

Ожидаемо:

- все контейнеры `Up`, `db` — `healthy`;
- в логах backend — `[бд] подключение установлено`, `[бот] запущен опрос обновлений`, `[сервер] слушает порт 3001`;
- при открытии мини-аппа в MAX — `[auth] verify= true reason= ok user= yes`.

### Проверка HTTPS и API

```bash
curl -I https://<ваш_домен>
curl -s -i https://<ваш_домен>/api/me -H "x-max-init-data: dev" | head -20
```

Первый — `200`, второй — `401` (это нормально, dev не подпись).

## Что не нужно трогать

- `docker-compose.yml` — volume с `ca-bundle.pem` и `NODE_EXTRA_CA_CERTS` уже прописаны.
- `backend/src/services/initData.js` — проверка уже по `MAX_BOT_TOKEN` (схема MAX).
- `miniapp/index.html` — MAX Bridge уже подключён.
- `miniapp/src/App.jsx` — сканер уже через `openCodeReader` + `PermissionsManager` с fallback.
- Nginx-конфиг и сертификаты — уже настроены.
- Сертификаты Минцифры и `certs/ca-bundle.pem` — уже собраны и прокинуты.
- БД — схема применена.

## Если что-то пошло не так после правки .env

- Контейнер не стартует — `docker compose logs backend` (или `miniapp`, `db`), ищите причину.
- `bad_hash` в логах — `MAX_BOT_TOKEN` не от того бота, чьё мини-приложение открывается. Проверьте соответствие токена и бота в кабинете MAX.
- `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` — не подхватился `ca-bundle.pem`; проверьте, что volume в `docker-compose.yml` на месте (вы его не трогали — значит, скорее всего, всё ок).
- `502` на `/api` — nginx не видит backend; проверьте `docker compose ps` и `proxy_pass` (вы его не трогали).
- Камера `NotAllowedError` — в MAX используется `openCodeReader`; на десктопе камера может быть недоступна, там остаётся «Отметить вручную».

## Полезные команды (без изменения конфигов)

```bash
cd /opt/qr-st
docker compose ps                      # статус контейнеров
docker compose logs -f backend         # логи backend
docker compose logs -f miniapp         # логи nginx miniapp
docker compose up -d                   # применить изменения .env
docker compose restart backend         # перезапуск только backend
docker compose exec db psql -U postgres -d qr_st -c "\dt"   # таблицы
```

### Бэкап БД

```bash
docker compose exec -T db pg_dump -U postgres qr_st > /root/qr-st-backup-$(date +%F_%H-%M).sql
```

## Итог

Всё уже развёрнуто и работает. Единственный файл, который имеет смысл править в повседневных задачах — `/opt/qr-st/.env` (домен, токен бота, username, при необходимости — пароль БД). После правки — `docker compose up -d` и проверка логов. Остальное (Nginx, сертификаты, compose, код, БД) трогать не нужно.
