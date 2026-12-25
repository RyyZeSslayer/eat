const { verifyToken } = require('../services/webAuth');

async function webAdminAuth(req, res, next) {
  try {
    const auth = req.header('authorization') || '';
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({ error: 'unauthorized', reason: 'missing_token' });
    }
    const payload = verifyToken(match[1]);
    if (!payload) {
      return res.status(401).json({ error: 'unauthorized', reason: 'invalid_token' });
    }
    req.webAdmin = payload;
    next();
  } catch (e) {
    next(e);
  }
}

module.exports = { webAdminAuth };
