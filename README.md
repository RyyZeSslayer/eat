# QR-ST — сервис отметки питания в столовой

## Что это

Сервис для столовой, который отмечает факт питания не более одного раза в день по QR-коду. Работает внутри мессенджера MAX: бот + мини-приложение. Пользователь сканирует QR (или переходит по ссылке), бот/мини-апп делают отметку в базе. Администратор видит список студентов, льготы и выгружает отчёт в Excel/Word.

Рассчитан на удалённый сервер Ubuntu 24.04 с публичным доменом и HTTPS. На localhost/в WSL полностью не заработает: MAX Mini App требует HTTPS-домен.

Репозиторий: https://github.com/RyyZeSslayer/eat.git

## Состав проекта

- `backend/` — Node.js (Express) API + опрос обновлений бота MAX.
  - `backend/src/index.js` — точка входа, статика и роуты.
  - `backend/src/bot.js` — обработка команд и сообщений бота (`getUpdatesLoop`).
  - `backend/src/routes/api.js` — API мини-приложения и админки.
  - `backend/src/routes/webAdmin.js` — API обычной веб-админки.
  - `backend/src/services/` — работа с БД, отчётами, MAX API, проверкой `initData`, JWT веб-админки.
  - `backend/scripts/` — `migrate.js`, `seed.js`, `test.js`.
- `miniapp/` — React (Vite) мини-приложение: сканер QR, профиль, админка.
- `miniapp/public/admin/` — обычная веб-админка `/admin/` (HTML/CSS/JS, собирается Vite в `dist/admin`).
- `db/` — схема и миграции PostgreSQL (`db/schema.sql`, `db/migrations/001_initial_schema.sql`).
- `deploy/qr-st.nginx.conf` — конфиг Nginx для HTTPS-домена (проксирует на `127.0.0.1:8080`).
- `docker-compose.yml` — PostgreSQL + backend + miniapp (Nginx).
- `.env.example` — шаблон переменных окружения.
- `certs/` — бандл CA с сертификатами Минцифры (создаётся при установке).

### Как устроен трафик

- Nginx на хосте слушает 80/443 → проксирует на `127.0.0.1:8080` (контейнер `miniapp`).
- Контейнер `miniapp` (Nginx) раздаёт собранный React SPA и `/admin/`, а `/api/` проксирует на `backend:3001` внутри Docker-сети.
- Контейнер `backend` наружу не проброшен (только `expose: 3001`).
- `db` доступна только внутри Docker-сети.

## Что реализовано (MVP)

- Регистрация пользователя в мини-приложении: имя, группа, номер телефона (10 цифр; 11 цифр с `7`/`8` нормализуются).
- Отметка питания 1 раз в день (гарантируется уникальностью `user_id + meal_date` в БД и `ON CONFLICT DO NOTHING`).
- Проверка статуса пользователя:
  - пользователь не зарегистрирован → просьба заполнить профиль;
  - пользователя нет в таблице `students` (его не добавил администратор) → «Вас нет в списке студентов. Отметка питания недоступна. Обратитесь к администратору.»;
  - у пользователя нет ни одной действующей льготы → «У вас нет льготы. Отметка питания недоступна. Обратитесь к администратору.»;
  - иначе — отметка питания.
- Важно: регистрация в мини-приложении создаёт запись только в `users`. Чтобы пользователь мог отмечать питание, администратор должен добавить его в `students` (и назначить льготу). Если администратор добавил студента заранее по телефону (служебный `manual:<телефон>`), при регистрации в мини-приложении запись связывается по номеру телефона.
- Бот MAX:
  - `/start` — приветствие и инструкция;
  - `/start eat` — отметка питания (также поддерживаются payload `eat`, текст `eat` и кнопка с payload `eat`);
  - `/admin` — ссылка на веб-админку (если пользователь админ, иначе отказ);
  - входящее сообщение с контактом — сохраняет телефон пользователя.
- Мини-приложение:
  - сканер QR (через MAX Bridge `window.WebApp.openCodeReader(false)` + `PermissionsManager`, с fallback на `html5-qrcode` в браузере);
  - QR принимается, если содержит `start=eat`, равен `eat` или `canteen-eat` (регистр не важен);
  - профиль (заполнение данных при первом запуске, статусы «зарегистрирован / в списке студентов / есть льгота»);
  - вкладка «Админка» (только для админов): льготы (CRUD), студенты (CRUD), выгрузка в Excel.
