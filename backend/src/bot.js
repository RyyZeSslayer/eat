const { config } = require('./config');
const { sendMaxMessage } = require('./services/maxApi');
const { ensureUser, getUserByMaxId, getUserStatus, markMealForUserId } = require('./services/meals');
const { query } = require('./db');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function extractText(update) {
  return (
    update?.message?.body?.text ||
    update?.message?.text ||
    update?.payload?.text ||
    update?.text ||
    ''
  );
}

function extractPayload(update) {
  // bot_started (переход по диплинку ?start=eat): payload — строка в корне Update
  if (typeof update?.payload === 'string' && update.payload.trim()) {
    return update.payload.trim();
  }
  return (
    update?.payload?.payload ||
    update?.message?.payload ||
    update?.message?.body?.payload ||
    update?.callback?.payload ||
    null
  );
}

function extractUser(update) {
  const u =
    update?.message?.sender ||
    update?.message?.from ||
    update?.user ||
    update?.callback?.user ||
    update?.sender ||
    null;
  if (!u) return null;
  const id = u.user_id ?? u.id;
  if (!id) return null;
  return {
    maxUserId: String(id),
    name: [u.first_name || u.name || '', u.last_name || ''].filter(Boolean).join(' ').trim(),
    username: u.username || '',
  };
}

function extractChatId(update) {
  return (
    update?.message?.recipient?.chat_id ||
    update?.message?.chat_id ||
    update?.chat_id ||
    null
  );
}

async function ensureDbUserFromMax(maxUser) {
  if (!maxUser) return null;
  const existing = await getUserByMaxId(maxUser.maxUserId);
  if (existing) return existing;
  return ensureUser({ maxUserId: maxUser.maxUserId, name: maxUser.name || '', group: '', phone: null });
}

function isStartCommand(text) {
  return typeof text === 'string' && text.trim().toLowerCase().startsWith('/start');
}

function parseStartArg(text) {
  const parts = String(text || '').trim().split(/\s+/);
  return parts.length > 1 ? parts.slice(1).join(' ').trim() : '';
}

async function handleEatFlow({ maxUser, chatId }) {
  const dbUser = await ensureDbUserFromMax(maxUser);
  if (!dbUser) return;

  const status = await getUserStatus(maxUser.maxUserId);
  if (!status.registered) {
    await sendMaxMessage({
      userId: maxUser.maxUserId,
      chatId,
      text: 'Сначала нужно зарегистрироваться в мини-приложении: укажите имя, группу и номер телефона.',
    });
    return;
  }

  if (!status.isStudent) {
    await sendMaxMessage({
      userId: maxUser.maxUserId,
      chatId,
      text: 'Вас нет в списке студентов. Отметка питания недоступна. Обратитесь к администратору.',
    });
    return;
  }

  if (!status.hasBenefit) {
    await sendMaxMessage({
      userId: maxUser.maxUserId,
      chatId,
      text: 'У вас нет льготы. Отметка питания недоступна. Обратитесь к администратору.',
    });
    return;
  }

  const result = await markMealForUserId(dbUser.id);
  await sendMaxMessage({
    userId: maxUser.maxUserId,
    chatId,
    text: result.created ? 'Приятного аппетита' : 'Вы сегодня уже ели. Приходите завтра.',
  });
}

const BOT_ABOUT_TEXT =
  'Этот бот предназначен для отметки питания в столовой.\n\n' +
  'Отметить питание можно один раз в день по QR-коду через мини-приложение «Столовая». ' +
  'Отметка доступна только студентам с льготой.';

async function handleStart({ maxUser, chatId, arg }) {
  const dbUser = await ensureDbUserFromMax(maxUser);
  if (!dbUser) return;

  if (String(arg || '').trim().toLowerCase() === 'eat') {
    await handleEatFlow({ maxUser, chatId });
    return;
  }

  await sendMaxMessage({
    userId: maxUser.maxUserId,
    chatId,
    text: BOT_ABOUT_TEXT,
  });
}

