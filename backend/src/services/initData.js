const crypto = require('crypto');
const { config } = require('../config');

function parseInitData(raw) {
  const params = new URLSearchParams(raw);
  const hash = params.get('hash');
  const data = {};
  for (const [key, value] of params.entries()) {
    if (key === 'hash') continue;
    data[key] = value;
  }
  return { hash, data, params };
}

// Проверка initData мини-приложения MAX (HMAC-SHA256, по схеме, близкой к Telegram WebApp).
// Если секрет не задан, проверка отключается только для локальной разработки.
function verifyInitData(rawInitData) {
  if (!rawInitData) return { ok: false, reason: 'missing_init_data' };

  const { hash, data } = parseInitData(rawInitData);

  // MAX: secret_key = HMAC-SHA256('WebAppData', BOT_TOKEN)
  if (!config.maxBotToken) {
    // Только для локальной разработки без бота
    return { ok: true, devBypass: true, data, reason: 'dev_bypass_no_token' };
  }
  if (!hash) return { ok: false, reason: 'missing_hash' };

  const checkString = Object.keys(data)
    .sort()
    .map((k) => `${k}=${data[k]}`)
    .join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(config.maxBotToken).digest();
  const computed = crypto.createHmac('sha256', secretKey).update(checkString).digest('hex');

  const a = Buffer.from(computed, 'hex');
  const b = Buffer.from(hash, 'hex');
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  return { ok, data, reason: ok ? 'ok' : 'bad_hash' };
}

function extractMaxUser(data) {
  // MAX может передавать пользователя JSON-строкой в поле `user`
  const raw = data.user || data.user_data || null;
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const id = parsed.user_id ?? parsed.id ?? parsed.max_user_id;
    if (!id) return null;
    return {
      maxUserId: String(id),
      firstName: parsed.first_name || parsed.name || '',
      lastName: parsed.last_name || '',
      username: parsed.username || '',
      fullName: [parsed.first_name || parsed.name || '', parsed.last_name || ''].filter(Boolean).join(' ').trim(),
    };
  } catch {
    return null;
  }
}

module.exports = { verifyInitData, extractMaxUser, parseInitData };