- Веб-админка на `/admin/` — обычная страница (не Mini App), вход по телефону и паролю:
  - «Поели сегодня» — статистика, поиск, фильтр «Все / Поели / Не ели», ручная отметка питания студенту, откат отметки за сегодня;
  - «Студенты» — поиск, добавление, редактирование, удаление;
  - «Льготы» — CRUD, количество студентов по каждой льготе;
  - «Отчёты» — предпросмотр, фильтры по дате/периоду/льготе, сортировка, выгрузка в Excel (лист на каждый день) и Word (`.doc` через HTML);
  - «Аккаунт» — данные администратора и выход.
- Временный эндпоинт выдачи админки по номеру телефона (`/api/admin/grant-by-phone`).

## Схема работы

Постоянная ссылка для QR-кода (отдаётся столовой, не меняется):

```text
https://max.ru/<BOT_USERNAME>?start=eat
```

Поведение при сканировании/переходе:

- пользователь зарегистрирован, добавлен в `students`, имеет льготу и сегодня ещё не ел → создаётся запись в БД, ответ: «Приятного аппетита»;
- пользователь уже ел сегодня → «Вы сегодня уже ели. Приходите завтра.»;
- пользователь ещё не зарегистрирован → просьба заполнить профиль (имя, группа, телефон);
- пользователя нет в списке студентов → «Вас нет в списке студентов. Отметка питания недоступна. Обратитесь к администратору.»;
- у пользователя нет льготы → «У вас нет льготы. Отметка питания недоступна. Обратитесь к администратору.»;
- администраторы в списки студентов и отчёты не попадают.

Сканер мини-приложения принимает QR с любой ссылкой/текстом, содержащим `start=eat` (а также текст `eat` или `canteen-eat`).

## На чём написано

Backend:

- Node.js 20 (CommonJS).
- Express 5, pg, dayjs, exceljs, cors, dotenv, jsonwebtoken, bcryptjs, express-session, zod, uuid.
- Опрос обновлений MAX Bot API через `fetch` (цикл `getUpdatesLoop`).
- Проверка `initData` — HMAC-SHA256 по схеме MAX: `secret_key = HMAC_SHA256('WebAppData', BOT_TOKEN)`, затем `HMAC_SHA256(secret_key, launch_params)`.

Miniapp:

- React 19 + Vite 8.
- html5-qrcode — fallback-сканер для браузера.
- MAX Bridge (`https://st.max.ru/js/max-web-app.js`) — нативный сканер `openCodeReader`, `PermissionsManager`, `initData`.

Веб-админка (`/admin/`):

- Отдельная обычная веб-страница (не Mini App), вход по телефону + паролю.
- JWT (7 дней) с секретом `WEB_ADMIN_SECRET`, передаётся в `Authorization: Bearer <token>`.
- Таблица `web_admin_creds` (телефон, `password_hash`). Для входа нужны одновременно: пользователь в `users` с этим телефоном, запись в `admins` и запись в `web_admin_creds`.

База:

- PostgreSQL 16 (`postgres:16-alpine`).

Инфраструктура:

- Docker + Docker Compose (PostgreSQL, backend, miniapp).
- Nginx на хосте как reverse proxy (80/443 → `127.0.0.1:8080`).
- Let's Encrypt (certbot) для HTTPS.
- Сертификаты Минцифры (Russian Trusted Root CA / Sub CA) — для доверия к российским HTTPS-ресурсам (в т.ч. API MAX из контейнера backend).

Сервер:

- Ubuntu 24.04 LTS, публичный IPv4, домен с A-записью на этот IP, открытые порты 80/443.

## Что требуется перед установкой

- Сервер Ubuntu 24.04 с доступом по SSH и публичным IP.
- Домен, направленный A-записью на IP сервера (например `eat.example.ru`). Проверка: `dig +short eat.example.ru` → IP сервера.
- Открытые порты 80 и 443 в фаерволе хостинга (и в ОС, если используется ufw).
- Токен бота MAX (`MAX_BOT_TOKEN`) — из кабинета разработчика MAX.
- Имя бота (`BOT_USERNAME`) — без `@`, для ссылки `https://max.ru/<BOT_USERNAME>?start=eat`.
- URL мини-приложения в кабинете MAX — `https://<ваш_домен>` (после настройки HTTPS).
- Сертификаты Минцифры — скачать с https://www.gosuslugi.ru/crt (Russian Trusted Root CA, Russian Trusted Sub CA).
- Секрет `INITDATA_SECRET` — из кабинета MAX. В текущей схеме подпись проверяется по `MAX_BOT_TOKEN`, но переменная должна быть непустой на боевом сервере: она отключает dev-фолбэк по заголовку `x-dev-max-user-id`.
- Секрет `WEB_ADMIN_SECRET` — любая длинная случайная строка для подписи JWT веб-админки (например, `openssl rand -hex 32`).
- Git (для клонирования репозитория).

