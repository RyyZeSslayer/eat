const { config } = require('../config');

async function sendMaxMessage({ userId, chatId, text }) {
  if (!config.maxBotToken) {
    console.warn('MAX_BOT_TOKEN не задан. Сообщение не отправлено:', { userId, chatId, text });
    return { skipped: true };
  }

  const url = new URL('/messages', config.maxApiBase);
  if (userId) url.searchParams.set('user_id', String(userId));
  if (chatId) url.searchParams.set('chat_id', String(chatId));

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': config.maxBotToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text, format: 'markdown' }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Ошибка MAX API ${res.status}`);
    err.details = data;
    throw err;
  }
  return data;
}

module.exports = { sendMaxMessage };
