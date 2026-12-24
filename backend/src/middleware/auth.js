const { verifyInitData, extractMaxUser } = require('../services/initData');
const { getUserByMaxId } = require('../services/meals');
const { query } = require('../db');

async function authMiddleware(req, res, next) {
  console.log('[auth] path=', req.path,
  'x-max-init-data=', req.header('x-max-init-data') ? `present(${req.header('x-max-init-data').length})` : 'MISSING',
  'x-dev-max-user-id=', req.header('x-dev-max-user-id') || '—');
  try {
    const raw = req.header('x-max-init-data') || req.body?.initData || req.query?.initData || '';
    const verified = verifyInitData(raw);

    let maxUser = verified.ok ? extractMaxUser(verified.data) : null;

    // Фолбэк для локальной разработки без секрета.
    // Позволяет тестировать мини-приложение в браузере вне MAX WebApp.
    if (!maxUser && !process.env.INITDATA_SECRET) {
      const devId = req.header('x-dev-max-user-id');
      if (devId) {
        maxUser = { maxUserId: String(devId), firstName: 'Dev', lastName: 'User', username: 'dev', fullName: 'Dev User' };
      }
    }

    if (!maxUser) {
      return res.status(401).json({ error: 'unauthorized', reason: verified.reason || 'no_user' });
    }
    const dbUser = await getUserByMaxId(maxUser.maxUserId);
    req.auth = { maxUser, dbUser, initData: verified.data || {}, devBypass: verified.devBypass || false };
    next();
  } catch (e) {
    next(e);
  }
}

async function requireAdmin(req, res, next) {
  try {
    const dbUser = req.auth?.dbUser;
    if (!dbUser) return res.status(403).json({ error: 'forbidden', reason: 'not_registered' });
    const { rows } = await query('SELECT 1 FROM admins WHERE user_id = $1', [dbUser.id]);
    if (!rows[0]) return res.status(403).json({ error: 'forbidden', reason: 'not_admin' });
    next();
  } catch (e) {
    next(e);
  }
}

module.exports = { authMiddleware, requireAdmin };