## Установка на удалённый сервер (Ubuntu 24.04)

### 1. Обновление системы и базовые пакеты

```bash
sudo apt update
sudo apt upgrade -y
sudo apt full-upgrade -y
sudo apt autoremove -y
sudo apt autoclean

sudo apt install -y curl ca-certificates gnupg lsb-release git openssl nano rsync
```

Если после обновления появилось `System restart required` — перезагрузите сервер:

```bash
sudo reboot
```

После ребута при желании удалите motd-скрипт про CVE:

```bash
sudo rm -f /etc/update-motd.d/93-cve-cloud-init
```

### 2. Node.js 20

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
node -v
npm -v
```

Ожидаемо: `v20.x.x` и `10.x.x`.

### 3. Docker и Docker Compose

Ключ и репозиторий Docker:

```bash
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
docker --version
docker compose version
```

Если `download.docker.com` недоступен из вашей сети — используйте зеркало `mirror.yandex.ru/mirrors/docker-ce/linux/ubuntu` (путь может отличаться, проверяйте актуальный). Как крайний вариант — `sudo apt install -y docker.io docker-compose-v2` из репозитория Ubuntu.

Демон Docker можно не запускать сразу — он понадобится при `docker compose up`. Если хотите оставить выключенным до момента запуска:

```bash
sudo systemctl stop docker docker.socket containerd 2>/dev/null
sudo systemctl disable docker docker.socket containerd 2>/dev/null
```

### 4. Клонирование проекта из репозитория

```bash
sudo mkdir -p /opt/qr-st
sudo chown -R $USER:$USER /opt/qr-st
cd /opt/qr-st
git clone https://github.com/RyyZeSslayer/eat.git .
```

Проверка:

```bash
ls -la /opt/qr-st
```

Должны быть `backend/`, `miniapp/`, `db/`, `deploy/`, `docker-compose.yml`, `.env.example`, `README.md`.

Если репозиторий приватный — используйте SSH-ключ или PAT:

```bash
git clone https://<PAT>@github.com/RyyZeSslayer/eat.git .
# или
git clone git@github.com:RyyZeSslayer/eat.git .
```

### 5. Сертификаты Минцифры

Скачайте с https://www.gosuslugi.ru/crt корневой и промежуточный сертификаты. Положите `.crt`/`.cer` в `/usr/local/share/ca-certificates/russian-trusted/`. Если файл скачан с расширением `.cer`, переименуйте/скопируйте его в `.crt` — цикл сборки бандла ниже читает `*.crt`.

```bash
sudo mkdir -p /usr/local/share/ca-certificates/russian-trusted
sudo cp russian_trusted_root_ca.crt russian_trusted_sub_ca.crt russian_trusted_sub_ca_2024.crt \
  /usr/local/share/ca-certificates/russian-trusted/
sudo update-ca-certificates
```

Проверка:

```bash
ls -la /etc/ssl/certs/ | grep -i russian
```

Должны появиться симлинки `russian_trusted_root_ca.pem`, `russian_trusted_sub_ca.pem`.

Сертификаты нужны, чтобы backend в контейнере доверял HTTPS к API MAX. Прокидываются в контейнер через volume + `NODE_EXTRA_CA_CERTS` (см. п. 7).

### 6. Сборка бандла CA для контейнера

```bash
sudo mkdir -p /opt/qr-st/certs
cd /opt/qr-st/certs

cp /etc/ssl/certs/ca-certificates.crt ./ca-bundle.pem