async function handleContactMessage(update, maxUser, chatId) {
  // Пытаемся распознать контакт в разных форматах MAX; если не получилось, пользователь введёт телефон вручную в мини-приложении.
  const contact =
    update?.message?.body?.attachments?.find?.((a) => a.type === 'contact')?.payload ||
    update?.message?.contact ||
    null;
  const phoneRaw = contact?.phone_number || contact?.phone || contact?.tel || null;
  if (!phoneRaw) return false;
  const digits = String(phoneRaw).replace(/\D/g, '');
  const phone10 = digits.length === 11 ? digits.slice(1) : (digits.length === 10 ? digits : null);
  if (!phone10) return false;

  const dbUser = await ensureDbUserFromMax(maxUser);
  if (!dbUser) return true;
  await query('UPDATE users SET phone = $2, updated_at = NOW() WHERE id = $1', [dbUser.id, phone10]);
  await query('UPDATE students SET updated_at = NOW() WHERE user_id = $1', [dbUser.id]);
  await sendMaxMessage({ userId: maxUser.maxUserId, chatId, text: `Номер телефона сохранён: ${phone10}` });
  return true;
}

async function processUpdate(update) {
  const maxUser = extractUser(update);
  if (!maxUser) return;
  const chatId = extractChatId(update);
  const text = extractText(update);
  const payload = extractPayload(update);

  if (await handleContactMessage(update, maxUser, chatId)) return;

  // Переход по диплинку https://max.ru/<BOT>?start=eat приходит событием bot_started
  // с параметром payload = "eat" (не текстом "/start eat").
  if (update?.update_type === 'bot_started') {
    await handleStart({ maxUser, chatId, arg: payload || '' });
    return;
  }

  if (String(payload || '').trim().toLowerCase() === 'eat') {
    await handleEatFlow({ maxUser, chatId });
    return;
  }

  // Команда /admin — ссылка на веб-страницу админ-панели
  if (text.trim().toLowerCase() === '/admin') {
    const dbUser = await getUserByMaxId(maxUser.maxUserId);
    let isAdmin = false;
    if (dbUser) {
      const { rows } = await query('SELECT 1 FROM admins WHERE user_id = $1', [dbUser.id]);
      isAdmin = Boolean(rows[0]);
    }
    if (!isAdmin) {
      await sendMaxMessage({
        userId: maxUser.maxUserId,
        chatId,
        text: 'У вас нет прав доступа к админ-панели.',
      });
      return;
    }
    const adminUrl = `${config.publicWebUrl || 'https://<ваш_домен>'}/admin`;
    await sendMaxMessage({
      userId: maxUser.maxUserId,
      chatId,
      text:
        'Админ-панель столовой:\n' +
        adminUrl +
        '\n\nВойдите по номеру телефона и паролю.',
    });
    return;
  }

  if (isStartCommand(text)) {
    const arg = parseStartArg(text) || (payload && String(payload).toLowerCase() !== 'start' ? String(payload) : '');
    await handleStart({ maxUser, chatId, arg });
    return;
  }

  // Фолбэк: если пользователь просто написал "eat"
  if (text.trim().toLowerCase() === 'eat') {
    await handleEatFlow({ maxUser, chatId });
    return;
  }

  // Ответ по умолчанию
  await handleStart({ maxUser, chatId, arg: '' });
}

async function getUpdatesLoop() {
  if (!config.maxBotToken) {
    console.log('[бот] MAX_BOT_TOKEN не задан, опрос обновлений отключён.');
    return;
  }

  let marker = undefined;
  console.log('[бот] запущен опрос обновлений');

  while (true) {
    try {
      const url = new URL('/updates', config.maxApiBase);
      url.searchParams.set('limit', '50');
      url.searchParams.set('timeout', '30');
      if (marker !== undefined && marker !== null) url.searchParams.set('marker', String(marker));

      const res = await fetch(url, {
        headers: { 'Authorization': config.maxBotToken },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        console.error('[бот] ошибка получения обновлений', res.status, data);
        await sleep(3000);
        continue;
      }

      const updates = Array.isArray(data.updates) ? data.updates : (Array.isArray(data) ? data : []);
      for (const upd of updates) {
        try {
          await processUpdate(upd);
        } catch (e) {
          console.error('[бот] не удалось обработать обновление', e);
        }
      }

      if (data.marker !== undefined && data.marker !== null) {
        marker = data.marker;
      } else if (updates.length > 0) {
        // Фолбэк для API, которые возвращают update_id
        const last = updates[updates.length - 1];
        if (last?.update_id !== undefined) marker = Number(last.update_id) + 1;
      }
    } catch (e) {
      console.error('[бот] ошибка цикла опроса', e);
      await sleep(3000);
    }
  }
}

module.exports = { getUpdatesLoop };