for f in /usr/local/share/ca-certificates/russian-trusted/*.crt; do
  cat "$f" >> ./ca-bundle.pem
  echo "" >> ./ca-bundle.pem
done

grep -c "BEGIN CERTIFICATE" ./ca-bundle.pem
grep -c "END CERTIFICATE" ./ca-bundle.pem
```

Числа должны совпадать. Проверка, что корни Минцифры внутри:

```bash
openssl crl2pkcs7 -nocrl -certfile ./ca-bundle.pem | openssl pkcs7 -print_certs -noout | grep -i "Russian"
```

Должны быть `Russian Trusted Root CA` и `Russian Trusted Sub CA`.

### 7. `docker-compose.yml` — CA и переменные backend

В репозитории уже прописаны:

- в `backend.environment` — `NODE_EXTRA_CA_CERTS: /usr/local/share/ca-certificates/ca-bundle.pem`;
- в `backend.volumes` — `./certs/ca-bundle.pem:/usr/local/share/ca-certificates/ca-bundle.pem:ro` и `./db:/db:ro`;
- `WEB_ADMIN_SECRET` пробрасывается из `.env` в `backend.environment`.

Если вы разворачиваете старую версию `docker-compose.yml` без этих строк, добавьте:

```yaml
    environment:
      # ...
      NODE_EXTRA_CA_CERTS: /usr/local/share/ca-certificates/ca-bundle.pem
      WEB_ADMIN_SECRET: ${WEB_ADMIN_SECRET:-}
    volumes:
      - ./certs/ca-bundle.pem:/usr/local/share/ca-certificates/ca-bundle.pem:ro
      - ./db:/db:ro
```

Зачем нужны volumes:

- `./certs/ca-bundle.pem` — доверие к сертификатам Минцифры (в т.ч. для HTTPS к API MAX);
- `./db:/db:ro` — чтобы `scripts/migrate.js` внутри контейнера нашёл `/db/migrations/001_initial_schema.sql`.

Важно: `certs/ca-bundle.pem` должен существовать до `docker compose up` (выполните п. 6).

### 8. `.env`

```bash
cd /opt/qr-st
cp .env.example .env
nano .env
```

Заполните:

```env
POSTGRES_DB=qr_st
POSTGRES_USER=postgres
POSTGRES_PASSWORD=<надёжный_пароль>
MINIAPP_PORT=8080
PUBLIC_WEB_URL=https://<ваш_домен>

MAX_BOT_TOKEN=<токен_бота_MAX>
MAX_API_BASE=https://platform-api.max.ru
BOT_USERNAME=<имя_бота_без_@>
INITDATA_SECRET=<секрет_из_кабинета_MAX>

WEB_ADMIN_SECRET=<длинная_случайная_строка>

VITE_DEV_MAX_USER_ID=
```

Важно:

- `PUBLIC_WEB_URL` — HTTPS-домен, который указан в кабинете MAX как URL мини-приложения (без завершающего слеша);
- `VITE_DEV_MAX_USER_ID` — пусто (только для локальной отладки без MAX);
- `MAX_BOT_TOKEN` — от того же бота, чьё мини-приложение открывается в MAX;
- `MAX_API_BASE` — укажите явно (официальный `https://platform-api.max.ru`); если переменная пуста, `docker-compose.yml` подставит своё значение по умолчанию;
- `WEB_ADMIN_SECRET` — обязательно задайте случайное значение (`openssl rand -hex 32`), иначе JWT веб-админки подписывается небезопасным значением по умолчанию;
- `POSTGRES_PASSWORD` — используйте URL-безопасные символы (буквы/цифры), т.к. пароль подставляется в `DATABASE_URL` внутри `docker-compose.yml`; символы `@`, `:`, `/`, `#` могут сломать подключение без percent-encoding;
- `INITDATA_SECRET` — на боевом сервере должен быть непустым (отключает dev-фолбэк `x-dev-max-user-id`).

### 9. Запуск контейнеров

```bash
sudo systemctl start docker
cd /opt/qr-st
docker compose up -d --build
docker compose ps
docker compose logs -f backend
```

Ожидаемо в логах backend:

```text
[бд] подключение установлено
[бот] запущен опрос обновлений
[сервер] слушает порт 3001
[веб-админка] https://<ваш_домен>/admin
```

Если `MAX_BOT_TOKEN` не задан, вместо опроса будет `[бот] MAX_BOT_TOKEN не задан, опрос обновлений отключён.`

Проверка локально:

```bash
curl -I http://127.0.0.1:8080
curl -s -i http://127.0.0.1:8080/api/me -H "x-max-init-data: dev"
```

Первый — 200, второй — 401 (это нормально: `dev` не подпись). Главное — не 502/404.

### 10. Миграции БД

При первом запуске с чистым volume PostgreSQL сам применяет `db/schema.sql` (смонтирован в `/docker-entrypoint-initdb.d/01-schema.sql`). Дополнительно схему можно применить миграцией (она идемпотентна, все `CREATE ... IF NOT EXISTS`):

```bash
cd /opt/qr-st
docker compose exec backend npm run migrate
```

Если migrate ругается на отсутствие `/db/migrations/001_initial_schema.sql` — проверьте, что в `docker-compose.yml` у backend есть volume `./db:/db:ro` (см. п. 7) и пересоздайте backend:

```bash
docker compose up -d backend
docker compose exec backend npm run migrate
```

Проверка таблиц:

```bash
docker compose exec db psql -U postgres -d qr_st -c "\dt"
```

Должны быть `users`, `students`, `benefits`, `admins`, `meals`, `web_admin_creds`.

### 11. Nginx + HTTPS

```bash
sudo apt install -y nginx certbot python3-certbot-nginx

sudo cp /opt/qr-st/deploy/qr-st.nginx.conf /etc/nginx/sites-available/qr-st
sudo sed -i 's/eat.sytes.net/<ваш_домен>/g' /etc/nginx/sites-available/qr-st
sudo ln -sf /etc/nginx/sites-available/qr-st /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx

sudo certbot --nginx -d <ваш_домен>
```

В репозитории в `deploy/qr-st.nginx.conf` указан домен `eat.sytes.net` — `sed` выше заменяет его на ваш. Certbot сам добавит 443 и редирект 80→443. Проверка:

```bash
curl -I https://<ваш_домен>
curl -I http://<ваш_домен>
```

Первый — 200, второй — 301 на HTTPS.

### 12. Кабинет MAX

В настройках мини-приложения MAX укажите URL:

```text
https://<ваш_домен>
```

Убедитесь, что `MAX_BOT_TOKEN` и `BOT_USERNAME` в `.env` соответствуют этому боту.

### 13. Проверка сценария в MAX

Откройте мини-апп в MAX:

1. **Профиль** — при первом запуске форма (имя, группа, телефон). Сохраните. Внизу отобразятся статусы: «зарегистрирован», «в списке студентов», «льгота».
2. **Добавьте студента и льготу** — пока пользователь не добавлен администратором в `students` и у него нет льготы, отметка питания недоступна. Сделайте это в веб-админке (`/admin/`, разделы «Студенты» и «Льготы») или во вкладке «Админка» мини-приложения. Если студент был заведён заранее по телефону, при регистрации в мини-аппе он свяжется автоматически.
3. **Сканер** — нажмите «Сканировать QR». В MAX используется нативный `window.WebApp.openCodeReader(false)`; при первом запросе `PermissionsManager` попросит доступ к камере. QR должен содержать `start=eat` (например `https://max.ru/<BOT_USERNAME>?start=eat`) либо быть `eat` / `canteen-eat`.
4. **Отметка** — если у пользователя есть льгота: первый раз «Приятного аппетита», повторно в тот же день — «Вы сегодня уже ели. Приходите завтра.». Если льготы нет или пользователь не в списке студентов — соответствующее сообщение, кнопки сканера/ручной отметки `disabled`.
5. **Бот** — `/start eat` в чате с ботом тоже отмечает питание (с той же проверкой регистрации, списка студентов и льготы). `/start` — приветствие и инструкция.
6. **Админка** — выдайте админку по телефону (см. раздел ниже). После этого в мини-аппе появится вкладка «Админка»: льготы, студенты, выгрузка Excel.
7. **Веб-админка** — `/admin/` (обычная страница, вход по телефону и паролю). Бот по команде `/admin` кидает ссылку `https://<ваш_домен>/admin` (если пользователь админ).
8. После назначения админов эндпоинт `grant-by-phone` стоит закрыть или удалить.

## Назначение администраторов и пароль веб-админки

`POST /api/admin/grant-by-phone` добавляет пользователя в таблицу `admins` (это даёт вкладку «Админка» в мини-приложении). Пользователь с таким телефоном должен уже существовать в `users` (зарегистрироваться в мини-аппе).

```bash
curl -X POST https://<ваш_домен>/api/admin/grant-by-phone \
  -H "Content-Type: application/json" \
  -d '{"phone":"9001234567"}'
```

Для входа в веб-админку `/admin/` **дополнительно** нужна запись в `web_admin_creds` (телефон + bcrypt-хэш пароля) — отдельного UI/API для установки пароля в проекте нет. Назначить права админа и задать пароль сразу можно так (выполнять на сервере из `/opt/qr-st`; телефон должен быть уже в `users`):

```bash
cd /opt/qr-st
docker compose exec -T backend node <<'NODE'
const bcrypt = require('bcryptjs');
const { Client } = require('pg');

(async () => {
  const phone = '9001234567';                 // замените на телефон администратора (10 цифр)
  const password = 'ЗАМЕНИТЕ_НА_НАДЁЖНЫЙ_ПАРОЛЬ';

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();

  const { rows } = await client.query('SELECT id FROM users WHERE phone = $1', [phone]);
  if (!rows[0]) throw new Error('Пользователь с таким телефоном не найден в users. Сначала зарегистрируйтесь в мини-аппе.');

  await client.query(
    'INSERT INTO admins (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING',
    [rows[0].id]
  );

  const hash = await bcrypt.hash(password, 10);
  await client.query(
    `INSERT INTO web_admin_creds (phone, password_hash)
     VALUES ($1, $2)
     ON CONFLICT (phone) DO UPDATE
     SET password_hash = EXCLUDED.password_hash, updated_at = NOW()`,
    [phone, hash]
  );

  await client.end();
  console.log('Админ назначен, пароль веб-админки установлен');
})().catch((e) => { console.error(e); process.exit(1); });
NODE
```

Если пользователь уже админ (через `grant-by-phone`), команда просто установит/сменит пароль. Учтите: вход в веб-админку требует одновременно записи в `users`, `admins` и `web_admin_creds`.

## Переменные окружения (`.env`)

| Переменная | Назначение |
|---|---|
| `POSTGRES_DB` | Имя БД (по умолчанию `qr_st`) |
| `POSTGRES_USER` | Пользователь PostgreSQL |
| `POSTGRES_PASSWORD` | Пароль PostgreSQL (обязателен; используйте URL-безопасные символы) |
| `MINIAPP_PORT` | Порт miniapp на `127.0.0.1` сервера (по умолчанию `8080`) |
| `PUBLIC_WEB_URL` | Публичный HTTPS-адрес мини-приложения (используется в ссылке `/admin` от бота) |
| `MAX_BOT_TOKEN` | Токен бота MAX (также ключ проверки `initData`; если пуст — проверка отключается) |
| `MAX_API_BASE` | Базовый URL API MAX (`https://platform-api.max.ru`) |
| `BOT_USERNAME` | Имя бота для ссылки `https://max.ru/<BOT_USERNAME>?start=eat` |
| `INITDATA_SECRET` | Секрет из кабинета MAX. Подпись проверяется по `MAX_BOT_TOKEN`; непустое значение отключает dev-фолбэк `x-dev-max-user-id` |
| `WEB_ADMIN_SECRET` | Секрет подписи JWT веб-админки (обязательно задать случайное значение) |
| `VITE_DEV_MAX_USER_ID` | Только для теста в браузере без MAX; на сервере пусто (встраивается при сборке miniapp) |

## База данных

Схема: `db/migrations/001_initial_schema.sql` (и `db/schema.sql`).

- `users` — пользователи (`max_user_id`, имя, группа, телефон; телефон и `max_user_id` уникальны).
- `students` — профиль студента + `benefit_ids` (ID льгот через запятую), `user_id` уникален.
- `benefits` — справочник льгот (уникальное название).
- `admins` — список админов.
- `meals` — отметки питания, уникальность `user_id + meal_date` (1 раз в день), индексы по дате и `(user_id, meal_date)`.
- `web_admin_creds` — учётные данные веб-админки (телефон, `password_hash`).

Индексы: `idx_meals_date`, `idx_meals_user_date`, `idx_students_group`, `idx_web_admin_creds_phone`.

Очистить все данные, оставив схему:

```bash
cd /opt/qr-st
docker compose exec db psql -U postgres -d qr_st -c "TRUNCATE TABLE meals, students, users, benefits, admins, web_admin_creds RESTART IDENTITY CASCADE;"
```

Бэкап:

```bash
cd /opt/qr-st
docker compose exec -T db pg_dump -U postgres qr_st > /root/qr-st-backup-$(date +%F_%H-%M).sql
```

## Тестовые данные (`seed` / `tests`)

В `backend/scripts/` есть два скрипта для наполнения БД:

```bash
cd /opt/qr-st
docker compose exec backend npm run seed    # один демо-студент + админ, пароль веб-админки root
docker compose exec backend npm run tests   # ГЕНЕРАЦИЯ ТЕСТОВЫХ ДАННЫХ
```

Внимание:

- `npm run seed` создаёт одного пользователя (с захардкоженными данными), льготу «Многодетная семья», админа и пароль `root` для веб-админки. Повторный запуск может упасть на дубликате льготы (транзакция откатится).
- `npm run tests` **удаляет все данные** из таблиц `students`, `meals`, `benefits`, `web_admin_creds`, `users`, `admins` и создаёт 5 льгот, 30 случайных студентов, админа `9000000000` с паролем `root`, а также отметки питания за сегодня, вчера и позавчера. **Никогда не запускайте на боевом сервере.**
- После использования демо-скриптов обязательно смените пароль `root` (см. раздел про пароль веб-админки).

## API (основное)

Запросы мини-приложения авторизуются заголовком `x-max-init-data` (значение `initData` от MAX WebApp). Веб-админка — по JWT в заголовке `Authorization: Bearer <token>`. Есть также `GET /api/health` → `{ ok: true }`.

### Пользователь / мини-приложение

- `GET /api/me` — статус пользователя: `registered`, `eatenToday`, `meal`, `isStudent`, `hasBenefit`, `canEat`, `benefitIds`.
- `POST /api/me/register` — регистрация/обновление профиля. Тело: `{ "name": "...", "group": "...", "phone": "9001234567" }`. При занятом телефоне — 409 `phone_already_used`.
- `POST /api/me/eat` — отметить питание (1 раз в день). Ответ: `{ ok, message, created, meal }`. Ошибки: 400 `not_registered`, 403 `not_student`, 403 `no_benefit` с `message`.

### Админка (мини-приложение, требуется `admins`)

- `GET /api/admin/me` — проверка прав админа (`{ isAdmin }`).
- `GET|POST|PUT|DELETE /api/admin/benefits` — CRUD льгот. При удалении льготы её ID вычищается из `students.benefit_ids`.
- `GET|POST|PUT|DELETE /api/admin/students` — CRUD студентов. `GET` поддерживает `?q=` (поиск по имени/группе/телефону) и `?limit=` (по умолчанию 200, максимум 1000). Список не включает администраторов. При удалении удаляется только запись `students`, `users` и `meals` сохраняются.
- `GET /api/admin/export/meals.xlsx` — выгрузка отметок питания в Excel (колонки: дата, время, ФИО, группа, телефон, льготы, ID пользователя, ID записи).

Параметры выгрузки:

- `date=YYYY-MM-DD` — за конкретный день;
- `from=YYYY-MM-DD&to=YYYY-MM-DD` — за период;
- `sort=time|alpha|group|benefit|none` — сортировка (по умолчанию `time`);
- `benefitId=<id>` — только выбранная льгота;
- `userId=<id>` — только выбранный пользователь.

### Веб-админка (`/api/web-admin`)

- `POST /api/web-admin/login` — вход по телефону и паролю, возвращает `{ ok, token, user }` (JWT на 7 дней).
- `GET /api/web-admin/me` — текущий администратор.
- `GET /api/web-admin/meals/today` — список студентов с признаком `ate_today`, `meal_id`, `eaten_at`, льготами; поддерживает `?q=` (имя/группа).
- `POST /api/web-admin/meals/today/:studentId` — поставить отметку питания студенту за сегодня.
- `DELETE /api/web-admin/meals/:mealId` — откатить отметку питания (только за сегодня).
- `GET /api/web-admin/students` — список студентов с льготами и `ate_today`; поддерживает `?q=`, `?limit=` (по умолчанию 500).
- `POST /api/web-admin/students` — добавить студента.
- `PUT /api/web-admin/students/:id` — редактировать студента.
- `DELETE /api/web-admin/students/:id` — удалить из списка студентов (история питания сохраняется).
- `GET|POST|PUT|DELETE /api/web-admin/benefits` — CRUD льгот (в списке есть `students_count`).
- `GET /api/web-admin/reports/data` — данные для предпросмотра отчёта.
- `GET /api/web-admin/reports/dates` — доступные даты с отметками.
- `GET /api/web-admin/reports/export.xlsx` — Excel-отчёт (лист на каждый день; при `sort=benefit` — группировка по льготам).
- `GET /api/web-admin/reports/export.doc` — Word-отчёт (HTML с `Content-Type: application/msword`).

Параметры отчётов (`reports/*`):

- `date=YYYY-MM-DD` — конкретный день;
- `from=YYYY-MM-DD&to=YYYY-MM-DD` — период;
- `sort=alpha|benefit|eaten-first` — сортировка (по умолчанию `alpha`);
- `groupWithin=alpha|eaten-first` — сортировка внутри льготы;
- `benefitId=<id>` — фильтр по льготе.

### Временный эндпоинт

- `POST /api/admin/grant-by-phone` — выдать админку по номеру телефона (10 цифр). Без авторизации. Добавляет запись в `admins`; пароль веб-админки не создаёт.

```bash
curl -X POST https://<ваш_домен>/api/admin/grant-by-phone \
  -H "Content-Type: application/json" \
  -d '{"phone":"9001234567"}'
```

После назначения админов эндпоинт нужно удалить или защитить.

## Особенности MAX, которые важно знать

- `initData` приходит в hash URL (`#WebAppData=<urlencoded initData>`), а не только через `window.WebApp.initData`. `miniapp/src/api.js` читает оба источника: сначала `window.WebApp.initData` (после подключения MAX Bridge), затем `#WebAppData=`, затем `?initData=` (для локальной отладки).
- Проверка подписи идёт по `MAX_BOT_TOKEN`, а не по `INITDATA_SECRET`:
  - `secret_key = HMAC_SHA256('WebAppData', BOT_TOKEN)`;
  - `hash = HMAC_SHA256(secret_key, launch_params)`, где `launch_params` — отсортированные `key=value` через `\n`, без `hash`.
- Если `MAX_BOT_TOKEN` пуст, проверка `initData` обходится (только для локальной разработки). Также dev-фолбэк по заголовку `x-dev-max-user-id` включён, только если пуст `INITDATA_SECRET`. На боевом сервере задайте оба значения непустыми.
- `window.WebApp` появляется только после подключения MAX Bridge:

  ```html
  <script src="https://st.max.ru/js/max-web-app.js"></script>
  ```

  Без него `openCodeReader`, `PermissionsManager`, `initData` недоступны.
- Камера в MAX: `getUserMedia` в WebView часто запрещён. Используйте нативный `window.WebApp.openCodeReader(false)` (только камера) или `openCodeReader(true)` (камера + выбор файла из галереи). Перед этим — `PermissionsManager.init()` и `requestAccess(['camera'], 'причина')`; при отказе — `openMaxSettings()` / `openSystemSettings()`.
- Платформы: доступ к камере через `PermissionsManager` пока только Android и веб-клиент; на десктопе камера может не поддерживаться — там остаётся «Отметить вручную» и QR-ссылка через бота. На iOS поведение может отличаться.
- Сертификаты Минцифры нужны, чтобы backend в контейнере доверял HTTPS к API MAX. Прокидываются через volume + `NODE_EXTRA_CA_CERTS`.
- Веб-админка `/admin/` — обычная страница, не Mini App. `window.WebApp.initData` там нет, поэтому авторизация — по телефону и паролю (таблица `web_admin_creds` + `admins`).

## Обновление проекта

```bash
cd /opt/qr-st
docker compose down
git pull
docker compose up -d --build
docker compose exec backend npm run migrate
```

`.env` в git не хранится, при `git pull` он остаётся на месте.

## Остановка

```bash
cd /opt/qr-st
docker compose down
```

С удалением данных БД (осторожно, удалит все отметки):

```bash
docker compose down -v
```

## Проверка после установки

```bash
echo "=== DNS ==="
dig +short <ваш_домен>
echo "=== HTTPS ==="
curl -I https://<ваш_домен>
echo "=== redirect ==="
curl -I http://<ваш_домен>
echo "=== API ==="
curl -s -i https://<ваш_домен>/api/me -H "x-max-init-data: dev" | head -20
echo "=== nginx ==="
sudo ss -tlnp | grep -E ':80|:443'
echo "=== certbot renew ==="
sudo certbot renew --dry-run | tail -5
echo "=== containers ==="
docker compose -f /opt/qr-st/docker-compose.yml ps
echo "=== tables ==="
docker compose -f /opt/qr-st/docker-compose.yml exec db psql -U postgres -d qr_st -c "\dt"
```

Ожидаемо:

- DNS → IP сервера;
- HTTPS → 200;
- HTTP → 301 на HTTPS;
- API → 401 (не 502/404);
- nginx слушает 80 и 443;
- `certbot renew --dry-run` → `Congratulations, all simulated renewals succeeded`;
- все контейнеры `Up`, `db` — `healthy`;
- таблицы БД на месте.

## Диагностика проблем

- Контейнер не стартует — `docker compose logs backend` (или `miniapp`, `db`), ищите причину.
- `bad_hash` в логах — `MAX_BOT_TOKEN` не от того бота, чьё мини-приложение открывается. Проверьте соответствие токена и бота в кабинете MAX.
- `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` — не подхватился `ca-bundle.pem`; проверьте, что файл `certs/ca-bundle.pem` существует, а volume и `NODE_EXTRA_CA_CERTS` прописаны в `docker-compose.yml`.
- `502` на `/api` — nginx не видит miniapp/backend; проверьте `docker compose ps` и логи `miniapp`/`backend`.
- Камера `NotAllowedError` — в MAX используется `openCodeReader`; на десктопе камера может быть недоступна, там остаётся «Отметить вручную».
- Пользователь зарегистрирован, но отметка недоступна — проверьте, что он есть в `students` и у него есть хотя бы одна действующая льгота из `benefits` (вкладка «Профиль» показывает оба статуса).
- Веб-админка возвращает `invalid_credentials` — должны совпадать телефон в `users`, запись в `admins` и запись в `web_admin_creds` с bcrypt-хэшем пароля (см. раздел про назначение администраторов).
